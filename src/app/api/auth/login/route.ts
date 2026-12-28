import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import {
  checkRateLimit,
  getClientIp,
  rateLimitExceededResponse,
} from '@/lib/security/rateLimit';
import { isValidEmail } from '@/lib/validation/appointments';

const IP_LOGIN_LIMIT = {
  scope: 'patient-login-ip',
  maxRequests: 15,
  windowMs: 15 * 60 * 1000,
};

const EMAIL_LOGIN_LIMIT = {
  scope: 'patient-login-email',
  maxRequests: 8,
  windowMs: 15 * 60 * 1000,
};

type SignInHandler = (
  email: string,
  password: string
) => Promise<{
  session: { access_token: string; refresh_token: string } | null;
  error: string | null;
}>;

let signInHandlerOverride: SignInHandler | null = null;

export function setPatientSignInForTesting(handler: SignInHandler | null): void {
  signInHandlerOverride = handler;
}

export async function POST(request: Request) {
  try {
    const ip = getClientIp(request);
    const ipLimit = checkRateLimit(ip, IP_LOGIN_LIMIT);
    if (!ipLimit.allowed) {
      return rateLimitExceededResponse(ipLimit.retryAfterSeconds);
    }

    const body = (await request.json().catch(() => null)) as
      | { email?: unknown; password?: unknown }
      | null;

    if (!isValidEmail(body?.email) || typeof body?.password !== 'string' || body.password.length === 0) {
      return NextResponse.json({ error: 'Invalid email or password.' }, { status: 400 });
    }

    const normalizedEmail = body.email.trim().toLowerCase();
    const emailLimit = checkRateLimit(normalizedEmail, EMAIL_LOGIN_LIMIT);
    if (!emailLimit.allowed) {
      return rateLimitExceededResponse(emailLimit.retryAfterSeconds);
    }

    if (signInHandlerOverride) {
      const result = await signInHandlerOverride(normalizedEmail, body.password);
      if (result.error || !result.session) {
        return NextResponse.json({ error: 'Invalid email or password.' }, { status: 401 });
      }
      return NextResponse.json(
        {
          access_token: result.session.access_token,
          refresh_token: result.session.refresh_token,
        },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!supabaseUrl || !supabaseAnonKey) {
      return NextResponse.json(
        { error: 'Authentication service is unavailable.' },
        { status: 503 }
      );
    }

    const supabase = createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data, error } = await supabase.auth.signInWithPassword({
      email: normalizedEmail,
      password: body.password,
    });

    if (error || !data.session) {
      return NextResponse.json({ error: 'Invalid email or password.' }, { status: 401 });
    }

    return NextResponse.json(
      {
        access_token: data.session.access_token,
        refresh_token: data.session.refresh_token,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch {
    return NextResponse.json({ error: 'Unable to sign in right now.' }, { status: 500 });
  }
}
