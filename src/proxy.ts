import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import {
  getStaffSessionFromRequest,
  hasOtherValidStaffSession,
} from '@/lib/security/adminSession';

/**
 * Next.js 16 Proxy providing defense-in-depth at the request boundary for:
 * 1. Privileged admin and IT-admin API routes.
 * 2. Gating the legacy mock payment endpoint (/api/payment) so it cannot be
 *    invoked in production or create false payment confirmations until a
 *    real payment provider is authorized.
 * 3. Setting Cache-Control: no-store on all API responses.
 * Individual route handlers ALSO verify authentication and role permissions.
 */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname === '/api/payment' || pathname.startsWith('/api/payment/')) {
    if (process.env.ENABLE_MOCK_PAYMENT !== 'true') {
      return NextResponse.json(
        {
          error:
            'Online payment processing is not currently enabled. No payment is required to submit a booking request.',
        },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const authHeader = request.headers.get('Authorization') || '';
    if (!/^Bearer\s+[^\s]+$/i.test(authHeader.trim())) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401, headers: { 'Cache-Control': 'no-store' } }
      );
    }
  }

  if (pathname.startsWith('/api/admin/')) {
    const adminSession = getStaffSessionFromRequest(request, 'admin');
    if (!adminSession) {
      const status = hasOtherValidStaffSession(request, 'admin') ? 403 : 401;
      return NextResponse.json(
        { error: status === 403 ? 'Forbidden' : 'Unauthorized' },
        { status, headers: { 'Cache-Control': 'no-store' } }
      );
    }
  }

  if (pathname.startsWith('/api/it/')) {
    const itSession = getStaffSessionFromRequest(request, 'it-admin');
    if (!itSession) {
      const status = hasOtherValidStaffSession(request, 'it-admin') ? 403 : 401;
      return NextResponse.json(
        { error: status === 403 ? 'Forbidden' : 'Unauthorized' },
        { status, headers: { 'Cache-Control': 'no-store' } }
      );
    }
  }

  const response = NextResponse.next();
  if (pathname.startsWith('/api/')) {
    response.headers.set('Cache-Control', 'no-store');
  }
  return response;
}

export const config = {
  matcher: ['/api/:path*'],
};
