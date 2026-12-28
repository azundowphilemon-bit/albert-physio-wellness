export const CLINIC_TIMEZONE = 'Europe/Berlin';
export const SLOT_DURATION_MINUTES = 60;
export const MAX_ADVANCE_BOOKING_DAYS = 365;

/**
 * Clinic working hours (aligned with website schedule):
 * - Monday–Thursday: 08:00–18:00 (last 60-min slot starts at 17:00)
 * - Friday:          08:00–15:00 (last 60-min slot starts at 14:00)
 * - Saturday–Sunday: Closed
 * Optional configured breaks (HH:MM start slots) can be added here if the clinic sets fixed breaks.
 */
export const CLINIC_HOURS_BY_WEEKDAY: Record<number, { startHour: number; endHour: number } | null> = {
  0: null, // Sunday - Closed
  1: { startHour: 8, endHour: 18 }, // Monday
  2: { startHour: 8, endHour: 18 }, // Tuesday
  3: { startHour: 8, endHour: 18 }, // Wednesday
  4: { startHour: 8, endHour: 18 }, // Thursday
  5: { startHour: 8, endHour: 15 }, // Friday
  6: null, // Saturday - Closed
};

// Configurable fixed break start times (empty by default to preserve current clinic schedule)
export const CLINIC_BREAK_SLOTS: readonly string[] = [];

export interface CalendarEventLike {
  id?: string | null;
  status?: string | null;
  transparency?: string | null;
  summary?: string | null;
  description?: string | null;
  start?: { date?: string | null; dateTime?: string | null } | null;
  end?: { date?: string | null; dateTime?: string | null } | null;
  extendedProperties?: {
    private?: Record<string, string> | null;
  } | null;
}

const DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_REGEX = /^(\d{2}):(\d{2})$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_REGEX = /^[+\d][\d\s().-]{5,29}$/;

export function isValidDateString(dateStr: unknown): dateStr is string {
  if (typeof dateStr !== 'string') return false;
  const match = DATE_REGEX.exec(dateStr);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

export function isValidTimeString(timeStr: unknown): timeStr is string {
  if (typeof timeStr !== 'string') return false;
  const match = TIME_REGEX.exec(timeStr);
  if (!match) return false;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours >= 0 && hours <= 23 && minutes >= 0 && minutes <= 59;
}

/**
 * Returns day-of-week (0=Sun..6=Sat) for a YYYY-MM-DD calendar date.
 */
export function getWeekdayForDate(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/**
 * Returns the valid 60-minute appointment start times for a given YYYY-MM-DD date,
 * respecting clinic working hours and configured breaks.
 */
export function getClinicSlotsForDate(dateStr: string): string[] {
  if (!isValidDateString(dateStr)) return [];
  const weekday = getWeekdayForDate(dateStr);
  const hours = CLINIC_HOURS_BY_WEEKDAY[weekday];
  if (!hours) return [];

  const slots: string[] = [];
  for (let h = hours.startHour; h < hours.endHour; h++) {
    const slot = `${String(h).padStart(2, '0')}:00`;
    if (!CLINIC_BREAK_SLOTS.includes(slot)) {
      slots.push(slot);
    }
  }
  return slots;
}

/**
 * Computes the UTC epoch milliseconds corresponding to a wall-clock date & time
 * in a target IANA timezone (e.g. 'Europe/Berlin'), accurately handling CET/CEST DST
 * regardless of the server's local OS timezone.
 */
export function zonedDateTimeToUtcMs(
  dateStr: string,
  timeStr: string,
  timeZone: string = CLINIC_TIMEZONE
): number {
  const [year, month, day] = dateStr.split('-').map(Number);
  const [hour, minute, second = 0] = timeStr.split(':').map(Number);

  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, second);

  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });

  const getOffsetMs = (instantMs: number): number => {
    const parts = formatter.formatToParts(new Date(instantMs));
    const map: Record<string, number> = {};
    for (const part of parts) {
      if (part.type !== 'literal') {
        map[part.type] = Number(part.value);
      }
    }
    const asUtc = Date.UTC(
      map.year,
      map.month - 1,
      map.day,
      map.hour === 24 ? 0 : map.hour,
      map.minute,
      map.second
    );
    return asUtc - instantMs;
  };

  const offset1 = getOffsetMs(utcGuess);
  const refined = utcGuess - offset1;
  const offset2 = getOffsetMs(refined);
  return utcGuess - offset2;
}

/**
 * Returns exact UTC ISO bounds [startIso, endIso] covering 00:00:00 to 23:59:59.999
 * in Europe/Berlin for the given YYYY-MM-DD date.
 */
export function getBerlinDayBoundsIso(dateStr: string): { timeMin: string; timeMax: string } {
  const startMs = zonedDateTimeToUtcMs(dateStr, '00:00:00', CLINIC_TIMEZONE);
  const endMs = zonedDateTimeToUtcMs(dateStr, '23:59:59', CLINIC_TIMEZONE) + 999;
  return {
    timeMin: new Date(startMs).toISOString(),
    timeMax: new Date(endMs).toISOString(),
  };
}

/**
 * Returns current YYYY-MM-DD date string in Europe/Berlin timezone.
 */
export function getTodayBerlinDateString(nowMs: number = Date.now()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: CLINIC_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(nowMs));

  const year = parts.find((p) => p.type === 'year')?.value ?? '1970';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

/**
 * Checks whether an appointment slot is strictly in the future (Berlin time)
 * and within the maximum advance booking window.
 */
export function validateSlotTiming(
  dateStr: string,
  timeStr: string,
  nowMs: number = Date.now()
): { valid: true } | { valid: false; reason: string } {
  if (!isValidDateString(dateStr)) {
    return { valid: false, reason: 'Invalid appointment date format (expected YYYY-MM-DD).' };
  }
  if (!isValidTimeString(timeStr)) {
    return { valid: false, reason: 'Invalid appointment time format (expected HH:MM).' };
  }

  const validSlots = getClinicSlotsForDate(dateStr);
  if (validSlots.length === 0) {
    return {
      valid: false,
      reason: 'The clinic is closed on weekends. Please select a weekday (Monday–Friday).',
    };
  }
  if (!validSlots.includes(timeStr)) {
    const weekday = getWeekdayForDate(dateStr);
    const hoursLabel = weekday === 5 ? '08:00–15:00 (last slot 2:00 PM)' : '08:00–18:00 (last slot 5:00 PM)';
    return {
      valid: false,
      reason: `Selected time is outside clinic working hours (${hoursLabel}).`,
    };
  }

  const slotStartMs = zonedDateTimeToUtcMs(dateStr, `${timeStr}:00`, CLINIC_TIMEZONE);
  if (slotStartMs <= nowMs) {
    return { valid: false, reason: 'Cannot book or reschedule an appointment in the past.' };
  }

  const maxFutureMs = nowMs + MAX_ADVANCE_BOOKING_DAYS * 24 * 60 * 60 * 1000;
  if (slotStartMs > maxFutureMs) {
    return {
      valid: false,
      reason: `Appointments can only be scheduled up to ${MAX_ADVANCE_BOOKING_DAYS} days in advance.`,
    };
  }

  return { valid: true };
}

/**
 * Computes which clinic slots on `dateStr` are blocked by `events` using true interval
 * overlap math in Europe/Berlin timezone, plus handling all-day events accurately and
 * marking past slots on the current day as unavailable.
 */
export function computeBookedSlotsForDate(
  dateStr: string,
  events: CalendarEventLike[],
  options?: { includePastToday?: boolean; nowMs?: number }
): {
  clinicSlots: string[];
  bookedSlots: string[];
  closed: boolean;
} {
  const clinicSlots = getClinicSlotsForDate(dateStr);
  if (clinicSlots.length === 0) {
    return { clinicSlots: [], bookedSlots: [], closed: true };
  }

  const bookedSet = new Set<string>();
  const nowMs = options?.nowMs ?? Date.now();
  const includePastToday = options?.includePastToday ?? true;

  // Mark past slots on today's date as unavailable
  if (includePastToday) {
    for (const slot of clinicSlots) {
      const slotStartMs = zonedDateTimeToUtcMs(dateStr, `${slot}:00`, CLINIC_TIMEZONE);
      if (slotStartMs <= nowMs) {
        bookedSet.add(slot);
      }
    }
  }

  for (const event of events) {
    if (event.status === 'cancelled') continue;
    if (event.transparency === 'transparent') continue; // "Free" events do not block slots

    // All-day event: Google Calendar uses exclusive end.date (e.g., 2026-05-01 to 2026-05-02 covers 2026-05-01 only)
    if (event.start?.date) {
      const startDate = event.start.date;
      const endDate = event.end?.date;
      const coversDate = endDate
        ? dateStr >= startDate && dateStr < endDate
        : dateStr === startDate;
      if (coversDate) {
        for (const slot of clinicSlots) {
          bookedSet.add(slot);
        }
      }
      continue;
    }

    // Standard timed event: check interval overlap [eventStart, eventEnd) vs [slotStart, slotEnd)
    if (event.start?.dateTime && event.end?.dateTime) {
      const eventStartMs = Date.parse(event.start.dateTime);
      const eventEndMs = Date.parse(event.end.dateTime);
      if (Number.isNaN(eventStartMs) || Number.isNaN(eventEndMs) || eventEndMs <= eventStartMs) {
        continue;
      }

      for (const slot of clinicSlots) {
        const slotStartMs = zonedDateTimeToUtcMs(dateStr, `${slot}:00`, CLINIC_TIMEZONE);
        const slotEndMs = slotStartMs + SLOT_DURATION_MINUTES * 60 * 1000;

        if (eventStartMs < slotEndMs && eventEndMs > slotStartMs) {
          bookedSet.add(slot);
        }
      }
    }
  }

  return {
    clinicSlots,
    bookedSlots: clinicSlots.filter((s) => bookedSet.has(s)),
    closed: false,
  };
}

export function isSlotBlockedByEvents(
  dateStr: string,
  timeStr: string,
  events: CalendarEventLike[],
  nowMs: number = Date.now()
): boolean {
  const { bookedSlots, clinicSlots } = computeBookedSlotsForDate(dateStr, events, {
    includePastToday: true,
    nowMs,
  });
  if (!clinicSlots.includes(timeStr)) return true;
  return bookedSlots.includes(timeStr);
}

export function format12Hour(time24: string): string {
  if (!time24 || !time24.includes(':')) return '';
  const [h, m] = time24.split(':');
  const hours = parseInt(h, 10);
  if (Number.isNaN(hours)) return '';
  const suffix = hours >= 12 ? 'PM' : 'AM';
  const hours12 = hours % 12 || 12;
  return `${hours12}:${m} ${suffix}`;
}

export function computeSlotEndTime(startTime: string): string {
  const [hours, minutes] = startTime.split(':').map(Number);
  const totalMinutes = hours * 60 + minutes + SLOT_DURATION_MINUTES;
  const endHours = Math.floor(totalMinutes / 60) % 24;
  const endMinutes = totalMinutes % 60;
  return `${String(endHours).padStart(2, '0')}:${String(endMinutes).padStart(2, '0')}`;
}

export interface ValidatedBookingInput {
  firstName: string;
  lastName: string;
  dateOfBirth: string;
  email: string;
  phone: string;
  address: string;
  city: string;
  patientStatus: 'new' | 'returning';
  insuranceType: 'public' | 'private';
  appointmentDate: string;
  appointmentTime: string;
  appointmentDetails: string;
}

export function validateBookingInput(
  raw: unknown,
  nowMs: number = Date.now()
): { valid: true; data: ValidatedBookingInput } | { valid: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { valid: false, error: 'Invalid booking payload.' };
  }

  const input = raw as Record<string, unknown>;
  const str = (key: string) => (typeof input[key] === 'string' ? (input[key] as string).trim() : '');

  const firstName = str('firstName');
  const lastName = str('lastName');
  const dateOfBirth = str('dateOfBirth');
  const email = str('email').toLowerCase();
  const phone = str('phone');
  const address = str('address');
  const city = str('city');
  const patientStatus = str('patientStatus');
  const insuranceType = str('insuranceType');
  const appointmentDate = str('appointmentDate');
  const appointmentTime = str('appointmentTime');
  const appointmentDetails = str('appointmentDetails');

  if (firstName.length < 1 || firstName.length > 80) {
    return { valid: false, error: 'First name must be between 1 and 80 characters.' };
  }
  if (lastName.length < 1 || lastName.length > 80) {
    return { valid: false, error: 'Last name must be between 1 and 80 characters.' };
  }
  if (!isValidDateString(dateOfBirth)) {
    return { valid: false, error: 'A valid date of birth (YYYY-MM-DD) is required.' };
  }
  const todayBerlin = getTodayBerlinDateString(nowMs);
  if (dateOfBirth >= todayBerlin || dateOfBirth < '1900-01-01') {
    return { valid: false, error: 'Date of birth must be a valid past date.' };
  }
  if (!EMAIL_REGEX.test(email) || email.length > 254) {
    return { valid: false, error: 'A valid email address is required.' };
  }
  if (!PHONE_REGEX.test(phone)) {
    return { valid: false, error: 'A valid phone number is required.' };
  }
  if (address.length > 200) {
    return { valid: false, error: 'Address must not exceed 200 characters.' };
  }
  if (city.length > 100) {
    return { valid: false, error: 'City must not exceed 100 characters.' };
  }
  if (patientStatus !== 'new' && patientStatus !== 'returning') {
    return { valid: false, error: 'Invalid patient status selection.' };
  }
  if (insuranceType !== 'public' && insuranceType !== 'private') {
    return { valid: false, error: 'Invalid insurance type selection.' };
  }
  if (appointmentDetails.length < 3 || appointmentDetails.length > 1000) {
    return { valid: false, error: 'Reason for visit must be between 3 and 1000 characters.' };
  }

  const slotCheck = validateSlotTiming(appointmentDate, appointmentTime, nowMs);
  if (!slotCheck.valid) {
    return { valid: false, error: slotCheck.reason };
  }

  return {
    valid: true,
    data: {
      firstName,
      lastName,
      dateOfBirth,
      email,
      phone,
      address,
      city,
      patientStatus,
      insuranceType,
      appointmentDate,
      appointmentTime,
      appointmentDetails,
    },
  };
}

export function isValidEmail(email: unknown): email is string {
  return typeof email === 'string' && email.trim().length <= 254 && EMAIL_REGEX.test(email.trim());
}
