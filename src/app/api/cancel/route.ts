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
import { withSlotLock } from '@/lib/google/bookingLock';
import { redactErrorForLog, unsanitizeSheetDisplay } from '@/lib/security/sanitize';
import {
  isValidDateString,
  isValidEmail,
  isValidTimeString,
} from '@/lib/validation/appointments';

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as {
      email?: unknown;
      appointmentDate?: unknown;
      appointmentTime?: unknown;
    } | null;

    if (
      !isValidEmail(body?.email) ||
      !isValidDateString(body?.appointmentDate) ||
      !isValidTimeString(body?.appointmentTime)
    ) {
      return NextResponse.json(
        { error: 'Valid email, appointmentDate, and appointmentTime are required.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const email = body.email.trim().toLowerCase();
    const appointmentDate = body.appointmentDate;
    const appointmentTime = body.appointmentTime;

    // Role-based access control: allow authenticated Clinic Admin OR owning Patient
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
        { error: 'Forbidden: you can only cancel your own appointments.' },
        { status: 403, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const integrations = getClinicIntegrations();
    if (!integrations.isSheetsConfigured()) {
      return NextResponse.json(
        { error: 'Appointment storage is currently unavailable.' },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const slotKey = `${appointmentDate}|${appointmentTime}`;

    return await withSlotLock(slotKey, async () => {
      const { sheetTitle, rows } = await integrations.getAllSheetRows();

      // Match active (non-cancelled) appointment row first
      const activeRowIndex = rows.findIndex(
        (row, i) =>
          i > 0 &&
          unsanitizeSheetDisplay(row[6]).toLowerCase() === email &&
          unsanitizeSheetDisplay(row[10]) === appointmentDate &&
          unsanitizeSheetDisplay(row[11]) === appointmentTime &&
          unsanitizeSheetDisplay(row[13]) !== 'Cancelled'
      );

      if (activeRowIndex === -1) {
        const alreadyCancelled = rows.some(
          (row, i) =>
            i > 0 &&
            unsanitizeSheetDisplay(row[6]).toLowerCase() === email &&
            unsanitizeSheetDisplay(row[10]) === appointmentDate &&
            unsanitizeSheetDisplay(row[11]) === appointmentTime &&
            unsanitizeSheetDisplay(row[13]) === 'Cancelled'
        );

        if (alreadyCancelled) {
          return NextResponse.json(
            { error: 'This appointment has already been cancelled.' },
            { status: 409, headers: { 'Cache-Control': 'no-store' } }
          );
        }

        return NextResponse.json(
          { error: 'Appointment not found.' },
          { status: 404, headers: { 'Cache-Control': 'no-store' } }
        );
      }

      const matchedRow = rows[activeRowIndex];
      const patientName = `${unsanitizeSheetDisplay(matchedRow[1])} ${unsanitizeSheetDisplay(matchedRow[2])}`.trim();
      const sheetRowNumber = activeRowIndex + 1;

      // 1. Delete matching Google Calendar event FIRST so calendar failure aborts cleanly before sheet mutation
      let calendarDeleted = false;
      if (integrations.isCalendarConfigured()) {
        try {
          const events = await integrations.listCalendarEventsForDate(appointmentDate);
          const matchingEvent = findMatchingCalendarEvent(events, {
            email,
            dateStr: appointmentDate,
            timeStr: appointmentTime,
            patientName,
          });

          if (matchingEvent?.id) {
            await integrations.deleteCalendarEvent(matchingEvent.id);
            calendarDeleted = true;
          }
        } catch (calErr: unknown) {
          console.error('Calendar cancellation sync error:', redactErrorForLog(calErr));
          return NextResponse.json(
            {
              error: 'Failed to synchronize cancellation with Google Calendar. Please try again.',
              syncFailed: 'calendar',
            },
            { status: 502, headers: { 'Cache-Control': 'no-store' } }
          );
        }
      }

      // 2. Mark column N as Cancelled in Google Sheets (RAW mode)
      try {
        await integrations.updateSheetRange(`${sheetTitle}!N${sheetRowNumber}`, [['Cancelled']]);
      } catch (sheetErr: unknown) {
        console.error('Sheets cancellation update error:', redactErrorForLog(sheetErr));
        return NextResponse.json(
          {
            error: calendarDeleted
              ? 'Calendar event was cancelled, but updating clinic records failed. Please notify clinic staff.'
              : 'Failed to update appointment status in clinic records.',
            syncFailed: 'sheets',
            calendarDeleted,
          },
          { status: 502, headers: { 'Cache-Control': 'no-store' } }
        );
      }

      return NextResponse.json(
        {
          success: true,
          message: 'Appointment cancelled successfully.',
          calendarDeleted,
          sheetUpdated: true,
        },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    });
  } catch (error: unknown) {
    console.error('Cancel API Error:', redactErrorForLog(error));
    return NextResponse.json(
      { error: 'Unable to cancel appointment right now.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
