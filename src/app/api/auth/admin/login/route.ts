import { NextResponse } from 'next/server';
import {
  isStaffRoleConfigured,
  setStaffSessionCookie,
  verifyStaffPassword,
  type StaffRole,
} from '@/lib/security/adminSession';
import {
  checkRateLimit,
  getClientIp,
  rateLimitExceededResponse,
} from '@/lib/security/rateLimit';

const ADMIN_LOGIN_LIMIT = {
  scope: 'staff-login',
  maxRequests: 5,
  windowMs: 15 * 60 * 1000, // 15 minutes
};

export async function POST(request: Request) {
  try {
    const ip = getClientIp(request);
    const body = (await request.json().catch(() => null)) as
      | { role?: unknown; password?: unknown }
      | null;

    const role: StaffRole | null =
      body?.role === 'admin' || body?.role === 'it-admin' ? body.role : null;

    if (!role) {
      return NextResponse.json({ error: 'Invalid staff role.' }, { status: 400 });
    }

    const rateCheck = checkRateLimit(`${role}:${ip}`, ADMIN_LOGIN_LIMIT);
    if (!rateCheck.allowed) {
      return rateLimitExceededResponse(rateCheck.retryAfterSeconds);
    }

    if (!isStaffRoleConfigured(role)) {
      return NextResponse.json(
        { error: 'Staff authentication is not configured on the server.' },
        { status: 503 }
      );
    }

    if (typeof body?.password !== 'string' || body.password.length === 0 || body.password.length > 256) {
      return NextResponse.json({ error: 'Invalid credentials.' }, { status: 401 });
    }

    const valid = verifyStaffPassword(role, body.password);
    if (!valid) {
      return NextResponse.json({ error: 'Invalid credentials.' }, { status: 401 });
    }

    const response = NextResponse.json(
      { authenticated: true, role },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
    setStaffSessionCookie(response, role);
    return response;
  } catch {
    return NextResponse.json({ error: 'Authentication failed.' }, { status: 500 });
  }
}
