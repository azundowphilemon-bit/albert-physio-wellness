import { NextResponse } from 'next/server';
import { google } from 'googleapis';
import {
  getStaffSessionFromRequest,
  hasOtherValidStaffSession,
} from '@/lib/security/adminSession';
import { maskEmail, redactErrorForLog } from '@/lib/security/sanitize';

export async function GET(request: Request) {
  const itSession = getStaffSessionFromRequest(request, 'it-admin');
  if (!itSession) {
    const status = hasOtherValidStaffSession(request, 'it-admin') ? 403 : 401;
    return NextResponse.json(
      { error: status === 403 ? 'Forbidden' : 'Unauthorized' },
      { status, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const results: Record<
    string,
    { status: 'ok' | 'error' | 'warning'; message: string; detail?: string }
  > = {};

  // 1. Google Sheets
  try {
    const privateKey = process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, '\n');
    if (!process.env.GOOGLE_CLIENT_EMAIL || !privateKey || !process.env.GOOGLE_SHEET_ID) {
      throw new Error('Missing Sheets configuration');
    }
    const auth = new google.auth.GoogleAuth({
      credentials: {
        client_email: process.env.GOOGLE_CLIENT_EMAIL,
        private_key: privateKey,
      },
      scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'],
    });
    const sheets = google.sheets({ version: 'v4', auth });
    const res = await sheets.spreadsheets.get({
      spreadsheetId: process.env.GOOGLE_SHEET_ID,
    });
    const title = res.data.sheets?.[0]?.properties?.title;
    results.googleSheets = {
      status: 'ok',
      message: 'Connected',
      detail: title ? `Primary sheet detected (${title})` : 'Spreadsheet accessible',
    };
  } catch (error: unknown) {
    console.error('IT Health Sheets check failed:', redactErrorForLog(error));
    results.googleSheets = {
      status: 'error',
      message: 'Connection failed',
      detail: 'Verify service account credentials and sheet sharing permissions.',
    };
  }

  // 2. Google Calendar
  try {
    const privateKey = process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, '\n');
    if (!process.env.GOOGLE_CLIENT_EMAIL || !privateKey || !process.env.GOOGLE_CALENDAR_ID) {
      throw new Error('Missing Calendar configuration');
    }
    const auth = new google.auth.GoogleAuth({
      credentials: {
        client_email: process.env.GOOGLE_CLIENT_EMAIL,
        private_key: privateKey,
      },
      scopes: ['https://www.googleapis.com/auth/calendar.readonly'],
    });
    const calendar = google.calendar({ version: 'v3', auth });
    const res = await calendar.calendars.get({
      calendarId: process.env.GOOGLE_CALENDAR_ID,
    });
    results.googleCalendar = {
      status: 'ok',
      message: 'Connected',
      detail: res.data.summary ? `Calendar accessible (${res.data.summary})` : 'Calendar accessible',
    };
  } catch (error: unknown) {
    console.error('IT Health Calendar check failed:', redactErrorForLog(error));
    results.googleCalendar = {
      status: 'error',
      message: 'Connection failed',
      detail: 'Verify service account credentials and calendar permissions.',
    };
  }

  // 3. Supabase
  try {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !key) {
      throw new Error('Missing Supabase configuration');
    }
    const res = await fetch(`${url}/rest/v1/`, { headers: { apikey: key } });
    const host = new URL(url).hostname;
    results.supabase = res.ok
      ? { status: 'ok', message: 'Connected', detail: `Endpoint host: ${host}` }
      : { status: 'warning', message: `Responded with HTTP ${res.status}`, detail: `Endpoint host: ${host}` };
  } catch (error: unknown) {
    console.error('IT Health Supabase check failed:', redactErrorForLog(error));
    results.supabase = {
      status: 'error',
      message: 'Connection failed',
      detail: 'Unable to reach configured Supabase endpoint.',
    };
  }

  // 4. Email (SMTP config check — no actual send)
  if (process.env.EMAIL_USER && process.env.EMAIL_PASS) {
    results.email = {
      status: 'ok',
      message: 'Configured',
      detail: `Sender: ${maskEmail(process.env.EMAIL_USER)}`,
    };
  } else {
    results.email = {
      status: 'error',
      message: 'Not configured',
      detail: 'EMAIL_USER or EMAIL_PASS is not set.',
    };
  }

  // 5. Environment variables check (names only, never values)
  const requiredEnvs = [
    'GOOGLE_SHEET_ID',
    'GOOGLE_CLIENT_EMAIL',
    'GOOGLE_PRIVATE_KEY',
    'GOOGLE_CALENDAR_ID',
    'EMAIL_USER',
    'EMAIL_PASS',
    'NEXT_PUBLIC_SUPABASE_URL',
    'NEXT_PUBLIC_SUPABASE_ANON_KEY',
    'ADMIN_PASSWORD',
    'IT_ADMIN_PASSWORD',
  ];
  const missing = requiredEnvs.filter((k) => !process.env[k]);
  results.envVars =
    missing.length === 0
      ? {
          status: 'ok',
          message: 'All required variables set',
          detail: `${requiredEnvs.length} variables verified`,
        }
      : {
          status: 'error',
          message: `${missing.length} variable(s) missing`,
          detail: missing.join(', '),
        };

  // 6. Session signing secret isolation check
  results.sessionSecret = process.env.SESSION_SECRET
    ? {
        status: 'ok',
        message: 'Dedicated SESSION_SECRET configured',
        detail: 'Independent HMAC signing key active',
      }
    : {
        status: 'warning',
        message: 'Using password-derived fallback signing key',
        detail: 'Set a dedicated 32+ byte SESSION_SECRET before production launch.',
      };

  return NextResponse.json(
    { results, checkedAt: new Date().toISOString() },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
