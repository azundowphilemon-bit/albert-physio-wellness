import { NextResponse } from 'next/server';
import { getClinicIntegrations } from '@/lib/google/clients';
import { redactErrorForLog, unsanitizeSheetDisplay } from '@/lib/security/sanitize';
import {
  computeBookedSlotsForDate,
  getClinicSlotsForDate,
  isValidDateString,
} from '@/lib/validation/appointments';

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const dateParam = searchParams.get('date'); // Format: YYYY-MM-DD

    if (!dateParam || !isValidDateString(dateParam)) {
      return NextResponse.json(
        { error: 'A valid date parameter (YYYY-MM-DD) is required.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const clinicSlots = getClinicSlotsForDate(dateParam);
    if (clinicSlots.length === 0) {
      return NextResponse.json(
        {
          date: dateParam,
          closed: true,
          closedReason: 'The clinic is closed on Saturdays and Sundays.',
          clinicSlots: [],
          bookedSlots: [],
        },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const integrations = getClinicIntegrations();
    if (!integrations.isCalendarConfigured()) {
      console.error('Availability check aborted: Google Calendar credentials missing.');
      return NextResponse.json(
        {
          error: 'Appointment availability cannot be verified right now. Please try again later.',
        },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const events = await integrations.listCalendarEventsForDate(dateParam);
    const { bookedSlots } = computeBookedSlotsForDate(dateParam, events, {
      includePastToday: true,
    });
    const bookedSet = new Set(bookedSlots);

    // Cross-check active (non-cancelled) bookings in Google Sheets to prevent Calendar/Sheets drift
    if (integrations.isSheetsConfigured()) {
      const { rows } = await integrations.getAllSheetRows();
      for (let i = 1; i < rows.length; i++) {
        const row = rows[i];
        const rowDate = unsanitizeSheetDisplay(row[10]);
        const rowTime = unsanitizeSheetDisplay(row[11]);
        const rowStatus = unsanitizeSheetDisplay(row[13]);
        if (
          rowDate === dateParam &&
          rowStatus !== 'Cancelled' &&
          clinicSlots.includes(rowTime)
        ) {
          bookedSet.add(rowTime);
        }
      }
    }

    return NextResponse.json(
      {
        date: dateParam,
        closed: false,
        clinicSlots,
        bookedSlots: clinicSlots.filter((s) => bookedSet.has(s)),
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error: unknown) {
    console.error('Availability API Error:', redactErrorForLog(error));
    return NextResponse.json(
      {
        error: 'Unable to check calendar availability right now. Please try again shortly.',
      },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
