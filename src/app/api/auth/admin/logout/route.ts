import { NextResponse } from 'next/server';
import { clearStaffSessionCookie, type StaffRole } from '@/lib/security/adminSession';

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { role?: unknown };
  const response = NextResponse.json(
    { authenticated: false },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );

  if (body?.role === 'admin' || body?.role === 'it-admin') {
    clearStaffSessionCookie(response, body.role as StaffRole);
  } else {
    clearStaffSessionCookie(response, 'admin');
    clearStaffSessionCookie(response, 'it-admin');
  }

  return response;
}
