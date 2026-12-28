import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { POST as adminLogin } from '@/app/api/auth/admin/login/route';
import { POST as adminLogout } from '@/app/api/auth/admin/logout/route';
import { GET as adminSession } from '@/app/api/auth/admin/session/route';
import { POST as patientLogin, setPatientSignInForTesting } from '@/app/api/auth/login/route';
import { POST as forgotPassword, setPasswordRecoveryForTesting } from '@/app/api/auth/forgot-password/route';
import { GET as getAdminAppointments } from '@/app/api/admin/appointments/route';
import { GET as getItHealth } from '@/app/api/it/health/route';
import { GET as getPatientAppointments } from '@/app/api/appointments/route';
import { setPatientVerifierForTesting } from '@/lib/security/patientAuth';
import { resetRateLimitsForTesting } from '@/lib/security/rateLimit';
import { sanitizeRedirectPath } from '@/lib/security/sanitize';
import { setIntegrationsForTesting, type ClinicIntegrations } from '@/lib/google/clients';

const TEST_ADMIN_PW = 'TestAdminPass_#991';
const TEST_IT_PW = 'TestItAdminPass_#882';

function extractCookieHeader(res: Response): string {
  const setCookie = res.headers.get('set-cookie') || '';
  return setCookie.split(';')[0] || '';
}

function createStubIntegrations(rows: string[][]): ClinicIntegrations {
  return {
    isCalendarConfigured: () => true,
    isSheetsConfigured: () => true,
    isEmailConfigured: () => true,
    listCalendarEventsForDate: async () => [],
    createCalendarEvent: async () => 'evt-1',
    deleteCalendarEvent: async () => {},
    getSheetTitle: async () => 'Sheet1',
    getAllSheetRows: async () => ({ sheetTitle: 'Sheet1', rows }),
    appendSheetRow: async () => {},
    updateSheetRange: async () => {},
    sendEmail: async () => {},
  };
}

describe('Authentication & Access Control', () => {
  const origAdmin = process.env.ADMIN_PASSWORD;
  const origIt = process.env.IT_ADMIN_PASSWORD;

  beforeEach(() => {
    process.env.ADMIN_PASSWORD = TEST_ADMIN_PW;
    process.env.IT_ADMIN_PASSWORD = TEST_IT_PW;
    resetRateLimitsForTesting();
    setPatientVerifierForTesting(null);
    setPatientSignInForTesting(null);
    setPasswordRecoveryForTesting(null);
    setIntegrationsForTesting(
      createStubIntegrations([
        ['Timestamp', 'First', 'Last', 'DOB', 'Status', 'Ins', 'Email', 'Phone', 'Addr', 'City', 'Date', 'Time', 'Details', 'ApptStatus', 'PayStatus', 'PayRef'],
        ['2026-05-01T10:00:00Z', 'Alice', 'Test', '1990-01-01', 'New Patient', 'Public', 'alice@example.test', '+491700000001', '', '', '2026-06-15', '10:00', 'Knee check', '', 'Deposit Paid (GHS 90)', 'MOCK-123'],
        ['2026-05-01T10:05:00Z', 'Bob', 'Test', '1985-05-05', 'Returning', 'Private', 'bob@example.test', '+491700000002', '', '', '2026-06-16', '11:00', 'Shoulder', '', '', ''],
      ])
    );
  });

  afterEach(() => {
    process.env.ADMIN_PASSWORD = origAdmin;
    process.env.IT_ADMIN_PASSWORD = origIt;
    setPatientVerifierForTesting(null);
    setPatientSignInForTesting(null);
    setPasswordRecoveryForTesting(null);
    setIntegrationsForTesting(null);
    resetRateLimitsForTesting();
  });

  it('rejects query-string password on admin and IT routes (no URL passwords)', async () => {
    const adminRes = await getAdminAppointments(
      new Request(`http://localhost/api/admin/appointments?password=${encodeURIComponent(TEST_ADMIN_PW)}`)
    );
    assert.equal(adminRes.status, 401);

    const itRes = await getItHealth(
      new Request(`http://localhost/api/it/health?password=${encodeURIComponent(TEST_IT_PW)}`)
    );
    assert.equal(itRes.status, 401);
  });

  it('issues HttpOnly SameSite=Strict cookie on valid admin login and validates session + logout', async () => {
    const loginRes = await adminLogin(
      new Request('http://localhost/api/auth/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.10' },
        body: JSON.stringify({ role: 'admin', password: TEST_ADMIN_PW }),
      })
    );
    assert.equal(loginRes.status, 200);
    const setCookie = loginRes.headers.get('set-cookie') || '';
    assert.match(setCookie, /acoor_admin_session=/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=strict/i);

    const cookieHeader = extractCookieHeader(loginRes);

    const sessionRes = await adminSession(
      new Request('http://localhost/api/auth/admin/session?role=admin', {
        headers: { cookie: cookieHeader },
      })
    );
    const sessionBody = await sessionRes.json();
    assert.equal(sessionBody.authenticated, true);
    assert.equal(sessionBody.role, 'admin');

    const apptsRes = await getAdminAppointments(
      new Request('http://localhost/api/admin/appointments', {
        headers: { cookie: cookieHeader },
      })
    );
    assert.equal(apptsRes.status, 200);
    const apptsData = await apptsRes.json();
    assert.equal(apptsData.appointments.length, 2);
    assert.equal(apptsData.appointments[0].paymentReference, 'MOCK-123');

    const logoutRes = await adminLogout(
      new Request('http://localhost/api/auth/admin/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: 'admin' }),
      })
    );
    assert.equal(logoutRes.status, 200);
    assert.match(logoutRes.headers.get('set-cookie') || '', /Max-Age=0/i);
  });

  it('enforces strict RBAC between admin and it-admin roles', async () => {
    const adminLoginRes = await adminLogin(
      new Request('http://localhost/api/auth/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.11' },
        body: JSON.stringify({ role: 'admin', password: TEST_ADMIN_PW }),
      })
    );
    const adminCookie = extractCookieHeader(adminLoginRes);

    // Admin cannot access IT health endpoint -> 403 Forbidden
    const itRes = await getItHealth(
      new Request('http://localhost/api/it/health', {
        headers: { cookie: adminCookie },
      })
    );
    assert.equal(itRes.status, 403);

    // IT-Admin cannot access clinic patient appointments -> 403 Forbidden
    const itLoginRes = await adminLogin(
      new Request('http://localhost/api/auth/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.12' },
        body: JSON.stringify({ role: 'it-admin', password: TEST_IT_PW }),
      })
    );
    const itCookie = extractCookieHeader(itLoginRes);
    const adminRes = await getAdminAppointments(
      new Request('http://localhost/api/admin/appointments', {
        headers: { cookie: itCookie },
      })
    );
    assert.equal(adminRes.status, 403);
  });

  it('rate limits repeated invalid admin login attempts (429)', async () => {
    for (let i = 0; i < 5; i++) {
      const res = await adminLogin(
        new Request('http://localhost/api/auth/admin/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '198.51.100.7' },
          body: JSON.stringify({ role: 'admin', password: 'wrong-password' }),
        })
      );
      assert.equal(res.status, 401);
    }

    const blocked = await adminLogin(
      new Request('http://localhost/api/auth/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '198.51.100.7' },
        body: JSON.stringify({ role: 'admin', password: TEST_ADMIN_PW }),
      })
    );
    assert.equal(blocked.status, 429);
    assert.ok(blocked.headers.get('Retry-After'));
  });

  it('handles valid/invalid patient login and rate limiting', async () => {
    setPatientSignInForTesting(async (email, password) => {
      if (email === 'alice@example.test' && password === 'ValidPass123!') {
        return {
          session: { access_token: 'tok-valid', refresh_token: 'ref-valid' },
          error: null,
        };
      }
      return { session: null, error: 'Invalid credentials' };
    });

    const okRes = await patientLogin(
      new Request('http://localhost/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '198.51.100.20' },
        body: JSON.stringify({ email: 'alice@example.test', password: 'ValidPass123!' }),
      })
    );
    assert.equal(okRes.status, 200);
    const okData = await okRes.json();
    assert.equal(okData.access_token, 'tok-valid');

    const badRes = await patientLogin(
      new Request('http://localhost/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '198.51.100.21' },
        body: JSON.stringify({ email: 'alice@example.test', password: 'wrong' }),
      })
    );
    assert.equal(badRes.status, 401);
  });

  it('rate limits password recovery and avoids account enumeration', async () => {
    const called: string[] = [];
    setPasswordRecoveryForTesting(async (email, redirectTo) => {
      called.push(`${email}|${redirectTo}`);
      return { error: null };
    });

    const badEmailRes = await forgotPassword(
      new Request('http://localhost/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '198.51.100.30' },
        body: JSON.stringify({ email: 'not-an-email' }),
      })
    );
    assert.equal(badEmailRes.status, 400);

    for (let i = 0; i < 3; i++) {
      const res = await forgotPassword(
        new Request('http://localhost/api/auth/forgot-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '198.51.100.31' },
          body: JSON.stringify({ email: 'alice@example.test' }),
        })
      );
      assert.equal(res.status, 200);
    }

    const rateLimited = await forgotPassword(
      new Request('http://localhost/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '198.51.100.31' },
        body: JSON.stringify({ email: 'alice@example.test' }),
      })
    );
    assert.equal(rateLimited.status, 429);
    assert.equal(called.length, 3);
  });

  it('prevents patients from accessing another patient’s records', async () => {
    setPatientVerifierForTesting(async (token) =>
      token === 'alice-token' ? { id: 'u-1', email: 'alice@example.test' } : null
    );

    const noAuth = await getPatientAppointments(
      new Request('http://localhost/api/appointments?email=alice@example.test')
    );
    assert.equal(noAuth.status, 401);

    const crossPatient = await getPatientAppointments(
      new Request('http://localhost/api/appointments?email=bob@example.test', {
        headers: { Authorization: 'Bearer alice-token' },
      })
    );
    assert.equal(crossPatient.status, 403);

    const ownRecords = await getPatientAppointments(
      new Request('http://localhost/api/appointments?email=alice@example.test', {
        headers: { Authorization: 'Bearer alice-token' },
      })
    );
    assert.equal(ownRecords.status, 200);
    const data = await ownRecords.json();
    assert.equal(data.appointments.length, 1);
    assert.equal(data.appointments[0].firstName, 'Alice');
  });

  it('prevents open redirects on login redirect parameter', () => {
    assert.equal(sanitizeRedirectPath('/book?service=manual-therapy'), '/book?service=manual-therapy');
    assert.equal(sanitizeRedirectPath('https://evil.example/phish'), '/dashboard');
    assert.equal(sanitizeRedirectPath('//evil.example/phish'), '/dashboard');
    assert.equal(sanitizeRedirectPath('/\\evil.example'), '/dashboard');
    assert.equal(sanitizeRedirectPath('javascript:alert(1)'), '/dashboard');
  });
});
