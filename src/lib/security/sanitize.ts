/**
 * Escapes HTML special characters to prevent HTML injection / XSS in email templates.
 */
export function escapeHtml(value: unknown): string {
  const str = value == null ? '' : String(value);
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Neutralizes spreadsheet formula injection (CSV/Google Sheets injection).
 * Strips NUL bytes, normalizes newlines, and prefixes cells starting with
 * formula trigger characters (=, +, -, @, tab, CR) with a single quote.
 * Used alongside valueInputOption: 'RAW' for defense-in-depth (including CSV exports).
 */
export function sanitizeSheetCell(value: unknown): string {
  const raw = value == null ? '' : String(value);
  const cleaned = raw.replace(/\0/g, '').replace(/[\r\n]+/g, ' ').trim();
  if (cleaned.length === 0) return '';

  const firstChar = cleaned.charAt(0);
  if (
    firstChar === '=' ||
    firstChar === '+' ||
    firstChar === '-' ||
    firstChar === '@' ||
    firstChar === '\t' ||
    firstChar === '\r'
  ) {
    return `'${cleaned}`;
  }
  return cleaned;
}

/**
 * Strips leading formula-neutralization quote when reading back display values
 * that were sanitized on write, without altering normal strings.
 */
export function unsanitizeSheetDisplay(value: string | undefined): string {
  if (!value) return '';
  if (value.startsWith("'") && value.length > 1) {
    const second = value.charAt(1);
    if (second === '+' || second === '-' || second === '=' || second === '@') {
      return value.slice(1);
    }
  }
  return value;
}

/**
 * Prevents Open Redirect attacks by restricting redirect destinations to safe
 * same-origin relative paths.
 */
export function sanitizeRedirectPath(
  redirect: string | null | undefined,
  fallback: string = '/dashboard'
): string {
  if (!redirect || typeof redirect !== 'string') {
    return fallback;
  }
  const trimmed = redirect.trim();
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('/\\') ||
    trimmed.includes('\\') ||
    /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed) ||
    /[\r\n]/.test(trimmed)
  ) {
    return fallback;
  }
  return trimmed;
}

/**
 * Masks an email address for safe diagnostics/logging without exposing PII.
 */
export function maskEmail(email: string | undefined | null): string {
  if (!email || !email.includes('@')) return '[redacted]';
  const [local, domain] = email.split('@');
  if (!local || !domain) return '[redacted]';
  const visible = local.slice(0, 2);
  return `${visible}***@${domain}`;
}

/**
 * Extracts a safe, non-sensitive summary of an error for server logs so secrets,
 * private keys, tokens, and full patient objects are never printed.
 */
export function redactErrorForLog(error: unknown): string {
  if (error instanceof Error) {
    const safeMsg = error.message
      .replace(/-----BEGIN [A-Z ]+-----[\s\S]*?-----END [A-Z ]+-----/g, '[REDACTED_KEY]')
      .replace(/Bearer\s+[^\s]+/gi, 'Bearer [REDACTED]')
      .replace(/password=[^&\s]+/gi, 'password=[REDACTED]')
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]')
      .replace(/\+?\d[\d\s().-]{7,}\d/g, '[REDACTED_PHONE]');
    return `${error.name}: ${safeMsg.slice(0, 300)}`;
  }
  return 'Unknown error';
}
