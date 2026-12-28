import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import {
  checkRateLimit,
  getClientIp,
  rateLimitExceededResponse,
} from '@/lib/security/rateLimit';
import { isValidEmail } from '@/lib/validation/appointments';
import { getSiteUrl } from '@/lib/siteUrl';

const RECOVERY_IP_LIMIT = {
  scope: 'password-recovery-ip',
  maxRequests: 5,
  windowMs: 15 * 60 * 1000,
};

const RECOVERY_EMAIL_LIMIT = {
  scope: 'password-recovery-email',
  maxRequests: 3,
  windowMs: 15 * 60 * 1000,
};

type RecoveryHandler = (email: string, redirectTo: string) => Promise<{ error: string | null }>;

let recoveryHandlerOverride: RecoveryHandler | null = null;

export function setPasswordRecoveryForTesting(handler: RecoveryHandler | null): void {
  recoveryHandlerOverride = handler;
}

function resolveSafeRedirectOrigin(request: Request): string {
  const configuredSite = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (configuredSite) {
    try {
      const parsed = new URL(configuredSite);
      if (parsed.protocol === 'https:' || parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') {
        return parsed.origin;
      }
    } catch {
      // Fall through to request URL
    }
  }
  try {
    return new URL(request.url).origin;
  } catch {
    return getSiteUrl();
  }
}

export async function POST(request: Request) {
  try {
    const ip = getClientIp(request);
    const ipLimit = checkRateLimit(ip, RECOVERY_IP_LIMIT);
    if (!ipLimit.allowed) {
      return rateLimitExceededResponse(ipLimit.retryAfterSeconds);
    }

    const body = (await request.json().catch(() => null)) as { email?: unknown } | null;
    if (!isValidEmail(body?.email)) {
      return NextResponse.json({ error: 'Please enter a valid email address.' }, { status: 400 });
    }

    const normalizedEmail = body.email.trim().toLowerCase();
    const emailLimit = checkRateLimit(normalizedEmail, RECOVERY_EMAIL_LIMIT);
    if (!emailLimit.allowed) {
      return rateLimitExceededResponse(emailLimit.retryAfterSeconds);
    }

    const redirectTo = `${resolveSafeRedirectOrigin(request)}/reset-password`;

    if (recoveryHandlerOverride) {
      await recoveryHandlerOverride(normalizedEmail, redirectTo);
      return NextResponse.json(
        {
          success: true,
          message: 'If an account exists for that email, a password reset link has been sent.',
        },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!supabaseUrl || !supabaseAnonKey) {
      return NextResponse.json(
        { error: 'Password recovery service is unavailable.' },
        { status: 503 }
      );
    }

    const supabase = createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { error } = await supabase.auth.resetPasswordForEmail(normalizedEmail, {
      redirectTo,
    });

    if (error && error.status === 429) {
      return NextResponse.json(
        { error: 'Too many password reset requests. Please try again later.' },
        { status: 429 }
      );
    }

    // Always return a generic success response to prevent account enumeration
    return NextResponse.json(
      {
        success: true,
        message: 'If an account exists for that email, a password reset link has been sent.',
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch {
    return NextResponse.json(
      { error: 'Unable to process password recovery request.' },
      { status: 500 }
    );
  }
}
