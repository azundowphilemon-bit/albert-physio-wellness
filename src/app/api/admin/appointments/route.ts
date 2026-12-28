import { NextResponse } from 'next/server';
import {
  getStaffSessionFromRequest,
  hasOtherValidStaffSession,
} from '@/lib/security/adminSession';
import { getClinicIntegrations } from '@/lib/google/clients';
import { redactErrorForLog, unsanitizeSheetDisplay } from '@/lib/security/sanitize';
import { getTodayBerlinDateString } from '@/lib/validation/appointments';

export async function GET(request: Request) {
  try {
    const adminSession = getStaffSessionFromRequest(request, 'admin');
    if (!adminSession) {
      const status = hasOtherValidStaffSession(request, 'admin') ? 403 : 401;
      return NextResponse.json(
        { error: status === 403 ? 'Forbidden' : 'Unauthorized' },
        { status, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const integrations = getClinicIntegrations();
    if (!integrations.isSheetsConfigured()) {
      return NextResponse.json(
        { error: 'Appointment storage is not configured.' },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const { rows } = await integrations.getAllSheetRows();

    const appointments = rows
      .map((row, index) => ({
        rowIndex: index,
        timestamp: row[0] || '',
        firstName: unsanitizeSheetDisplay(row[1]),
        lastName: unsanitizeSheetDisplay(row[2]),
        dateOfBirth: unsanitizeSheetDisplay(row[3]),
        patientStatus: unsanitizeSheetDisplay(row[4]),
        insuranceType: unsanitizeSheetDisplay(row[5]),
        email: unsanitizeSheetDisplay(row[6]),
        phone: unsanitizeSheetDisplay(row[7]),
        address: unsanitizeSheetDisplay(row[8]),
        city: unsanitizeSheetDisplay(row[9]),
        appointmentDate: unsanitizeSheetDisplay(row[10]),
        appointmentTime: unsanitizeSheetDisplay(row[11]),
        appointmentDetails: unsanitizeSheetDisplay(row[12]),
        status: unsanitizeSheetDisplay(row[13]),
        paymentStatus: unsanitizeSheetDisplay(row[14]) || 'Pending',
        paymentReference: unsanitizeSheetDisplay(row[15]) || '',
      }))
      .filter((a, i) => i > 0 && a.email);

    const today = getTodayBerlinDateString();
    appointments.sort((a, b) => {
      if (a.appointmentDate >= today && b.appointmentDate < today) return -1;
      if (a.appointmentDate < today && b.appointmentDate >= today) return 1;
      const dateCmp = a.appointmentDate.localeCompare(b.appointmentDate);
      if (dateCmp !== 0) return dateCmp;
      return a.appointmentTime.localeCompare(b.appointmentTime);
    });

    return NextResponse.json(
      { appointments },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error: unknown) {
    console.error('Admin appointments error:', redactErrorForLog(error));
    return NextResponse.json(
      { error: 'Failed to load appointments.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
