import { NextResponse } from 'next/server';
import { verifyPatientRequest } from '@/lib/security/patientAuth';
import {
  checkRateLimit,
  getClientIp,
  rateLimitExceededResponse,
} from '@/lib/security/rateLimit';
import {
  escapeHtml,
  redactErrorForLog,
  sanitizeSheetCell,
  unsanitizeSheetDisplay,
} from '@/lib/security/sanitize';
import {
  format12Hour,
  isSlotBlockedByEvents,
  validateBookingInput,
} from '@/lib/validation/appointments';
import {
  claimSubmissionFingerprint,
  releaseSubmissionFingerprint,
  withSlotLock,
} from '@/lib/google/bookingLock';
import { getClinicIntegrations } from '@/lib/google/clients';

const BOOKING_RATE_LIMIT = {
  scope: 'booking-create',
  maxRequests: 10,
  windowMs: 15 * 60 * 1000,
};

export async function POST(request: Request) {
  try {
    // 1. Server-side patient authentication
    const patient = await verifyPatientRequest(request);
    if (!patient) {
      return NextResponse.json(
        { success: false, message: 'Authentication required. Please log in to book an appointment.' },
        { status: 401, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    // 2. Rate limiting per IP + patient
    const ip = getClientIp(request);
    const rateCheck = checkRateLimit(`${ip}:${patient.email}`, BOOKING_RATE_LIMIT);
    if (!rateCheck.allowed) {
      return rateLimitExceededResponse(rateCheck.retryAfterSeconds);
    }

    // 3. Parse and strictly validate booking payload on server
    const rawBody = await request.json().catch(() => null);
    const validation = validateBookingInput(rawBody);
    if (!validation.valid) {
      return NextResponse.json(
        { success: false, message: validation.error },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const booking = validation.data;

    // 4. Verify patient can only create bookings for their own authenticated email
    if (booking.email !== patient.email) {
      return NextResponse.json(
        {
          success: false,
          message: 'Forbidden: booking email must match your logged-in account.',
        },
        { status: 403, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const integrations = getClinicIntegrations();
    if (!integrations.isCalendarConfigured() || !integrations.isSheetsConfigured()) {
      return NextResponse.json(
        {
          success: false,
          message: 'Booking service is temporarily unavailable. Please contact the clinic directly.',
        },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    // 5. Duplicate submission guard (prevents rapid double-click duplicates)
    const fingerprint = `${booking.email}|${booking.appointmentDate}|${booking.appointmentTime}`;
    if (!claimSubmissionFingerprint(fingerprint)) {
      return NextResponse.json(
        {
          success: false,
          message: 'A duplicate booking request was just submitted for this slot. Please wait a moment.',
        },
        { status: 409, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const slotKey = `${booking.appointmentDate}|${booking.appointmentTime}`;
    let bookingSucceeded = false;

    try {
      const result = await withSlotLock(slotKey, async () => {
        // 6. Authoritative availability check on Google Calendar (fail closed on error)
        let events;
        try {
          events = await integrations.listCalendarEventsForDate(booking.appointmentDate);
        } catch (calReadErr: unknown) {
          console.error('Booking calendar availability check failed:', redactErrorForLog(calReadErr));
          return NextResponse.json(
            {
              success: false,
              message: 'Could not verify appointment availability. Your booking was not created.',
            },
            { status: 503, headers: { 'Cache-Control': 'no-store' } }
          );
        }

        if (isSlotBlockedByEvents(booking.appointmentDate, booking.appointmentTime, events)) {
          return NextResponse.json(
            {
              success: false,
              message: 'This time slot is no longer available. Please choose another time.',
            },
            { status: 409, headers: { 'Cache-Control': 'no-store' } }
          );
        }

        // 7. Also verify no active booking already exists in Sheets for this exact slot
        try {
          const { rows } = await integrations.getAllSheetRows();
          const slotTakenInSheet = rows.some((row, i) => {
            if (i === 0) return false;
            const rowDate = unsanitizeSheetDisplay(row[10]);
            const rowTime = unsanitizeSheetDisplay(row[11]);
            const rowStatus = unsanitizeSheetDisplay(row[13]);
            return (
              rowDate === booking.appointmentDate &&
              rowTime === booking.appointmentTime &&
              rowStatus !== 'Cancelled'
            );
          });

          if (slotTakenInSheet) {
            return NextResponse.json(
              {
                success: false,
                message: 'This time slot is already booked. Please choose another available time.',
              },
              { status: 409, headers: { 'Cache-Control': 'no-store' } }
            );
          }
        } catch (sheetReadErr: unknown) {
          console.error('Booking sheet pre-check failed:', redactErrorForLog(sheetReadErr));
          return NextResponse.json(
            {
              success: false,
              message: 'Could not verify clinic schedule records. Please try again shortly.',
            },
            { status: 503, headers: { 'Cache-Control': 'no-store' } }
          );
        }

        // 8. Reserve slot in Google Calendar FIRST (minimize health details in Calendar description)
        let createdEventId: string;
        try {
          createdEventId = await integrations.createCalendarEvent({
            summary: `Appointment: ${booking.firstName} ${booking.lastName}`,
            description: `Patient Status: ${
              booking.patientStatus === 'new' ? 'New Patient' : 'Returning'
            }\nReference: Synced via ACOOR Booking Portal (clinical details stored in clinic ledger).`,
            dateStr: booking.appointmentDate,
            timeStr: booking.appointmentTime,
            patientEmail: booking.email,
          });
        } catch (calWriteErr: unknown) {
          console.error('Google Calendar event creation failed:', redactErrorForLog(calWriteErr));
          return NextResponse.json(
            {
              success: false,
              message: 'Unable to reserve the calendar slot. Please try again shortly.',
            },
            { status: 502, headers: { 'Cache-Control': 'no-store' } }
          );
        }

        // 9. Persist booking to Google Sheets with formula-injection protection (RAW mode + cell sanitization)
        // If Sheets write fails, roll back the Google Calendar event so both systems stay synchronized.
        try {
          await integrations.appendSheetRow([
            new Date().toISOString(),
            sanitizeSheetCell(booking.firstName),
            sanitizeSheetCell(booking.lastName),
            sanitizeSheetCell(booking.dateOfBirth),
            booking.patientStatus === 'new' ? 'New Patient' : 'Returning',
            booking.insuranceType === 'public' ? 'Public' : 'Private',
            sanitizeSheetCell(booking.email),
            sanitizeSheetCell(booking.phone),
            sanitizeSheetCell(booking.address),
            sanitizeSheetCell(booking.city),
            booking.appointmentDate,
            booking.appointmentTime,
            sanitizeSheetCell(booking.appointmentDetails),
          ]);
        } catch (sheetsErr: unknown) {
          console.error('Google Sheets append failed; rolling back Calendar event:', redactErrorForLog(sheetsErr));
          try {
            await integrations.deleteCalendarEvent(createdEventId);
          } catch (rollbackErr: unknown) {
            console.error('Calendar rollback also failed:', redactErrorForLog(rollbackErr));
          }
          return NextResponse.json(
            {
              success: false,
              message: 'Failed to record appointment in clinic records. The slot was released; please try again.',
            },
            { status: 502, headers: { 'Cache-Control': 'no-store' } }
          );
        }

        bookingSucceeded = true;

        // 10. Send HTML-escaped Email Notifications AFTER Calendar & Sheets both succeeded
        let emailWarning = false;
        if (integrations.isEmailConfigured() && process.env.EMAIL_USER) {
          try {
            const formattedDate = new Date(`${booking.appointmentDate}T12:00:00Z`).toLocaleDateString(
              'en-GB',
              {
                weekday: 'long',
                year: 'numeric',
                month: 'long',
                day: 'numeric',
                timeZone: 'UTC',
              }
            );
            const displayTime = format12Hour(booking.appointmentTime);

            const safeFirstName = escapeHtml(booking.firstName);
            const safeLastName = escapeHtml(booking.lastName);
            const safeDob = escapeHtml(booking.dateOfBirth);
            const safeEmail = escapeHtml(booking.email);
            const safePhone = escapeHtml(booking.phone);
            const safeDate = escapeHtml(formattedDate);
            const safeTime = escapeHtml(displayTime);
            const statusLabel = booking.patientStatus === 'new' ? 'New Patient' : 'Returning Patient';
            const insuranceLabel = booking.insuranceType === 'public' ? 'Public' : 'Private / Self-Pay';

            const patientHtml = `
              <!DOCTYPE html>
              <html>
              <body style="margin:0;padding:0;background:#f0fdfa;font-family:Inter,Arial,sans-serif;">
                <div style="max-width:600px;margin:40px auto;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.08);">
                  <div style="background:linear-gradient(135deg,#115e59,#0d9488);padding:40px 32px;text-align:center;">
                    <h1 style="color:#ffffff;margin:0;font-size:24px;font-family:Georgia,serif;">Albert Physio &amp; Wellness</h1>
                    <p style="color:#ccfbf1;margin:8px 0 0;font-size:14px;">Pokuasi, Accra, Ghana</p>
                  </div>
                  <div style="padding:32px;">
                    <h2 style="color:#0f172a;font-size:20px;margin:0 0 8px;">Booking Received</h2>
                    <p style="color:#64748b;font-size:15px;line-height:1.6;margin:0 0 24px;">
                      Hi <strong>${safeFirstName}</strong>, your appointment request has been recorded.
                    </p>
                    <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:20px;margin-bottom:24px;">
                      <h3 style="color:#0f766e;font-size:14px;margin:0 0 16px;text-transform:uppercase;letter-spacing:0.5px;">Appointment Details</h3>
                      <table style="width:100%;border-collapse:collapse;">
                        <tr><td style="padding:8px 0;color:#64748b;font-size:14px;width:40%;">Date</td><td style="padding:8px 0;color:#0f172a;font-size:14px;font-weight:600;">${safeDate}</td></tr>
                        <tr style="border-top:1px solid #f1f5f9;"><td style="padding:8px 0;color:#64748b;font-size:14px;">Time</td><td style="padding:8px 0;color:#0f172a;font-size:14px;font-weight:600;">${safeTime}</td></tr>
                        <tr style="border-top:1px solid #f1f5f9;"><td style="padding:8px 0;color:#64748b;font-size:14px;">Patient</td><td style="padding:8px 0;color:#0f172a;font-size:14px;font-weight:600;">${safeFirstName} ${safeLastName}</td></tr>
                        <tr style="border-top:1px solid #f1f5f9;"><td style="padding:8px 0;color:#64748b;font-size:14px;">Status</td><td style="padding:8px 0;color:#0f172a;font-size:14px;font-weight:600;">${statusLabel}</td></tr>
                        <tr style="border-top:1px solid #f1f5f9;"><td style="padding:8px 0;color:#64748b;font-size:14px;">Insurance</td><td style="padding:8px 0;color:#0f172a;font-size:14px;font-weight:600;">${insuranceLabel}</td></tr>
                      </table>
                    </div>
                    <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:16px;margin-bottom:24px;">
                      <p style="color:#475569;font-size:13px;margin:0;line-height:1.6;">
                        Online deposit payment is not currently active. No online payment is required at this time.
                      </p>
                    </div>
                    <p style="color:#94a3b8;font-size:12px;text-align:center;margin:0;">
                      If you need to cancel or reschedule, please log in to your patient portal.
                    </p>
                  </div>
                  <div style="background:#f8fafc;padding:20px 32px;text-align:center;border-top:1px solid #e2e8f0;">
                    <p style="color:#94a3b8;font-size:12px;margin:0;">&copy; ${new Date().getFullYear()} Albert Physio &amp; Wellness. All rights reserved.</p>
                  </div>
                </div>
              </body>
              </html>
            `;

            const clinicHtml = `
              <!DOCTYPE html>
              <html>
              <body style="margin:0;padding:0;background:#f8fafc;font-family:Inter,Arial,sans-serif;">
                <div style="max-width:600px;margin:40px auto;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.08);">
                  <div style="background:#0f172a;padding:24px 32px;">
                    <h2 style="color:#ffffff;margin:0;font-size:18px;">New Appointment Request</h2>
                    <p style="color:#94a3b8;margin:4px 0 0;font-size:13px;">Albert Physio Admin Notification</p>
                  </div>
                  <div style="padding:32px;">
                    <table style="width:100%;border-collapse:collapse;">
                      <tr><td style="padding:10px 0;color:#64748b;font-size:14px;border-bottom:1px solid #f1f5f9;width:35%;">Patient Name</td><td style="padding:10px 0;color:#0f172a;font-size:14px;font-weight:600;border-bottom:1px solid #f1f5f9;">${safeFirstName} ${safeLastName}</td></tr>
                      <tr><td style="padding:10px 0;color:#64748b;font-size:14px;border-bottom:1px solid #f1f5f9;">Date of Birth</td><td style="padding:10px 0;color:#0f172a;font-size:14px;border-bottom:1px solid #f1f5f9;">${safeDob}</td></tr>
                      <tr><td style="padding:10px 0;color:#64748b;font-size:14px;border-bottom:1px solid #f1f5f9;">Email</td><td style="padding:10px 0;color:#0f172a;font-size:14px;border-bottom:1px solid #f1f5f9;">${safeEmail}</td></tr>
                      <tr><td style="padding:10px 0;color:#64748b;font-size:14px;border-bottom:1px solid #f1f5f9;">Phone</td><td style="padding:10px 0;color:#0f172a;font-size:14px;border-bottom:1px solid #f1f5f9;">${safePhone}</td></tr>
                      <tr><td style="padding:10px 0;color:#64748b;font-size:14px;border-bottom:1px solid #f1f5f9;">Appointment Date</td><td style="padding:10px 0;color:#0f172a;font-size:14px;font-weight:600;border-bottom:1px solid #f1f5f9;">${safeDate} at ${safeTime}</td></tr>
                      <tr><td style="padding:10px 0;color:#64748b;font-size:14px;border-bottom:1px solid #f1f5f9;">Patient Type</td><td style="padding:10px 0;color:#0f172a;font-size:14px;border-bottom:1px solid #f1f5f9;">${statusLabel}</td></tr>
                      <tr><td style="padding:10px 0;color:#64748b;font-size:14px;">Insurance</td><td style="padding:10px 0;color:#0f172a;font-size:14px;">${insuranceLabel}</td></tr>
                    </table>
                    <p style="color:#64748b;font-size:12px;margin:16px 0 0;">
                      Clinical reason details are recorded in the clinic admin portal rather than sent via email.
                    </p>
                  </div>
                </div>
              </body>
              </html>
            `;

            const subjectName = `${booking.firstName} ${booking.lastName}`.replace(/[\r\n]+/g, ' ');

            await integrations.sendEmail({
              from: `"Albert Physio & Wellness" <${process.env.EMAIL_USER}>`,
              to: booking.email,
              subject: `Booking Received — ${formattedDate} at ${displayTime}`,
              html: patientHtml,
            });

            await integrations.sendEmail({
              from: `"Albert Physio Bookings" <${process.env.EMAIL_USER}>`,
              to: process.env.EMAIL_USER,
              subject: `New Appointment: ${subjectName} — ${formattedDate} at ${displayTime}`,
              html: clinicHtml,
            });
          } catch (emailErr: unknown) {
            emailWarning = true;
            console.error('Booking notification email failed:', redactErrorForLog(emailErr));
          }
        }

        return NextResponse.json(
          {
            success: true,
            message: emailWarning
              ? 'Booking saved, but confirmation email could not be delivered.'
              : 'Booking received successfully.',
            emailWarning,
          },
          { status: 200, headers: { 'Cache-Control': 'no-store' } }
        );
      });

      return result;
    } finally {
      if (!bookingSucceeded) {
        releaseSubmissionFingerprint(fingerprint);
      }
    }
  } catch (error: unknown) {
    console.error('Booking API Route Error:', redactErrorForLog(error));
    return NextResponse.json(
      { success: false, message: 'Unable to complete booking right now. Please try again.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
