import { google } from 'googleapis';
import nodemailer from 'nodemailer';
import {
  CLINIC_TIMEZONE,
  computeSlotEndTime,
  getBerlinDayBoundsIso,
  zonedDateTimeToUtcMs,
  type CalendarEventLike,
} from '@/lib/validation/appointments';

export interface SheetAppointmentRow {
  rowNumber: number; // 1-indexed sheet row
  timestamp: string;
  firstName: string;
  lastName: string;
  dateOfBirth: string;
  patientStatus: string;
  insuranceType: string;
  email: string;
  phone: string;
  address: string;
  city: string;
  appointmentDate: string;
  appointmentTime: string;
  appointmentDetails: string;
  status: string;
  paymentStatus: string;
  paymentReference: string;
}

export interface EmailMessage {
  from: string;
  to: string;
  subject: string;
  html: string;
}

export interface ClinicIntegrations {
  isCalendarConfigured(): boolean;
  isSheetsConfigured(): boolean;
  isEmailConfigured(): boolean;
  listCalendarEventsForDate(dateStr: string): Promise<CalendarEventLike[]>;
  createCalendarEvent(params: {
    summary: string;
    description: string;
    dateStr: string;
    timeStr: string;
    patientEmail: string;
  }): Promise<string>;
  deleteCalendarEvent(eventId: string): Promise<void>;
  getSheetTitle(): Promise<string>;
  getAllSheetRows(): Promise<{ sheetTitle: string; rows: string[][] }>;
  appendSheetRow(values: string[]): Promise<void>;
  updateSheetRange(range: string, values: string[][]): Promise<void>;
  sendEmail(message: EmailMessage): Promise<void>;
}

let integrationsOverride: ClinicIntegrations | null = null;

export function setIntegrationsForTesting(override: ClinicIntegrations | null): void {
  integrationsOverride = override;
}

function getGooglePrivateKey(): string | null {
  const raw = process.env.GOOGLE_PRIVATE_KEY;
  if (!raw) return null;
  return raw.replace(/\\n/g, '\n');
}

function createGoogleAuth(scopes: string[]) {
  const privateKey = getGooglePrivateKey();
  const clientEmail = process.env.GOOGLE_CLIENT_EMAIL;
  if (!privateKey || !clientEmail) {
    throw new Error('Google service account credentials are not configured.');
  }
  return new google.auth.GoogleAuth({
    credentials: {
      client_email: clientEmail,
      private_key: privateKey,
    },
    scopes,
  });
}

const defaultIntegrations: ClinicIntegrations = {
  isCalendarConfigured() {
    return Boolean(
      process.env.GOOGLE_CLIENT_EMAIL &&
        process.env.GOOGLE_PRIVATE_KEY &&
        process.env.GOOGLE_CALENDAR_ID
    );
  },

  isSheetsConfigured() {
    return Boolean(
      process.env.GOOGLE_CLIENT_EMAIL &&
        process.env.GOOGLE_PRIVATE_KEY &&
        process.env.GOOGLE_SHEET_ID
    );
  },

  isEmailConfigured() {
    return Boolean(process.env.EMAIL_USER && process.env.EMAIL_PASS);
  },

  async listCalendarEventsForDate(dateStr: string): Promise<CalendarEventLike[]> {
    const auth = createGoogleAuth(['https://www.googleapis.com/auth/calendar.readonly']);
    const calendar = google.calendar({ version: 'v3', auth });
    const { timeMin, timeMax } = getBerlinDayBoundsIso(dateStr);

    const res = await calendar.events.list({
      calendarId: process.env.GOOGLE_CALENDAR_ID!,
      timeMin,
      timeMax,
      timeZone: CLINIC_TIMEZONE,
      singleEvents: true,
      orderBy: 'startTime',
    });

    return (res.data.items || []) as CalendarEventLike[];
  },

  async createCalendarEvent(params): Promise<string> {
    const auth = createGoogleAuth(['https://www.googleapis.com/auth/calendar']);
    const calendar = google.calendar({ version: 'v3', auth });
    const endTime = computeSlotEndTime(params.timeStr);

    const res = await calendar.events.insert({
      calendarId: process.env.GOOGLE_CALENDAR_ID!,
      requestBody: {
        summary: params.summary,
        description: params.description,
        start: {
          dateTime: `${params.dateStr}T${params.timeStr}:00`,
          timeZone: CLINIC_TIMEZONE,
        },
        end: {
          dateTime: `${params.dateStr}T${endTime}:00`,
          timeZone: CLINIC_TIMEZONE,
        },
        extendedProperties: {
          private: {
            patientEmail: params.patientEmail.toLowerCase(),
            appointmentDate: params.dateStr,
            appointmentTime: params.timeStr,
            source: 'acoor-booking-app',
          },
        },
      },
    });

    if (!res.data.id) {
      throw new Error('Google Calendar did not return an event ID.');
    }
    return res.data.id;
  },

  async deleteCalendarEvent(eventId: string): Promise<void> {
    const auth = createGoogleAuth(['https://www.googleapis.com/auth/calendar']);
    const calendar = google.calendar({ version: 'v3', auth });
    await calendar.events.delete({
      calendarId: process.env.GOOGLE_CALENDAR_ID!,
      eventId,
    });
  },

  async getSheetTitle(): Promise<string> {
    const auth = createGoogleAuth(['https://www.googleapis.com/auth/spreadsheets.readonly']);
    const sheets = google.sheets({ version: 'v4', auth });
    const spreadsheet = await sheets.spreadsheets.get({
      spreadsheetId: process.env.GOOGLE_SHEET_ID!,
    });
    return spreadsheet.data.sheets?.[0]?.properties?.title || 'Sheet1';
  },

  async getAllSheetRows(): Promise<{ sheetTitle: string; rows: string[][] }> {
    const auth = createGoogleAuth(['https://www.googleapis.com/auth/spreadsheets.readonly']);
    const sheets = google.sheets({ version: 'v4', auth });
    const spreadsheet = await sheets.spreadsheets.get({
      spreadsheetId: process.env.GOOGLE_SHEET_ID!,
    });
    const sheetTitle = spreadsheet.data.sheets?.[0]?.properties?.title || 'Sheet1';
    const response = await sheets.spreadsheets.values.get({
      spreadsheetId: process.env.GOOGLE_SHEET_ID!,
      range: `${sheetTitle}!A:P`,
    });
    return {
      sheetTitle,
      rows: (response.data.values || []) as string[][],
    };
  },

  async appendSheetRow(values: string[]): Promise<void> {
    const auth = createGoogleAuth(['https://www.googleapis.com/auth/spreadsheets']);
    const sheets = google.sheets({ version: 'v4', auth });
    const spreadsheet = await sheets.spreadsheets.get({
      spreadsheetId: process.env.GOOGLE_SHEET_ID!,
    });
    const sheetTitle = spreadsheet.data.sheets?.[0]?.properties?.title || 'Sheet1';
    await sheets.spreadsheets.values.append({
      spreadsheetId: process.env.GOOGLE_SHEET_ID!,
      range: `${sheetTitle}!A:M`,
      valueInputOption: 'RAW',
      requestBody: { values: [values] },
    });
  },

  async updateSheetRange(range: string, values: string[][]): Promise<void> {
    const auth = createGoogleAuth(['https://www.googleapis.com/auth/spreadsheets']);
    const sheets = google.sheets({ version: 'v4', auth });
    await sheets.spreadsheets.values.update({
      spreadsheetId: process.env.GOOGLE_SHEET_ID!,
      range,
      valueInputOption: 'RAW',
      requestBody: { values },
    });
  },

  async sendEmail(message: EmailMessage): Promise<void> {
    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS,
      },
    });
    await transporter.sendMail(message);
  },
};

export function getClinicIntegrations(): ClinicIntegrations {
  return integrationsOverride ?? defaultIntegrations;
}

/**
 * Matches the specific Google Calendar event belonging to a patient's appointment.
 * Priority 1: exact match on `extendedProperties.private` (patientEmail + date + time).
 * Priority 2: legacy event fallback matching exact Berlin start time AND patient email or name in description/summary.
 * Avoids deleting unrelated clinic blocks or another patient's event at the same time.
 */
export function findMatchingCalendarEvent(
  events: CalendarEventLike[],
  params: { email: string; dateStr: string; timeStr: string; patientName?: string }
): CalendarEventLike | undefined {
  const targetEmail = params.email.toLowerCase();
  const targetStartMs = zonedDateTimeToUtcMs(params.dateStr, `${params.timeStr}:00`, CLINIC_TIMEZONE);
  const targetName = params.patientName?.trim().toLowerCase();

  // 1. Exact private metadata match (created by hardened booking/reschedule routes)
  const exactMetaMatch = events.find((ev) => {
    if (!ev.id || ev.status === 'cancelled') return false;
    const priv = ev.extendedProperties?.private;
    if (!priv) return false;
    return (
      priv.patientEmail?.toLowerCase() === targetEmail &&
      priv.appointmentDate === params.dateStr &&
      priv.appointmentTime === params.timeStr
    );
  });
  if (exactMetaMatch) return exactMetaMatch;

  // 2. Fallback for legacy events created before extendedProperties were added
  const timeMatches = events.filter((ev) => {
    if (!ev.id || ev.status === 'cancelled' || !ev.start?.dateTime) return false;
    const evStartMs = Date.parse(ev.start.dateTime);
    return !Number.isNaN(evStartMs) && Math.abs(evStartMs - targetStartMs) < 60_000;
  });

  if (timeMatches.length === 0) return undefined;

  const emailInDesc = timeMatches.find((ev) =>
    ev.description?.toLowerCase().includes(targetEmail)
  );
  if (emailInDesc) return emailInDesc;

  if (targetName && targetName.length >= 3) {
    const nameInSummary = timeMatches.find((ev) =>
      ev.summary?.toLowerCase().includes(targetName)
    );
    if (nameInSummary) return nameInSummary;
  }

  return undefined;
}
