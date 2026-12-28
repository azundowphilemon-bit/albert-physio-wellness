import crypto from 'node:crypto';
import type { NextResponse } from 'next/server';

export type StaffRole = 'admin' | 'it-admin';

interface SessionPayload {
  role: StaffRole;
  iat: number;
  exp: number;
  jti: string;
}

const SESSION_TTL_SECONDS = 60 * 60 * 4; // 4 hours

export const ROLE_COOKIE_NAMES: Record<StaffRole, string> = {
  admin: 'acoor_admin_session',
  'it-admin': 'acoor_it_admin_session',
};

function getRolePassword(role: StaffRole): string | null {
  const value =
    role === 'admin'
      ? process.env.ADMIN_PASSWORD
      : process.env.IT_ADMIN_PASSWORD;
  if (!value || value.trim().length === 0) {
    return null;
  }
  return value;
}

function getSigningKey(role: StaffRole): Buffer | null {
  const secretBase = process.env.SESSION_SECRET || getRolePassword(role);
  if (!secretBase) {
    return null;
  }
  return crypto
    .createHmac('sha256', secretBase)
    .update(`acoor-staff-session-v1:${role}`)
    .digest();
}

/**
 * Constant-time string comparison using SHA-256 digests so password lengths
 * cannot be inferred via timing side-channels.
 */
export function verifySecretPassword(input: unknown, expected: string | null): boolean {
  if (typeof input !== 'string' || !expected || input.length === 0) {
    return false;
  }
  const inputHash = crypto.createHash('sha256').update(input).digest();
  const expectedHash = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(inputHash, expectedHash);
}

export function verifyStaffPassword(role: StaffRole, candidatePassword: unknown): boolean {
  return verifySecretPassword(candidatePassword, getRolePassword(role));
}

export function isStaffRoleConfigured(role: StaffRole): boolean {
  return getRolePassword(role) !== null;
}

export function createStaffSessionToken(role: StaffRole, nowMs: number = Date.now()): string {
  const key = getSigningKey(role);
  if (!key) {
    throw new Error(`Authentication secret not configured for role: ${role}`);
  }

  const nowSec = Math.floor(nowMs / 1000);
  const payload: SessionPayload = {
    role,
    iat: nowSec,
    exp: nowSec + SESSION_TTL_SECONDS,
    jti: crypto.randomBytes(16).toString('hex'),
  };

  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', key)
    .update(encodedPayload)
    .digest('base64url');

  return `${encodedPayload}.${signature}`;
}

export function verifyStaffSessionToken(
  token: string | undefined | null,
  expectedRole: StaffRole,
  nowMs: number = Date.now()
): SessionPayload | null {
  if (!token || typeof token !== 'string') {
    return null;
  }

  const parts = token.split('.');
  if (parts.length !== 2) {
    return null;
  }

  const [encodedPayload, providedSignature] = parts;
  if (!encodedPayload || !providedSignature) {
    return null;
  }

  const key = getSigningKey(expectedRole);
  if (!key) {
    return null;
  }

  const expectedSignature = crypto
    .createHmac('sha256', key)
    .update(encodedPayload)
    .digest('base64url');

  const providedBuf = Buffer.from(providedSignature, 'utf8');
  const expectedBuf = Buffer.from(expectedSignature, 'utf8');
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as SessionPayload;
    const nowSec = Math.floor(nowMs / 1000);
    if (
      parsed.role !== expectedRole ||
      typeof parsed.exp !== 'number' ||
      typeof parsed.iat !== 'number' ||
      parsed.exp <= nowSec ||
      parsed.iat > nowSec + 60
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function parseCookieHeader(cookieHeader: string | null): Record<string, string> {
  if (!cookieHeader) {
    return {};
  }
  const cookies: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const name = part.slice(0, eqIndex).trim();
    const rawVal = part.slice(eqIndex + 1).trim();
    if (!name) continue;
    try {
      cookies[name] = decodeURIComponent(rawVal);
    } catch {
      cookies[name] = rawVal;
    }
  }
  return cookies;
}

export function getStaffSessionFromRequest(
  request: Request,
  expectedRole: StaffRole
): SessionPayload | null {
  const cookies = parseCookieHeader(request.headers.get('cookie'));
  const token = cookies[ROLE_COOKIE_NAMES[expectedRole]];
  return verifyStaffSessionToken(token, expectedRole);
}

/**
 * Checks whether the request carries ANY valid staff session (even for a different role),
 * allowing endpoints to distinguish 401 Unauthorized vs 403 Forbidden cleanly.
 */
export function hasOtherValidStaffSession(request: Request, excludedRole: StaffRole): boolean {
  const otherRole: StaffRole = excludedRole === 'admin' ? 'it-admin' : 'admin';
  return getStaffSessionFromRequest(request, otherRole) !== null;
}

export function setStaffSessionCookie(response: NextResponse, role: StaffRole): void {
  const token = createStaffSessionToken(role);
  response.cookies.set(ROLE_COOKIE_NAMES[role], token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  });
}

export function clearStaffSessionCookie(response: NextResponse, role: StaffRole): void {
  response.cookies.set(ROLE_COOKIE_NAMES[role], '', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    maxAge: 0,
  });
}
