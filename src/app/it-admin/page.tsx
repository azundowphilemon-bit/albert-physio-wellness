'use client';

import { useState, useEffect, useCallback } from 'react';

type CheckStatus = 'ok' | 'error' | 'warning';
interface HealthResult { status: CheckStatus; message: string; detail?: string; }
interface HealthData { results: Record<string, HealthResult>; checkedAt: string; }

const TROUBLESHOOTING = [
  {
    id: 'sheets',
    title: 'Appointments not recording in Google Sheets',
    symptoms: ['Booking fails with sync error', 'Console shows "Google Sheets" error'],
    causes: ['Service account not shared on the sheet', 'Wrong GOOGLE_SHEET_ID in environment configuration', 'GOOGLE_PRIVATE_KEY has malformed line breaks'],
    fixes: [
      { step: 1, action: 'Open Google Sheets → Share → add the configured GOOGLE_CLIENT_EMAIL service account as Editor' },
      { step: 2, action: 'Verify GOOGLE_SHEET_ID matches the spreadsheet ID in the sheet URL' },
      { step: 3, action: 'Ensure GOOGLE_PRIVATE_KEY uses escaped \\n line breaks in .env.local' },
      { step: 4, action: 'Restart the server after any environment configuration change' },
    ],
    file: 'src/app/api/book/route.ts',
  },
  {
    id: 'calendar',
    title: 'Appointments not appearing in Google Calendar',
    symptoms: ['Availability check returns 503', 'Booking cannot reserve a calendar slot'],
    causes: ['Service account not added to the calendar', 'Wrong GOOGLE_CALENDAR_ID', 'Calendar API not enabled in Google Cloud'],
    fixes: [
      { step: 1, action: 'Open Google Calendar → Settings → Share with specific people → add GOOGLE_CLIENT_EMAIL with "Make changes to events" permission' },
      { step: 2, action: 'Verify GOOGLE_CALENDAR_ID in environment settings (Calendar Settings → Integrate calendar)' },
      { step: 3, action: 'Go to Google Cloud Console → APIs & Services → Enable "Google Calendar API"' },
    ],
    file: 'src/app/api/book/route.ts',
  },
  {
    id: 'email',
    title: 'Email notifications not being sent',
    symptoms: ['Booking succeeds with email warning', 'Console shows email delivery failure'],
    causes: ['EMAIL_USER or EMAIL_PASS missing from environment', 'Gmail app password expired or revoked', '2-Step Verification disabled on sender account'],
    fixes: [
      { step: 1, action: 'Go to Google Account → Security → 2-Step Verification → App Passwords → generate a new app password' },
      { step: 2, action: 'Update EMAIL_PASS in environment variables with the 16-character app password (no spaces)' },
      { step: 3, action: 'Ensure EMAIL_USER is set to the full clinic sender email address' },
      { step: 4, action: 'Restart the server' },
    ],
    file: 'src/app/api/book/route.ts',
  },
  {
    id: 'supabase-auth',
    title: 'Patients cannot register or login',
    symptoms: ['Register shows rate limit error', 'Login shows "Invalid Email or Password"', 'Users not appearing in Supabase dashboard'],
    causes: ['Supabase email rate limit reached', 'Email confirmation settings mismatch', 'Incorrect Supabase URL or anon key'],
    fixes: [
      { step: 1, action: 'Review Supabase Dashboard → Authentication → Providers → Email settings' },
      { step: 2, action: 'Configure custom SMTP in Supabase Authentication → Emails → SMTP Settings for production reliability' },
      { step: 3, action: 'Verify NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY match the Supabase project' },
    ],
    file: 'src/lib/supabase.ts',
  },
  {
    id: 'booking-auth',
    title: 'Unauthorized booking or cancellation requests',
    symptoms: ['API returns 401 Unauthorized or 403 Forbidden'],
    causes: ['Missing Bearer token from patient session', 'Expired staff session cookie', 'Wrong role attempting admin action'],
    fixes: [
      { step: 1, action: 'Verify patients are signed in via /login before calling /api/book, /api/appointments, /api/cancel, or /api/reschedule' },
      { step: 2, action: 'Verify clinic staff signed in via /admin (admin role) before performing admin cancellations' },
    ],
    file: 'src/proxy.ts',
  },
  {
    id: 'env',
    title: 'Environment variables not loading',
    symptoms: ['Health check shows missing variables', 'Services return 503 Service Unavailable'],
    causes: ['.env.local not present locally', 'Variables not configured in hosting platform', 'Variable name typo'],
    fixes: [
      { step: 1, action: 'Verify all required variables exist in .env.local (development) or hosting provider settings (staging/production)' },
      { step: 2, action: 'Confirm exact case-sensitive variable names match the health check list' },
      { step: 3, action: 'Always restart the server after modifying environment variables' },
    ],
    file: '.env.local',
  },
];

const statusColor: Record<CheckStatus, { bg: string; color: string; label: string }> = {
  ok:      { bg: '#dcfce7', color: '#166534', label: '✓ OK' },
  warning: { bg: '#fef9c3', color: '#854d0e', label: '⚠ Warning' },
  error:   { bg: '#fee2e2', color: '#b91c1c', label: '✗ Error' },
};

const serviceLabels: Record<string, string> = {
  googleSheets: 'Google Sheets',
  googleCalendar: 'Google Calendar',
  supabase: 'Supabase Auth',
  email: 'Email (SMTP)',
  envVars: 'Environment Variables',
  sessionSecret: 'Session Signing Secret',
};

export default function ITAdminPage() {
  const [password, setPassword] = useState('');
  const [authed, setAuthed] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const [authError, setAuthError] = useState('');
  const [health, setHealth] = useState<HealthData | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<'health' | 'troubleshooting'>('health');
  const [expandedIssue, setExpandedIssue] = useState<string | null>(null);

  const runHealthCheck = useCallback(async () => {
    setHealthLoading(true);
    try {
      const res = await fetch('/api/it/health', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (res.status === 401 || res.status === 403) {
        setAuthed(false);
        return false;
      }
      const data = await res.json();
      setHealth(data);
      return true;
    } finally {
      setHealthLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    async function restoreSession() {
      try {
        const res = await fetch('/api/auth/admin/session?role=it-admin', {
          credentials: 'same-origin',
          cache: 'no-store',
        });
        const data = await res.json();
        if (active && data.authenticated) {
          const ok = await runHealthCheck();
          if (active && ok) setAuthed(true);
        }
      } catch {
        // Stay on login screen
      } finally {
        if (active) setCheckingSession(false);
      }
    }
    restoreSession();
    return () => {
      active = false;
    };
  }, [runHealthCheck]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    setHealthLoading(true);
    try {
      const res = await fetch('/api/auth/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ role: 'it-admin', password }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 429) {
        setAuthError(data.error || 'Too many login attempts. Please try again later.');
        return;
      }
      if (!res.ok) {
        setAuthError(data.error || 'Incorrect password.');
        return;
      }
      setPassword('');
      await runHealthCheck();
      setAuthed(true);
    } catch {
      setAuthError('Failed to connect. Try again.');
    } finally {
      setHealthLoading(false);
    }
  };

  const handleLogout = async () => {
    await fetch('/api/auth/admin/logout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ role: 'it-admin' }),
    }).catch(() => {});
    setAuthed(false);
    setPassword('');
    setHealth(null);
  };

  if (checkingSession) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#0f172a', color: '#5eead4' }}>
        Verifying IT session...
      </div>
    );
  }

  if (!authed) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#0f172a', padding: '1rem' }}>
        <div style={{ background: '#1e293b', border: '1px solid #334155', borderRadius: '16px', padding: '2.5rem', maxWidth: '400px', width: '100%' }}>
          <div style={{ marginBottom: '2rem' }}>
            <p style={{ color: '#0d9488', fontSize: '0.8rem', fontWeight: 600, letterSpacing: '1px', marginBottom: '0.5rem' }}>ACOOR CLINIC</p>
            <h1 style={{ color: '#f1f5f9', fontSize: '1.75rem', fontFamily: 'Outfit, sans-serif' }}>IT Admin Portal</h1>
            <p style={{ color: '#64748b', fontSize: '0.9rem', marginTop: '0.5rem' }}>System diagnostics &amp; troubleshooting</p>
          </div>
          {authError && (
            <div role="alert" style={{ background: '#450a0a', color: '#fca5a5', padding: '0.75rem', borderRadius: '8px', marginBottom: '1rem', fontSize: '0.9rem' }}>
              {authError}
            </div>
          )}
          <form onSubmit={handleLogin} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <div>
              <label htmlFor="it-admin-password" style={{ color: '#94a3b8', fontSize: '0.85rem', display: 'block', marginBottom: '0.5rem' }}>
                IT Admin Password
              </label>
              <input
                id="it-admin-password"
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                style={{ width: '100%', padding: '0.85rem 1rem', background: '#0f172a', border: '1px solid #334155', borderRadius: '8px', color: '#f1f5f9', fontSize: '1rem' }}
                placeholder="••••••••"
              />
            </div>
            <button
              type="submit"
              disabled={healthLoading}
              style={{ padding: '0.85rem', background: '#0d9488', color: '#fff', border: 'none', borderRadius: '8px', fontSize: '1rem', fontWeight: 600, cursor: 'pointer' }}
            >
              {healthLoading ? 'Connecting...' : 'Access Dashboard'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const overallStatus = health
    ? Object.values(health.results).some((r) => r.status === 'error')
      ? 'error'
      : Object.values(health.results).some((r) => r.status === 'warning')
      ? 'warning'
      : 'ok'
    : 'ok';

  return (
    <div style={{ minHeight: '100vh', background: '#0f172a', color: '#f1f5f9', fontFamily: 'Inter, sans-serif' }}>
      {/* Header */}
      <header style={{ background: '#1e293b', borderBottom: '1px solid #334155', padding: '1rem 2rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <p style={{ color: '#0d9488', fontSize: '0.75rem', fontWeight: 600, letterSpacing: '1px' }}>ACOOR CLINIC</p>
          <h1 style={{ fontSize: '1.25rem', fontFamily: 'Outfit, sans-serif', color: '#f1f5f9' }}>IT Admin Dashboard</h1>
        </div>
        <div style={{ display: 'flex', gap: '1rem', alignItems: 'center' }}>
          <span style={{ fontSize: '0.8rem', color: '#64748b' }}>
            Last check: {health ? new Date(health.checkedAt).toLocaleTimeString() : '—'}
          </span>
          <button
            type="button"
            onClick={() => { void runHealthCheck(); }}
            disabled={healthLoading}
            style={{ padding: '0.5rem 1rem', background: '#0d9488', color: '#fff', border: 'none', borderRadius: '6px', fontSize: '0.85rem', cursor: 'pointer' }}
          >
            {healthLoading ? 'Checking...' : '↻ Run Check'}
          </button>
          <button
            type="button"
            onClick={handleLogout}
            style={{ padding: '0.5rem 1rem', background: 'transparent', color: '#94a3b8', border: '1px solid #334155', borderRadius: '6px', fontSize: '0.85rem', cursor: 'pointer' }}
          >
            Logout
          </button>
        </div>
      </header>

      <div style={{ maxWidth: '1200px', margin: '0 auto', padding: '2rem' }}>
        {/* Overall status banner */}
        {health && (
          <div style={{
            padding: '1rem 1.5rem', borderRadius: '12px', marginBottom: '2rem',
            background: overallStatus === 'ok' ? '#052e16' : overallStatus === 'warning' ? '#422006' : '#450a0a',
            border: `1px solid ${overallStatus === 'ok' ? '#166534' : overallStatus === 'warning' ? '#854d0e' : '#b91c1c'}`,
            display: 'flex', alignItems: 'center', gap: '1rem',
          }}>
            <span style={{ fontSize: '1.5rem' }}>{overallStatus === 'ok' ? '✅' : overallStatus === 'warning' ? '⚠️' : '🚨'}</span>
            <div>
              <p style={{ fontWeight: 600, color: overallStatus === 'ok' ? '#4ade80' : overallStatus === 'warning' ? '#fbbf24' : '#f87171' }}>
                {overallStatus === 'ok' ? 'All systems operational' : overallStatus === 'warning' ? 'Some systems need attention' : 'Critical issues detected'}
              </p>
              <p style={{ fontSize: '0.85rem', color: '#94a3b8' }}>
                {Object.values(health.results).filter((r) => r.status === 'error').length} errors,{' '}
                {Object.values(health.results).filter((r) => r.status === 'warning').length} warnings
              </p>
            </div>
          </div>
        )}

        {/* Tabs */}
        <div role="tablist" style={{ display: 'flex', gap: '0.5rem', marginBottom: '2rem', borderBottom: '1px solid #334155', paddingBottom: '0' }}>
          {(['health', 'troubleshooting'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={activeTab === tab}
              onClick={() => setActiveTab(tab)}
              style={{
                padding: '0.75rem 1.5rem', background: 'transparent', border: 'none', cursor: 'pointer',
                color: activeTab === tab ? '#0d9488' : '#94a3b8',
                borderBottom: activeTab === tab ? '2px solid #0d9488' : '2px solid transparent',
                fontWeight: activeTab === tab ? 600 : 400, fontSize: '0.95rem', textTransform: 'capitalize',
              }}
            >
              {tab === 'health' ? '🔍 System Health' : '🛠 Troubleshooting Guide'}
            </button>
          ))}
        </div>

        {/* Health Tab */}
        {activeTab === 'health' && health && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '1rem' }}>
            {Object.entries(health.results).map(([key, result]) => {
              const s = statusColor[result.status];
              return (
                <div key={key} style={{ background: '#1e293b', border: '1px solid #334155', borderRadius: '12px', padding: '1.5rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '0.75rem' }}>
                    <h3 style={{ fontSize: '1rem', color: '#f1f5f9', fontFamily: 'Outfit, sans-serif' }}>{serviceLabels[key] || key}</h3>
                    <span style={{ fontSize: '0.75rem', padding: '0.2rem 0.6rem', borderRadius: '999px', background: s.bg, color: s.color, fontWeight: 600 }}>
                      {s.label}
                    </span>
                  </div>
                  <p style={{ color: '#94a3b8', fontSize: '0.9rem', marginBottom: '0.5rem' }}>{result.message}</p>
                  {result.detail && <p style={{ color: '#cbd5e1', fontSize: '0.8rem', fontFamily: 'monospace', background: '#0f172a', padding: '0.5rem', borderRadius: '6px', wordBreak: 'break-all' }}>{result.detail}</p>}
                  {result.status === 'error' && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('troubleshooting')}
                      style={{ marginTop: '0.75rem', fontSize: '0.8rem', color: '#0d9488', background: 'transparent', border: 'none', cursor: 'pointer', textDecoration: 'underline' }}
                    >
                      View fix →
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Troubleshooting Tab */}
        {activeTab === 'troubleshooting' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            {TROUBLESHOOTING.map((issue) => (
              <div key={issue.id} style={{ background: '#1e293b', border: '1px solid #334155', borderRadius: '12px', overflow: 'hidden' }}>
                <button
                  type="button"
                  aria-expanded={expandedIssue === issue.id}
                  onClick={() => setExpandedIssue(expandedIssue === issue.id ? null : issue.id)}
                  style={{ width: '100%', padding: '1.25rem 1.5rem', background: 'transparent', border: 'none', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center', textAlign: 'left' }}
                >
                  <div>
                    <h3 style={{ color: '#f1f5f9', fontSize: '1rem', fontFamily: 'Outfit, sans-serif', marginBottom: '0.25rem' }}>{issue.title}</h3>
                    <p style={{ color: '#94a3b8', fontSize: '0.8rem', fontFamily: 'monospace' }}>📁 {issue.file}</p>
                  </div>
                  <span style={{ color: '#94a3b8', fontSize: '1.2rem' }}>{expandedIssue === issue.id ? '▲' : '▼'}</span>
                </button>

                {expandedIssue === issue.id && (
                  <div style={{ padding: '0 1.5rem 1.5rem', borderTop: '1px solid #334155' }}>
                    <div style={{ marginTop: '1.25rem', marginBottom: '1.25rem' }}>
                      <p style={{ color: '#94a3b8', fontSize: '0.8rem', fontWeight: 600, marginBottom: '0.5rem', letterSpacing: '0.5px' }}>SYMPTOMS</p>
                      {issue.symptoms.map((s, i) => (
                        <p key={i} style={{ color: '#f87171', fontSize: '0.875rem', marginBottom: '0.25rem' }}>• {s}</p>
                      ))}
                    </div>
                    <div style={{ marginBottom: '1.25rem' }}>
                      <p style={{ color: '#94a3b8', fontSize: '0.8rem', fontWeight: 600, marginBottom: '0.5rem', letterSpacing: '0.5px' }}>POSSIBLE CAUSES</p>
                      {issue.causes.map((c, i) => (
                        <p key={i} style={{ color: '#fbbf24', fontSize: '0.875rem', marginBottom: '0.25rem' }}>• {c}</p>
                      ))}
                    </div>
                    <div>
                      <p style={{ color: '#94a3b8', fontSize: '0.8rem', fontWeight: 600, marginBottom: '0.75rem', letterSpacing: '0.5px' }}>HOW TO FIX</p>
                      {issue.fixes.map((fix) => (
                        <div key={fix.step} style={{ display: 'flex', gap: '1rem', marginBottom: '0.75rem', alignItems: 'flex-start' }}>
                          <span style={{ background: '#0d9488', color: '#fff', borderRadius: '50%', width: '24px', height: '24px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.75rem', fontWeight: 700, flexShrink: 0 }}>
                            {fix.step}
                          </span>
                          <p style={{ color: '#cbd5e1', fontSize: '0.875rem', lineHeight: 1.6 }}>{fix.action}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
