import { NextResponse } from 'next/server';
import {
  getStaffSessionFromRequest,
  hasOtherValidStaffSession,
} from '@/lib/security/adminSession';
import { verifyPatientRequest } from '@/lib/security/patientAuth';
import {
  findMatchingCalendarEvent,
  getClinicIntegrations,
} from '@/lib/google/clients';
import { withSlotLocks } from '@/lib/google/bookingLock';
import {
  escapeHtml,
  redactErrorForLog,
  unsanitizeSheetDisplay,
} from '@/lib/security/sanitize';
import {
  format12Hour,
  isSlotBlockedByEvents,
  isValidDateString,
  isValidEmail,
  isValidTimeString,
  validateSlotTiming,
} from '@/lib/validation/appointments';

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as {
      email?: unknown;
      oldDate?: unknown;
      oldTime?: unknown;
      newDate?: unknown;
      newTime?: unknown;
    } | null;

    if (
      !isValidEmail(body?.email) ||
      !isValidDateString(body?.oldDate) ||
      !isValidTimeString(body?.oldTime) ||
      !isValidDateString(body?.newDate) ||
      !isValidTimeString(body?.newTime)
    ) {
      return NextResponse.json(
        { error: 'Valid email, oldDate, oldTime, newDate, and newTime are required.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const email = body.email.trim().toLowerCase();
    const oldDate = body.oldDate;
    const oldTime = body.oldTime;
    const newDate = body.newDate;
    const newTime = body.newTime;

    if (oldDate === newDate && oldTime === newTime) {
      return NextResponse.json(
        { error: 'New appointment date and time must differ from the current slot.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    // Validate new slot working hours & future Berlin time
    const timingCheck = validateSlotTiming(newDate, newTime);
    if (!timingCheck.valid) {
      return NextResponse.json(
        { error: timingCheck.reason },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    // Role-based access control: allow Clinic Admin OR owning Patient
    const adminSession = getStaffSessionFromRequest(request, 'admin');
    const patient = adminSession ? null : await verifyPatientRequest(request);

    if (!adminSession && !patient) {
      const status = hasOtherValidStaffSession(request, 'admin') ? 403 : 401;
      return NextResponse.json(
        { error: status === 403 ? 'Forbidden: insufficient role.' : 'Unauthorized' },
        { status, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    if (patient && patient.email !== email) {
      return NextResponse.json(
        { error: 'Forbidden: you can only reschedule your own appointments.' },
        { status: 403, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const integrations = getClinicIntegrations();
    if (!integrations.isSheetsConfigured() || !integrations.isCalendarConfigured()) {
      return NextResponse.json(
        { error: 'Rescheduling service is temporarily unavailable.' },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    return await withSlotLocks([`${oldDate}|${oldTime}`, `${newDate}|${newTime}`], async () => {
      // 1. Verify active appointment exists in Sheets
      const { sheetTitle, rows } = await integrations.getAllSheetRows();

      const activeRowIndex = rows.findIndex(
        (row, i) =>
          i > 0 &&
          unsanitizeSheetDisplay(row[6]).toLowerCase() === email &&
          unsanitizeSheetDisplay(row[10]) === oldDate &&
          unsanitizeSheetDisplay(row[11]) === oldTime &&
          unsanitizeSheetDisplay(row[13]) !== 'Cancelled'
      );

      if (activeRowIndex === -1) {
        const wasCancelled = rows.some(
          (row, i) =>
            i > 0 &&
            unsanitizeSheetDisplay(row[6]).toLowerCase() === email &&
            unsanitizeSheetDisplay(row[10]) === oldDate &&
            unsanitizeSheetDisplay(row[11]) === oldTime &&
            unsanitizeSheetDisplay(row[13]) === 'Cancelled'
        );
        if (wasCancelled) {
          return NextResponse.json(
            { error: 'Cannot reschedule a cancelled appointment. Please book a new appointment.' },
            { status: 409, headers: { 'Cache-Control': 'no-store' } }
          );
        }
        return NextResponse.json(
          { error: 'Appointment not found.' },
          { status: 404, headers: { 'Cache-Control': 'no-store' } }
        );
      }

      // 2. Check target slot availability in Google Sheets
      const targetTakenInSheet = rows.some((row, i) => {
        if (i === 0 || i === activeRowIndex) return false;
        return (
          unsanitizeSheetDisplay(row[10]) === newDate &&
          unsanitizeSheetDisplay(row[11]) === newTime &&
          unsanitizeSheetDisplay(row[13]) !== 'Cancelled'
        );
      });
      if (targetTakenInSheet) {
        return NextResponse.json(
          { error: 'The requested new time slot is already booked. Please select another slot.' },
          { status: 409, headers: { 'Cache-Control': 'no-store' } }
        );
      }

      // 3. Check target slot availability in Google Calendar (overlap + all-day events; fail closed!)
      let targetEvents;
      try {
        targetEvents = await integrations.listCalendarEventsForDate(newDate);
      } catch (calReadErr: unknown) {
        console.error('Reschedule target availability check failed:', redactErrorForLog(calReadErr));
        return NextResponse.json(
          { error: 'Unable to verify target slot availability in Google Calendar. No changes were made.' },
          { status: 503, headers: { 'Cache-Control': 'no-store' } }
        );
      }

      if (isSlotBlockedByEvents(newDate, newTime, targetEvents)) {
        return NextResponse.json(
          { error: 'The requested new time slot is unavailable or overlaps an existing appointment.' },
          { status: 409, headers: { 'Cache-Control': 'no-store' } }
        );
      }

      const existingRow = rows[activeRowIndex];
      const patientName =
        `${unsanitizeSheetDisplay(existingRow[1])} ${unsanitizeSheetDisplay(existingRow[2])}`.trim() ||
        email;
      const sheetRow = activeRowIndex + 1;

      // 4. Locate old Calendar event BEFORE mutating anything
      let oldEventId: string | undefined;
      try {
        const oldEvents =
          oldDate === newDate
            ? targetEvents
            : await integrations.listCalendarEventsForDate(oldDate);
        oldEventId = findMatchingCalendarEvent(oldEvents, {
          email,
          dateStr: oldDate,
          timeStr: oldTime,
          patientName,
        })?.id ?? undefined;
      } catch (oldReadErr: unknown) {
        console.error('Reschedule old event lookup failed:', redactErrorForLog(oldReadErr));
        return NextResponse.json(
          { error: 'Unable to read existing calendar event. No changes were made.' },
          { status: 502, headers: { 'Cache-Control': 'no-store' } }
        );
      }

      // 5. Create NEW Calendar event FIRST
      let newEventId: string;
      try {
        newEventId = await integrations.createCalendarEvent({
          summary: `Physio: ${patientName} (Rescheduled)`,
          description: `Email: ${email}\nRescheduled from ${oldDate} ${oldTime}`,
          dateStr: newDate,
          timeStr: newTime,
          patientEmail: email,
        });
      } catch (createErr: unknown) {
        console.error('Reschedule calendar create failed:', redactErrorForLog(createErr));
        return NextResponse.json(
          { error: 'Failed to reserve new slot in Google Calendar. Your original appointment is unchanged.' },
          { status: 502, headers: { 'Cache-Control': 'no-store' } }
        );
      }

      // 6. Update Google Sheets (K:L) — rollback new Calendar event if Sheets update fails
      try {
        await integrations.updateSheetRange(`${sheetTitle}!K${sheetRow}:L${sheetRow}`, [
          [newDate, newTime],
        ]);
      } catch (sheetErr: unknown) {
        console.error('Reschedule sheet update failed; rolling back new calendar event:', redactErrorForLog(sheetErr));
        try {
          await integrations.deleteCalendarEvent(newEventId);
        } catch (rollbackErr: unknown) {
          console.error('Reschedule calendar rollback failed:', redactErrorForLog(rollbackErr));
        }
        return NextResponse.json(
          { error: 'Failed to update appointment records. Your original appointment remains active.' },
          { status: 502, headers: { 'Cache-Control': 'no-store' } }
        );
      }

      // 7. Delete OLD Calendar event (report warning if cleanup fails rather than hiding it)
      let syncWarning: string | undefined;
      if (oldEventId) {
        try {
          await integrations.deleteCalendarEvent(oldEventId);
        } catch (delErr: unknown) {
          console.error('Reschedule old event deletion failed:', redactErrorForLog(delErr));
          syncWarning = 'New slot was saved, but the previous calendar entry could not be removed automatically.';
        }
      }

      // 8. Send HTML-escaped confirmation email
      if (integrations.isEmailConfigured() && process.env.EMAIL_USER) {
        try {
          const fmtDate = (d: string) =>
            new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', {
              weekday: 'long',
              year: 'numeric',
              month: 'long',
              day: 'numeric',
              timeZone: 'UTC',
            });

          const displayOldTime = format12Hour(oldTime);
          const displayNewTime = format12Hour(newTime);

          await integrations.sendEmail({
            from: `"Albert Physio & Wellness" <${process.env.EMAIL_USER}>`,
            to: email,
            subject: `Appointment Rescheduled — ${fmtDate(newDate)} at ${displayNewTime}`,
            html: `
              <!DOCTYPE html>
              <html>
              <body style="margin:0;padding:0;background:#f0fdfa;font-family:Inter,Arial,sans-serif;">
                <div style="max-width:600px;margin:40px auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.08);">
                  <div style="background:linear-gradient(135deg,#115e59,#0d9488);padding:40px 32px;text-align:center;">
                    <h1 style="color:#fff;margin:0;font-size:24px;">Albert Physio &amp; Wellness</h1>
                    <p style="color:#ccfbf1;margin:8px 0 0;font-size:14px;">Pokuasi, Accra, Ghana</p>
                  </div>
                  <div style="padding:32px;">
                    <h2 style="color:#0f172a;margin:0 0 8px;">Appointment Rescheduled</h2>
                    <p style="color:#64748b;font-size:15px;margin:0 0 24px;">Your appointment has been successfully rescheduled.</p>
                    <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:20px;margin-bottom:20px;">
                      <h3 style="color:#64748b;font-size:13px;margin:0 0 12px;text-transform:uppercase;letter-spacing:0.5px;">Previous Appointment</h3>
                      <p style="color:#94a3b8;font-size:14px;margin:0;text-decoration:line-through;">${escapeHtml(fmtDate(oldDate))} at ${escapeHtml(displayOldTime)}</p>
                    </div>
                    <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:12px;padding:20px;margin-bottom:20px;">
                      <h3 style="color:#166534;font-size:13px;margin:0 0 12px;text-transform:uppercase;letter-spacing:0.5px;">New Appointment</h3>
                      <table style="width:100%;border-collapse:collapse;">
                        <tr><td style="padding:8px 0;color:#64748b;font-size:14px;width:40%;">Date</td><td style="padding:8px 0;color:#0f172a;font-size:14px;font-weight:600;">${escapeHtml(fmtDate(newDate))}</td></tr>
                        <tr style="border-top:1px solid #dcfce7;"><td style="padding:8px 0;color:#64748b;font-size:14px;">Time</td><td style="padding:8px 0;color:#0f172a;font-size:14px;font-weight:600;">${escapeHtml(displayNewTime)}</td></tr>
                      </table>
                    </div>
                    <p style="color:#94a3b8;font-size:12px;text-align:center;margin:0;">
                      If you need to make further changes, log in to your patient portal.
                    </p>
                  </div>
                  <div style="background:#f8fafc;padding:20px 32px;text-align:center;border-top:1px solid #e2e8f0;">
                    <p style="color:#94a3b8;font-size:12px;margin:0;">&copy; ${new Date().getFullYear()} Albert Physio &amp; Wellness</p>
                  </div>
                </div>
              </body>
              </html>
            `,
          });
        } catch (emailErr: unknown) {
          console.error('Reschedule confirmation email failed:', redactErrorForLog(emailErr));
        }
      }

      return NextResponse.json(
        {
          success: true,
          message: syncWarning ?? 'Appointment rescheduled successfully.',
          ...(syncWarning ? { syncWarning } : {}),
        },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    });
  } catch (error: unknown) {
    console.error('Reschedule API Error:', redactErrorForLog(error));
    return NextResponse.json(
      { error: 'Unable to reschedule appointment right now.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
