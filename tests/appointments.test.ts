import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { GET as getAvailability } from '@/app/api/availability/route';
import { POST as createBooking } from '@/app/api/book/route';
import { POST as cancelAppointment } from '@/app/api/cancel/route';
import { POST as rescheduleAppointment } from '@/app/api/reschedule/route';
import { POST as adminLogin } from '@/app/api/auth/admin/login/route';
import { setPatientVerifierForTesting } from '@/lib/security/patientAuth';
import { resetRateLimitsForTesting } from '@/lib/security/rateLimit';
import { resetLocksForTesting } from '@/lib/google/bookingLock';
import {
  setIntegrationsForTesting,
  type ClinicIntegrations,
} from '@/lib/google/clients';
import {
  computeBookedSlotsForDate,
  zonedDateTimeToUtcMs,
  type CalendarEventLike,
} from '@/lib/validation/appointments';

// Pick a guaranteed future weekday (next year's first Monday & Friday & Saturday)
const FUTURE_MON = '2027-06-14'; // Monday (CEST UTC+2)
const FUTURE_TUE = '2027-06-15'; // Tuesday
const FUTURE_FRI = '2027-06-18'; // Friday (08:00-15:00 -> last slot 14:00)
const FUTURE_SAT = '2027-06-19'; // Saturday (Closed)

interface MockStore {
  events: CalendarEventLike[];
  rows: string[][];
  emails: { to: string; subject: string; html: string }[];
  failCalendarList?: boolean;
  failCalendarCreate?: boolean;
  failCalendarDelete?: boolean;
  failSheetAppend?: boolean;
  failSheetUpdate?: boolean;
  createDelayMs?: number;
}

function makeMockIntegrations(store: MockStore): ClinicIntegrations {
  let eventSeq = 1;
  return {
    isCalendarConfigured: () => true,
    isSheetsConfigured: () => true,
    isEmailConfigured: () => true,
    async listCalendarEventsForDate() {
      if (store.failCalendarList) throw new Error('Simulated Calendar outage');
      return [...store.events];
    },
    async createCalendarEvent(params) {
      if (store.createDelayMs) {
        await new Promise((r) => setTimeout(r, store.createDelayMs));
      }
      if (store.failCalendarCreate) throw new Error('Simulated Calendar write failure');
      const id = `evt-${eventSeq++}`;
      const startMs = zonedDateTimeToUtcMs(params.dateStr, `${params.timeStr}:00`);
      const endMs = startMs + 60 * 60 * 1000;
      store.events.push({
        id,
        status: 'confirmed',
        summary: params.summary,
        description: params.description,
        start: { dateTime: new Date(startMs).toISOString() },
        end: { dateTime: new Date(endMs).toISOString() },
        extendedProperties: {
          private: {
            patientEmail: params.patientEmail.toLowerCase(),
            appointmentDate: params.dateStr,
            appointmentTime: params.timeStr,
          },
        },
      });
      return id;
    },
    async deleteCalendarEvent(eventId) {
      if (store.failCalendarDelete) throw new Error('Simulated Calendar delete failure');
      store.events = store.events.filter((e) => e.id !== eventId);
    },
    async getSheetTitle() {
      return 'Sheet1';
    },
    async getAllSheetRows() {
      return { sheetTitle: 'Sheet1', rows: store.rows.map((r) => [...r]) };
    },
    async appendSheetRow(values) {
      if (store.failSheetAppend) throw new Error('Simulated Sheets write failure');
      store.rows.push([...values]);
    },
    async updateSheetRange(range, values) {
      if (store.failSheetUpdate) throw new Error('Simulated Sheets update failure');
      const match = /!([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/.exec(range);
      assert.ok(match, `Unexpected range: ${range}`);
      const startCol = match[1].charCodeAt(0) - 65;
      const rowNum = Number(match[2]) - 1;
      const row = store.rows[rowNum];
      assert.ok(row, `Row ${rowNum} not found`);
      const rowValues = values[0];
      for (let i = 0; i < rowValues.length; i++) {
        row[startCol + i] = rowValues[i];
      }
    },
    async sendEmail(msg) {
      store.emails.push({ to: msg.to, subject: msg.subject, html: msg.html });
    },
  };
}

function validBookingPayload(overrides: Record<string, unknown> = {}) {
  return {
    firstName: 'Clara',
    lastName: 'Sample',
    dateOfBirth: '1992-04-10',
    email: 'clara@example.test',
    phone: '+491701112223',
    address: 'Example Lane 5',
    city: 'Berlin',
    patientStatus: 'new',
    insuranceType: 'public',
    appointmentDate: FUTURE_MON,
    appointmentTime: '10:00',
    appointmentDetails: 'Lower back stiffness assessment',
    ...overrides,
  };
}

describe('Availability & Appointment Lifecycle', () => {
  let store: MockStore;
  const origAdmin = process.env.ADMIN_PASSWORD;
  const origEmailUser = process.env.EMAIL_USER;

  beforeEach(() => {
    process.env.ADMIN_PASSWORD = 'AdminTestPassword!99';
    process.env.EMAIL_USER = 'clinic-test@example.test';
    resetRateLimitsForTesting();
    resetLocksForTesting();
    store = {
      events: [],
      rows: [['Timestamp', 'First', 'Last', 'DOB', 'Status', 'Ins', 'Email', 'Phone', 'Addr', 'City', 'Date', 'Time', 'Details', 'ApptStatus']],
      emails: [],
    };
    setIntegrationsForTesting(makeMockIntegrations(store));
    setPatientVerifierForTesting(async (token) => {
      if (token === 'clara-token') return { id: 'p-1', email: 'clara@example.test' };
      if (token === 'david-token') return { id: 'p-2', email: 'david@example.test' };
      return null;
    });
  });

  afterEach(() => {
    process.env.ADMIN_PASSWORD = origAdmin;
    process.env.EMAIL_USER = origEmailUser;
    setIntegrationsForTesting(null);
    setPatientVerifierForTesting(null);
    resetRateLimitsForTesting();
    resetLocksForTesting();
  });

  it('enforces working hours (Mon-Thu, Friday 08:00-15:00, Weekend closed) and interval overlaps', async () => {
    // Saturday is closed
    const satRes = await getAvailability(new Request(`http://localhost/api/availability?date=${FUTURE_SAT}`));
    assert.equal(satRes.status, 200);
    const satData = await satRes.json();
    assert.equal(satData.closed, true);
    assert.deepEqual(satData.clinicSlots, []);

    // Friday ends at 15:00 -> last slot is 14:00
    const friRes = await getAvailability(new Request(`http://localhost/api/availability?date=${FUTURE_FRI}`));
    assert.equal(friRes.status, 200);
    const friData = await friRes.json();
    assert.equal(friData.closed, false);
    assert.equal(friData.clinicSlots[0], '08:00');
    assert.equal(friData.clinicSlots[friData.clinicSlots.length - 1], '14:00');

    // Overlapping event 09:30–10:30 Berlin time must block BOTH 09:00 and 10:00, not 08:00 or 11:00
    const overlapStart = zonedDateTimeToUtcMs(FUTURE_MON, '09:30:00');
    const overlapEnd = zonedDateTimeToUtcMs(FUTURE_MON, '10:30:00');
    const result = computeBookedSlotsForDate(
      FUTURE_MON,
      [
        {
          id: 'ev-overlap',
          status: 'confirmed',
          start: { dateTime: new Date(overlapStart).toISOString() },
          end: { dateTime: new Date(overlapEnd).toISOString() },
        },
      ],
      { includePastToday: false }
    );
    assert.deepEqual(result.bookedSlots, ['09:00', '10:00']);

    // All-day event covering ONLY FUTURE_TUE must NOT block FUTURE_MON
    const allDayCheck = computeBookedSlotsForDate(
      FUTURE_MON,
      [{ id: 'ev-allday', status: 'confirmed', start: { date: FUTURE_TUE }, end: { date: '2027-06-16' } }],
      { includePastToday: false }
    );
    assert.deepEqual(allDayCheck.bookedSlots, []);

    // Availability also cross-checks active (non-cancelled) Google Sheet bookings
    store.rows.push([
      '2027-06-01T08:00:00Z', 'Elena', 'Test', '1993-01-01', 'New Patient', 'Public',
      'elena@example.test', '+491701234560', '', '', FUTURE_MON, '15:00', 'Assessment', '',
    ]);
    const sheetDriftRes = await getAvailability(new Request(`http://localhost/api/availability?date=${FUTURE_MON}`));
    assert.equal(sheetDriftRes.status, 200);
    const sheetDriftData = await sheetDriftRes.json();
    assert.ok(sheetDriftData.bookedSlots.includes('15:00'), 'Availability must include active Sheet bookings');
  });

  it('never treats Calendar API failure as available (fails closed with 503)', async () => {
    store.failCalendarList = true;
    const res = await getAvailability(new Request(`http://localhost/api/availability?date=${FUTURE_MON}`));
    assert.equal(res.status, 503);
    const data = await res.json();
    assert.ok(data.error);
    assert.equal(data.bookedSlots, undefined);
  });

  it('creates a valid booking and rejects invalid or unauthenticated bookings', async () => {
    const unauth = await createBooking(
      new Request('http://localhost/api/book', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(validBookingPayload()),
      })
    );
    assert.equal(unauth.status, 401);

    const weekend = await createBooking(
      new Request('http://localhost/api/book', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer clara-token' },
        body: JSON.stringify(validBookingPayload({ appointmentDate: FUTURE_SAT })),
      })
    );
    assert.equal(weekend.status, 400);

    const friLate = await createBooking(
      new Request('http://localhost/api/book', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer clara-token' },
        body: JSON.stringify(validBookingPayload({ appointmentDate: FUTURE_FRI, appointmentTime: '16:00' })),
      })
    );
    assert.equal(friLate.status, 400);

    const okRes = await createBooking(
      new Request('http://localhost/api/book', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer clara-token' },
        body: JSON.stringify(validBookingPayload()),
      })
    );
    assert.equal(okRes.status, 200);
    assert.equal(store.events.length, 1);
    assert.equal(store.rows.length, 2);
    assert.equal(store.emails.length, 2);

    // Duplicate booking for same slot rejected with 409
    const dupRes = await createBooking(
      new Request('http://localhost/api/book', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer clara-token' },
        body: JSON.stringify(validBookingPayload()),
      })
    );
    assert.equal(dupRes.status, 409);
  });

  it('prevents double bookings during simultaneous concurrent requests for the same slot', async () => {
    store.createDelayMs = 40;

    const req1 = createBooking(
      new Request('http://localhost/api/book', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer clara-token' },
        body: JSON.stringify(validBookingPayload({ email: 'clara@example.test', appointmentTime: '11:00' })),
      })
    );
    const req2 = createBooking(
      new Request('http://localhost/api/book', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer david-token' },
        body: JSON.stringify(
          validBookingPayload({
            firstName: 'David',
            email: 'david@example.test',
            appointmentTime: '11:00',
          })
        ),
      })
    );

    const [res1, res2] = await Promise.all([req1, req2]);
    const statuses = [res1.status, res2.status].sort();
    assert.deepEqual(statuses, [200, 409]);
    assert.equal(store.events.length, 1);
    assert.equal(store.rows.length, 2);
  });

  it('rolls back Calendar event when Google Sheets append fails (sync safety)', async () => {
    store.failSheetAppend = true;
    const res = await createBooking(
      new Request('http://localhost/api/book', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer clara-token' },
        body: JSON.stringify(validBookingPayload({ appointmentTime: '12:00' })),
      })
    );
    assert.equal(res.status, 502);
    assert.equal(store.events.length, 0, 'Calendar event should be rolled back on Sheets failure');
    assert.equal(store.emails.length, 0, 'Emails must not be sent when booking fails');
  });

  it('supports patient and admin cancellation while verifying ownership and Calendar sync', async () => {
    // Create booking first
    const bookRes = await createBooking(
      new Request('http://localhost/api/book', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer clara-token' },
        body: JSON.stringify(validBookingPayload({ appointmentTime: '13:00' })),
      })
    );
    assert.equal(bookRes.status, 200);

    // Another patient cannot cancel Clara's appointment -> 403
    const forbiddenCancel = await cancelAppointment(
      new Request('http://localhost/api/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer david-token' },
        body: JSON.stringify({
          email: 'clara@example.test',
          appointmentDate: FUTURE_MON,
          appointmentTime: '13:00',
        }),
      })
    );
    assert.equal(forbiddenCancel.status, 403);

    // Calendar delete failure reports 502 and leaves Sheet untouched
    store.failCalendarDelete = true;
    const failedCancel = await cancelAppointment(
      new Request('http://localhost/api/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer clara-token' },
        body: JSON.stringify({
          email: 'clara@example.test',
          appointmentDate: FUTURE_MON,
          appointmentTime: '13:00',
        }),
      })
    );
    assert.equal(failedCancel.status, 502);
    assert.notEqual(store.rows[1][13], 'Cancelled');
    store.failCalendarDelete = false;

    // Admin logs in and cancels Clara's appointment -> 200
    const loginRes = await adminLogin(
      new Request('http://localhost/api/auth/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.55' },
        body: JSON.stringify({ role: 'admin', password: process.env.ADMIN_PASSWORD }),
      })
    );
    const adminCookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];

    const adminCancelRes = await cancelAppointment(
      new Request('http://localhost/api/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: adminCookie },
        body: JSON.stringify({
          email: 'clara@example.test',
          appointmentDate: FUTURE_MON,
          appointmentTime: '13:00',
        }),
      })
    );
    assert.equal(adminCancelRes.status, 200);
    assert.equal(store.events.length, 0);
    assert.equal(store.rows[1][13], 'Cancelled');
  });

  it('validates target slot availability and rolls back on failure during rescheduling', async () => {
    // Clara books 09:00, David books 14:00
    await createBooking(
      new Request('http://localhost/api/book', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer clara-token' },
        body: JSON.stringify(validBookingPayload({ appointmentTime: '09:00' })),
      })
    );
    await createBooking(
      new Request('http://localhost/api/book', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer david-token' },
        body: JSON.stringify(
          validBookingPayload({ firstName: 'David', email: 'david@example.test', appointmentTime: '14:00' })
        ),
      })
    );

    // Clara cannot reschedule onto David's occupied 14:00 slot -> 409
    const conflictRes = await rescheduleAppointment(
      new Request('http://localhost/api/reschedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer clara-token' },
        body: JSON.stringify({
          email: 'clara@example.test',
          oldDate: FUTURE_MON,
          oldTime: '09:00',
          newDate: FUTURE_MON,
          newTime: '14:00',
        }),
      })
    );
    assert.equal(conflictRes.status, 409);

    // Sheets failure during reschedule rolls back new Calendar event -> 502
    store.failSheetUpdate = true;
    const rollbackRes = await rescheduleAppointment(
      new Request('http://localhost/api/reschedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer clara-token' },
        body: JSON.stringify({
          email: 'clara@example.test',
          oldDate: FUTURE_MON,
          oldTime: '09:00',
          newDate: FUTURE_TUE,
          newTime: '10:00',
        }),
      })
    );
    assert.equal(rollbackRes.status, 502);
    assert.equal(store.events.length, 2, 'New calendar event should be rolled back on Sheets error');
    store.failSheetUpdate = false;

    // Valid reschedule succeeds and moves Calendar + Sheets cleanly
    const okResched = await rescheduleAppointment(
      new Request('http://localhost/api/reschedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer clara-token' },
        body: JSON.stringify({
          email: 'clara@example.test',
          oldDate: FUTURE_MON,
          oldTime: '09:00',
          newDate: FUTURE_TUE,
          newTime: '10:00',
        }),
      })
    );
    assert.equal(okResched.status, 200);
    assert.equal(store.rows[1][10], FUTURE_TUE);
    assert.equal(store.rows[1][11], '10:00');
    assert.equal(store.events.length, 2);
  });
});
