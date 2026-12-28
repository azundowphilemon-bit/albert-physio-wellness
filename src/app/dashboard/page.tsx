'use client';

import { useEffect, useState, useCallback } from 'react';
import type { User } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useLanguage } from '@/lib/i18n';
import { LanguageSwitcher } from '../LanguageSwitcher';
import {
  format12Hour,
  getTodayBerlinDateString,
} from '@/lib/validation/appointments';

interface Appointment {
  timestamp: string;
  firstName: string;
  lastName: string;
  patientStatus: string;
  insuranceType: string;
  appointmentDate: string;
  appointmentTime: string;
  appointmentDetails: string;
  status?: string;
}

export default function DashboardPage() {
  const router = useRouter();
  const { lang, t } = useLanguage();
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [apptLoading, setApptLoading] = useState(false);
  const [apptError, setApptError] = useState('');
  const [actionBanner, setActionBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [cancellingKey, setCancellingKey] = useState<string | null>(null);
  const [rescheduling, setRescheduling] = useState<Appointment | null>(null);
  const [newDate, setNewDate] = useState('');
  const [newTime, setNewTime] = useState('');
  const [rescheduleSlots, setRescheduleSlots] = useState<{ time: string; booked: boolean }[]>([]);
  const [rescheduleLoading, setRescheduleLoading] = useState(false);
  const [rescheduleAvailError, setRescheduleAvailError] = useState('');
  const [rescheduleClosedMsg, setRescheduleClosedMsg] = useState('');
  const [rescheduleAvailVerified, setRescheduleAvailVerified] = useState(false);
  const [rescheduleSaving, setRescheduleSaving] = useState(false);
  const [profileEdit, setProfileEdit] = useState(false);
  const [profileData, setProfileData] = useState({ firstName: '', lastName: '', phone: '', address: '', city: '' });
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileMsg, setProfileMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const fetchAppointments = useCallback(async (email: string) => {
    setApptLoading(true);
    setApptError('');
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;

      const res = await fetch(`/api/appointments?email=${encodeURIComponent(email)}`, {
        headers: { Authorization: `Bearer ${session.access_token}` },
        cache: 'no-store',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed to load appointments.');
      }
      setAppointments(data.appointments || []);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unable to load appointments.';
      setApptError(message);
    } finally {
      setApptLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const checkAuth = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!active) return;
      if (!session) {
        router.replace('/login');
      } else {
        setUser(session.user);
        if (session.user.email) {
          void fetchAppointments(session.user.email);
        }
        const meta = session.user.user_metadata || {};
        setProfileData({
          firstName: meta.first_name || '',
          lastName: meta.last_name || '',
          phone: meta.phone || '',
          address: meta.address || '',
          city: meta.city || '',
        });
      }
      setLoading(false);
    };
    void checkAuth();

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!session) {
        router.replace('/login');
      }
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [router, fetchAppointments]);

  useEffect(() => {
    if (!rescheduling) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setRescheduling(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [rescheduling]);

  const handleLogout = async () => {
    await supabase.auth.signOut();
    router.replace('/login');
  };

  const handleProfileSave = async () => {
    setProfileSaving(true);
    setProfileMsg(null);
    const { error } = await supabase.auth.updateUser({
      data: {
        first_name: profileData.firstName.trim(),
        last_name: profileData.lastName.trim(),
        phone: profileData.phone.trim(),
        address: profileData.address.trim(),
        city: profileData.city.trim(),
      },
    });
    if (error) {
      setProfileMsg({ type: 'error', text: error.message });
    } else {
      setProfileMsg({ type: 'success', text: t.dashboard.profileUpdated });
      setProfileEdit(false);
      const { data: { session } } = await supabase.auth.getSession();
      if (session) setUser(session.user);
    }
    setProfileSaving(false);
  };

  const handleCancel = async (appt: Appointment) => {
    if (!user?.email) return;
    const key = `${appt.appointmentDate}-${appt.appointmentTime}`;
    if (!confirm(`Cancel your appointment on ${appt.appointmentDate} at ${format12Hour(appt.appointmentTime)}?`)) return;
    setCancellingKey(key);
    setActionBanner(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;

      const res = await fetch('/api/cancel', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          email: user.email,
          appointmentDate: appt.appointmentDate,
          appointmentTime: appt.appointmentTime,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed to cancel appointment.');
      setActionBanner({ type: 'success', text: 'Appointment cancelled successfully.' });
      await fetchAppointments(user.email);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to cancel appointment.';
      setActionBanner({ type: 'error', text: message });
    } finally {
      setCancellingKey(null);
    }
  };

  const handleRescheduleOpen = (appt: Appointment) => {
    setRescheduling(appt);
    setNewDate('');
    setNewTime('');
    setRescheduleSlots([]);
    setRescheduleAvailError('');
    setRescheduleClosedMsg('');
    setRescheduleAvailVerified(false);
    setActionBanner(null);
  };

  const handleRescheduleDateChange = async (date: string) => {
    setNewDate(date);
    setNewTime('');
    setRescheduleSlots([]);
    setRescheduleAvailError('');
    setRescheduleClosedMsg('');
    setRescheduleAvailVerified(false);
    if (!date) return;

    setRescheduleLoading(true);
    try {
      const res = await fetch(`/api/availability?date=${encodeURIComponent(date)}`, {
        cache: 'no-store',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Unable to verify slot availability.');
      }
      if (data.closed) {
        setRescheduleClosedMsg(data.closedReason || 'The clinic is closed on this day.');
        setRescheduleAvailVerified(true);
        return;
      }
      const clinicSlots: string[] = Array.isArray(data.clinicSlots) ? data.clinicSlots : [];
      const booked: string[] = Array.isArray(data.bookedSlots) ? data.bookedSlots : [];
      setRescheduleSlots(
        clinicSlots.map((tSlot) => ({ time: tSlot, booked: booked.includes(tSlot) }))
      );
      setRescheduleAvailVerified(true);
    } catch (err: unknown) {
      // Fail closed on availability error
      const message = err instanceof Error ? err.message : 'Unable to check availability. Please try again.';
      setRescheduleAvailError(message);
      setRescheduleAvailVerified(false);
    } finally {
      setRescheduleLoading(false);
    }
  };

  const handleRescheduleSave = async () => {
    if (!rescheduling || !newDate || !newTime || !user?.email || !rescheduleAvailVerified) return;
    setRescheduleSaving(true);
    setActionBanner(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;

      const res = await fetch('/api/reschedule', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          email: user.email,
          oldDate: rescheduling.appointmentDate,
          oldTime: rescheduling.appointmentTime,
          newDate,
          newTime,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed to reschedule appointment.');
      setRescheduling(null);
      setActionBanner({
        type: 'success',
        text: data.syncWarning || 'Appointment rescheduled successfully.',
      });
      await fetchAppointments(user.email);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to reschedule appointment.';
      setRescheduleAvailError(message);
    } finally {
      setRescheduleSaving(false);
    }
  };

  if (loading) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100vh', fontSize: '1.2rem', color: '#0f766e' }}>
        {t.dashboard.loadingPortal}
      </div>
    );
  }

  const firstName = user?.user_metadata?.first_name || 'Patient';
  const today = getTodayBerlinDateString();
  const upcoming = appointments.filter((a) => a.appointmentDate >= today && a.status !== 'Cancelled');
  const past = appointments.filter((a) => a.appointmentDate < today || a.status === 'Cancelled');
  const localeMap = { en: 'en-GB', de: 'de-DE', fr: 'fr-FR' } as const;

  return (
    <div className="landing-page" style={{ minHeight: '100vh', backgroundColor: '#f8fafc' }}>
      <header className="navbar" style={{ background: '#fff', borderBottom: '1px solid #e2e8f0' }}>
        <div className="container nav-container">
          <div className="logo-section">
            <span className="brand-text">{t.common.patientPortal}</span>
          </div>
          <div className="nav-lang-wrapper" style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
            <LanguageSwitcher />
            <button type="button" onClick={handleLogout} className="btn outline sm-btn">{t.common.logout}</button>
          </div>
        </div>
      </header>

      <main className="container fade-in" style={{ padding: '3rem 1rem' }}>
        <h1 style={{ fontSize: '2.5rem', marginBottom: '0.5rem', color: '#0f172a' }}>{t.dashboard.hello}, {firstName}! 👋</h1>
        <p style={{ color: '#64748b', marginBottom: '2rem' }}>{t.dashboard.welcomeSub}</p>

        {actionBanner && (
          <div
            role="alert"
            style={{
              padding: '0.85rem 1rem',
              borderRadius: '10px',
              marginBottom: '1.5rem',
              background: actionBanner.type === 'success' ? '#dcfce7' : '#fee2e2',
              color: actionBanner.type === 'success' ? '#166534' : '#b91c1c',
              border: `1px solid ${actionBanner.type === 'success' ? '#bbf7d0' : '#fecaca'}`,
            }}
          >
            {actionBanner.text}
          </div>
        )}

        {apptError && (
          <div role="alert" style={{ padding: '0.85rem 1rem', borderRadius: '10px', marginBottom: '1.5rem', background: '#fee2e2', color: '#b91c1c', border: '1px solid #fecaca' }}>
            {apptError}
          </div>
        )}

        <div className="services-grid" style={{ marginBottom: '3rem' }}>
          {/* Book CTA */}
          <div className="glass-card p-8" style={{ borderTop: '4px solid #0f766e', display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', textAlign: 'center' }}>
            <h2 style={{ marginBottom: '1rem', color: '#0f172a' }}>{t.dashboard.readyNextVisit}</h2>
            <p style={{ color: '#64748b', marginBottom: '1.5rem' }}>{t.dashboard.readyNextVisitSub}</p>
            <Link href="/book" className="btn primary full-w">{t.dashboard.bookNowBtn}</Link>
          </div>

          {/* Upcoming */}
          <div className="glass-card p-8" style={{ borderTop: '4px solid #0f766e' }}>
            <h2 style={{ marginBottom: '1rem', color: '#0f172a' }}>{t.dashboard.upcomingTitle}</h2>
            {apptLoading ? (
              <p style={{ color: '#64748b' }}>{t.common.loading}</p>
            ) : upcoming.length === 0 ? (
              <p style={{ color: '#64748b' }}>{t.dashboard.noUpcoming}</p>
            ) : (
              upcoming.map((appt, i) => (
                <AppointmentCard
                  key={`${appt.appointmentDate}-${appt.appointmentTime}-${i}`}
                  appt={appt}
                  locale={localeMap[lang]}
                  labels={{
                    at: t.book.at,
                    cancelled: t.dashboard.cancelledBadge,
                    cancel: t.common.cancel,
                    cancelling: t.dashboard.cancelling,
                    reschedule: t.dashboard.rescheduleBtn,
                  }}
                  onCancel={() => handleCancel(appt)}
                  onReschedule={() => handleRescheduleOpen(appt)}
                  cancelling={cancellingKey === `${appt.appointmentDate}-${appt.appointmentTime}`}
                />
              ))
            )}
          </div>
        </div>

        {/* Past Appointments */}
        <div className="glass-card p-8" style={{ borderTop: '4px solid #cbd5e1' }}>
          <h2 style={{ marginBottom: '1rem', color: '#0f172a' }}>{t.dashboard.pastTitle}</h2>
          {apptLoading ? (
            <p style={{ color: '#64748b' }}>{t.common.loading}</p>
          ) : past.length === 0 ? (
            <p style={{ color: '#64748b' }}>{t.dashboard.noPast}</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              {past.map((appt, i) => (
                <AppointmentCard
                  key={`${appt.appointmentDate}-${appt.appointmentTime}-past-${i}`}
                  appt={appt}
                  locale={localeMap[lang]}
                  labels={{
                    at: t.book.at,
                    cancelled: t.dashboard.cancelledBadge,
                    cancel: t.common.cancel,
                    cancelling: t.dashboard.cancelling,
                    reschedule: t.dashboard.rescheduleBtn,
                  }}
                  faded
                />
              ))}
            </div>
          )}
        </div>

        {/* Profile */}
        <div className="glass-card p-8" style={{ borderTop: '4px solid #0f766e', marginTop: '2rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem' }}>
            <h2 style={{ color: '#0f172a' }}>{t.dashboard.myProfile}</h2>
            {!profileEdit && (
              <button type="button" onClick={() => { setProfileEdit(true); setProfileMsg(null); }} className="btn outline sm-btn">
                {t.common.edit}
              </button>
            )}
          </div>

          {profileMsg && (
            <div
              role={profileMsg.type === 'error' ? 'alert' : 'status'}
              style={{
                padding: '0.75rem 1rem',
                borderRadius: '8px',
                marginBottom: '1rem',
                background: profileMsg.type === 'success' ? '#dcfce7' : '#fee2e2',
                color: profileMsg.type === 'success' ? '#166534' : '#b91c1c',
              }}
            >
              {profileMsg.text}
            </div>
          )}

          {!profileEdit ? (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1rem' }}>
              {[
                { label: t.dashboard.firstName, value: profileData.firstName },
                { label: t.dashboard.lastName, value: profileData.lastName },
                { label: t.dashboard.phone, value: profileData.phone },
                { label: t.dashboard.email, value: user?.email },
                { label: t.dashboard.address, value: profileData.address || '—' },
                { label: t.dashboard.city, value: profileData.city || '—' },
              ].map(({ label, value }) => (
                <div key={label}>
                  <p style={{ fontSize: '0.75rem', color: '#64748b', marginBottom: '0.25rem' }}>{label}</p>
                  <p style={{ color: '#0f172a', fontWeight: 500 }}>{value}</p>
                </div>
              ))}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="prof-first-name">{t.dashboard.firstName}</label>
                  <input id="prof-first-name" type="text" maxLength={80} value={profileData.firstName} onChange={(e) => setProfileData({ ...profileData, firstName: e.target.value })} />
                </div>
                <div className="form-group">
                  <label htmlFor="prof-last-name">{t.dashboard.lastName}</label>
                  <input id="prof-last-name" type="text" maxLength={80} value={profileData.lastName} onChange={(e) => setProfileData({ ...profileData, lastName: e.target.value })} />
                </div>
              </div>
              <div className="form-group">
                <label htmlFor="prof-phone">{t.dashboard.phone}</label>
                <input id="prof-phone" type="tel" maxLength={30} value={profileData.phone} onChange={(e) => setProfileData({ ...profileData, phone: e.target.value })} />
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="prof-address">{t.dashboard.address}</label>
                  <input id="prof-address" type="text" maxLength={200} value={profileData.address} onChange={(e) => setProfileData({ ...profileData, address: e.target.value })} />
                </div>
                <div className="form-group">
                  <label htmlFor="prof-city">{t.dashboard.city}</label>
                  <input id="prof-city" type="text" maxLength={100} value={profileData.city} onChange={(e) => setProfileData({ ...profileData, city: e.target.value })} />
                </div>
              </div>
              <div style={{ display: 'flex', gap: '1rem', marginTop: '0.5rem' }}>
                <button type="button" onClick={handleProfileSave} disabled={profileSaving} className="btn primary sm-btn">
                  {profileSaving ? t.common.saving : t.common.save}
                </button>
                <button type="button" onClick={() => { setProfileEdit(false); setProfileMsg(null); }} className="btn outline sm-btn">
                  {t.common.cancel}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Reschedule Modal */}
        {rescheduling && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="reschedule-modal-title"
            style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}
          >
            <div className="glass-card p-8 fade-in" style={{ maxWidth: '480px', width: '100%', maxHeight: '90vh', overflowY: 'auto' }}>
              <h2 id="reschedule-modal-title" style={{ color: '#0f172a', marginBottom: '0.5rem' }}>{t.dashboard.rescheduleModalTitle}</h2>
              <p style={{ color: '#64748b', fontSize: '0.9rem', marginBottom: '1.5rem' }}>
                {t.dashboard.currentLabel}{' '}
                {new Date(`${rescheduling.appointmentDate}T12:00:00Z`).toLocaleDateString(localeMap[lang], {
                  weekday: 'short',
                  day: 'numeric',
                  month: 'short',
                  timeZone: 'UTC',
                })}{' '}
                {t.book.at} {format12Hour(rescheduling.appointmentTime)}
              </p>

              <div className="form-group">
                <label htmlFor="reschedule-new-date">{t.dashboard.newDateLabel}</label>
                <input
                  id="reschedule-new-date"
                  type="date"
                  value={newDate}
                  min={today}
                  onChange={(e) => { void handleRescheduleDateChange(e.target.value); }}
                />
              </div>

              {newDate && (
                <div className="form-group">
                  <label>
                    {t.dashboard.newTimeLabel}{' '}
                    {rescheduleLoading && <span style={{ color: '#0f766e', fontSize: '0.8rem' }}>({t.common.loading})</span>}
                  </label>
                  {rescheduleAvailError ? (
                    <div role="alert" style={{ background: '#fee2e2', color: '#b91c1c', padding: '0.75rem', borderRadius: '8px', fontSize: '0.88rem' }}>
                      <p style={{ margin: '0 0 0.5rem 0' }}>{rescheduleAvailError}</p>
                      <button
                        type="button"
                        className="btn outline sm-btn"
                        onClick={() => { void handleRescheduleDateChange(newDate); }}
                      >
                        Retry
                      </button>
                    </div>
                  ) : rescheduleClosedMsg ? (
                    <div role="status" style={{ background: '#fef9c3', color: '#854d0e', padding: '0.75rem', borderRadius: '8px', fontSize: '0.88rem' }}>
                      {rescheduleClosedMsg}
                    </div>
                  ) : (
                    <div className="time-slot-grid" style={{ opacity: rescheduleLoading ? 0.5 : 1 }}>
                      {rescheduleSlots.map((slot) => (
                        <button
                          key={slot.time}
                          type="button"
                          disabled={slot.booked || rescheduleLoading || !rescheduleAvailVerified}
                          aria-pressed={newTime === slot.time}
                          className={`time-slot ${slot.booked ? 'booked' : ''} ${newTime === slot.time ? 'selected' : ''}`}
                          onClick={() => !slot.booked && !rescheduleLoading && setNewTime(slot.time)}
                        >
                          {format12Hour(slot.time)}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div style={{ display: 'flex', gap: '1rem', marginTop: '1.5rem' }}>
                <button
                  type="button"
                  onClick={handleRescheduleSave}
                  disabled={!newDate || !newTime || !rescheduleAvailVerified || rescheduleSaving}
                  className="btn primary"
                  style={{ flex: 1 }}
                >
                  {rescheduleSaving ? t.common.saving : t.dashboard.confirmReschedule}
                </button>
                <button type="button" onClick={() => setRescheduling(null)} className="btn outline" style={{ flex: 1 }}>
                  {t.common.cancel}
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

function AppointmentCard({ appt, locale, labels, faded, onCancel, onReschedule, cancelling }: {
  appt: Appointment;
  locale: string;
  labels: { at: string; cancelled: string; cancel: string; cancelling: string; reschedule: string };
  faded?: boolean;
  onCancel?: () => void;
  onReschedule?: () => void;
  cancelling?: boolean;
}) {
  const dateLabel = new Date(`${appt.appointmentDate}T12:00:00Z`).toLocaleDateString(locale, {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });

  return (
    <div style={{
      padding: '1rem',
      borderRadius: '10px',
      background: faded ? '#f8fafc' : '#f0fdf4',
      border: `1px solid ${faded ? '#e2e8f0' : '#bbf7d0'}`,
      marginBottom: '0.75rem',
      opacity: faded ? 0.8 : 1,
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
        <div>
          <p style={{ fontWeight: 'bold', color: '#0f172a', marginBottom: '0.25rem' }}>{dateLabel} {labels.at} {format12Hour(appt.appointmentTime)}</p>
          <p style={{ color: '#64748b', fontSize: '0.9rem' }}>{appt.appointmentDetails}</p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ fontSize: '0.75rem', padding: '0.25rem 0.75rem', borderRadius: '999px', background: '#e0f2fe', color: '#0369a1' }}>
            {appt.patientStatus}
          </span>
          <span style={{ fontSize: '0.75rem', padding: '0.25rem 0.75rem', borderRadius: '999px', background: '#fef9c3', color: '#854d0e' }}>
            {appt.insuranceType}
          </span>
          {appt.status === 'Cancelled' && (
            <span style={{ fontSize: '0.75rem', padding: '0.25rem 0.75rem', borderRadius: '999px', background: '#fee2e2', color: '#b91c1c' }}>
              {labels.cancelled}
            </span>
          )}
          {onCancel && appt.status !== 'Cancelled' && (
            <button
              type="button"
              onClick={onCancel}
              disabled={cancelling}
              style={{
                fontSize: '0.75rem', padding: '0.25rem 0.75rem', borderRadius: '999px',
                background: '#fff', border: '1px solid #fca5a5', color: '#dc2626',
                cursor: cancelling ? 'not-allowed' : 'pointer', opacity: cancelling ? 0.6 : 1,
              }}
            >
              {cancelling ? labels.cancelling : labels.cancel}
            </button>
          )}
          {onReschedule && appt.status !== 'Cancelled' && (
            <button
              type="button"
              onClick={onReschedule}
              style={{
                fontSize: '0.75rem', padding: '0.25rem 0.75rem', borderRadius: '999px',
                background: '#fff', border: '1px solid #a5b4fc', color: '#4f46e5', cursor: 'pointer',
              }}
            >
              {labels.reschedule}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
