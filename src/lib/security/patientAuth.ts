import { createClient } from '@supabase/supabase-js';

export interface AuthenticatedPatient {
  id: string;
  email: string;
}

type PatientVerifier = (token: string) => Promise<AuthenticatedPatient | null>;

let patientVerifierOverride: PatientVerifier | null = null;

export function setPatientVerifierForTesting(verifier: PatientVerifier | null): void {
  patientVerifierOverride = verifier;
}

export function extractBearerToken(authHeader: string | null): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+([^\s]+)$/i.exec(authHeader.trim());
  if (!match || !match[1]) return null;
  return match[1];
}

export async function verifyPatientRequest(
  request: Request
): Promise<AuthenticatedPatient | null> {
  const token = extractBearerToken(request.headers.get('Authorization'));
  if (!token) {
    return null;
  }

  if (patientVerifierOverride) {
    return patientVerifierOverride(token);
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseAnonKey) {
    return null;
  }

  try {
    const supabase = createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data.user || !data.user.email) {
      return null;
    }
    return {
      id: data.user.id,
      email: data.user.email.toLowerCase(),
    };
  } catch {
    return null;
  }
}
