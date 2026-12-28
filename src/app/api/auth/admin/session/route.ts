import { NextResponse } from 'next/server';
import { getStaffSessionFromRequest, type StaffRole } from '@/lib/security/adminSession';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const roleParam = searchParams.get('role');
  const role: StaffRole | null =
    roleParam === 'admin' || roleParam === 'it-admin' ? roleParam : null;

  if (!role) {
    return NextResponse.json({ error: 'Role parameter is required.' }, { status: 400 });
  }

  const session = getStaffSessionFromRequest(request, role);
  if (!session) {
    return NextResponse.json(
      { authenticated: false, role: null },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  return NextResponse.json(
    { authenticated: true, role: session.role },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
