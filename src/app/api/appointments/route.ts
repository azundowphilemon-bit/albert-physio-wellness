import { NextResponse } from 'next/server';
import { verifyPatientRequest } from '@/lib/security/patientAuth';
import { getClinicIntegrations } from '@/lib/google/clients';
import { redactErrorForLog, unsanitizeSheetDisplay } from '@/lib/security/sanitize';
import { isValidEmail } from '@/lib/validation/appointments';

export async function GET(request: Request) {
  try {
    const patient = await verifyPatientRequest(request);
    if (!patient) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const { searchParams } = new URL(request.url);
    const requestedEmail = searchParams.get('email');

    if (requestedEmail) {
      if (!isValidEmail(requestedEmail)) {
        return NextResponse.json({ error: 'Invalid email parameter.' }, { status: 400 });
      }
      if (requestedEmail.trim().toLowerCase() !== patient.email) {
        return NextResponse.json(
          { error: 'Forbidden: cannot access another patient’s records.' },
          { status: 403, headers: { 'Cache-Control': 'no-store' } }
        );
      }
    }

    const integrations = getClinicIntegrations();
    if (!integrations.isSheetsConfigured()) {
      return NextResponse.json(
        { error: 'Appointment service is currently unavailable.' },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const { rows } = await integrations.getAllSheetRows();

    // Columns: [0]timestamp [1]firstName [2]lastName [3]dob [4]status [5]insurance
    //          [6]email [7]phone [8]address [9]city [10]date [11]time [12]details [13]status
    const appointments = rows
      .filter((row, i) => i > 0 && unsanitizeSheetDisplay(row[6]).toLowerCase() === patient.email)
      .map((row) => ({
        timestamp: row[0] || '',
        firstName: unsanitizeSheetDisplay(row[1]),
        lastName: unsanitizeSheetDisplay(row[2]),
        patientStatus: unsanitizeSheetDisplay(row[4]),
        insuranceType: unsanitizeSheetDisplay(row[5]),
        appointmentDate: unsanitizeSheetDisplay(row[10]),
        appointmentTime: unsanitizeSheetDisplay(row[11]),
        appointmentDetails: unsanitizeSheetDisplay(row[12]),
        status: unsanitizeSheetDisplay(row[13]),
      }))
      .sort((a, b) => {
        const dateCmp = b.appointmentDate.localeCompare(a.appointmentDate);
        if (dateCmp !== 0) return dateCmp;
        return b.appointmentTime.localeCompare(a.appointmentTime);
      });

    return NextResponse.json(
      { appointments },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error: unknown) {
    console.error('Appointments API Error:', redactErrorForLog(error));
    return NextResponse.json(
      { error: 'Unable to load appointments right now.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
