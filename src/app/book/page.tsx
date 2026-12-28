'use client';

import { useState, useEffect, useRef, useCallback, Suspense } from 'react';
import Image from 'next/image';
import { supabase } from '@/lib/supabase';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLanguage } from '@/lib/i18n';
import {
  format12Hour,
  getTodayBerlinDateString,
} from '@/lib/validation/appointments';

const SERVICE_LABELS: Record<string, string> = {
  'manual-therapy': 'Manual Therapy & Spinal Realignment',
  'sports-physio': 'Sports Physiotherapy & Athletic Rehab',
  'advanced-rehab': 'Advanced Electrotherapy & Deep Ultrasound',
  'post-surgery': 'Post-Surgical Orthopedic Recovery',
  'lymphatic-drainage': 'Medical Lymphatic Drainage & Edema Care',
  'trigger-point': 'Trigger Point & Myofascial Deep Release',
  'posture-care': 'Cervical Spine, Neck & Posture Alignment',
  'mobility-balance': 'Functional Joint Mobility & Balance Care',
};

function BookingContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { t } = useLanguage();
  const [step, setStep] = useState(1);
  const serviceParam = searchParams.get('service') || '';
  const initialReason = SERVICE_LABELS[serviceParam] || '';

  const [formData, setFormData] = useState({
    firstName: '',
    lastName: '',
    dateOfBirth: '',
    email: '',
    phone: '',
    address: '',
    city: '',
    patientStatus: 'new',
    insuranceType: 'public',
    appointmentDate: '',
    appointmentTime: '',
    appointmentDetails: initialReason,
  });

  const CONSULTATION_FEE = 300;
  const DEPOSIT_AMOUNT = CONSULTATION_FEE * 0.30; // 90 GHS
  const BALANCE_AMOUNT = CONSULTATION_FEE - DEPOSIT_AMOUNT; // 210 GHS
  const MOCK_PAYMENT_ENABLED = process.env.NEXT_PUBLIC_ENABLE_MOCK_PAYMENT === 'true';

  const [status, setStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [errorMessage, setErrorMessage] = useState('');
  const [bookingWarning, setBookingWarning] = useState('');
  const [paymentStatus, setPaymentStatus] = useState<'pending' | 'processing' | 'paid' | 'error'>('pending');
  const [paymentError, setPaymentError] = useState('');
  const [cardData, setCardData] = useState({ cardNumber: '', expiryDate: '', cvv: '', cardName: '' });
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [authChecked, setAuthChecked] = useState(false);
  const [availableTimeSlots, setAvailableTimeSlots] = useState<{ time: string; booked: boolean }[]>([]);
  const [checkingAvailability, setCheckingAvailability] = useState(false);
  const [availabilityError, setAvailabilityError] = useState('');
  const [closedMessage, setClosedMessage] = useState('');
  const [availabilityVerified, setAvailabilityVerified] = useState(false);
  const submittingRef = useRef(false);

  useEffect(() => {
    let active = true;
    async function checkSession() {
      const { data: { session } } = await supabase.auth.getSession();
      if (!active) return;
      if (!session) {
        const redirectTarget = serviceParam
          ? `/book?service=${encodeURIComponent(serviceParam)}`
          : '/book';
        router.replace(`/login?redirect=${encodeURIComponent(redirectTarget)}`);
        return;
      }
      const meta = session.user.user_metadata || {};
      setFormData((prev) => ({
        ...prev,
        firstName: meta.first_name || '',
        lastName: meta.last_name || '',
        dateOfBirth: meta.date_of_birth || '',
        phone: meta.phone || '',
        email: session.user.email || '',
        address: meta.address || '',
        city: meta.city || '',
        patientStatus: 'returning',
      }));
      setIsAuthenticated(true);
      setAuthChecked(true);
    }
    checkSession();

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!session) {
        router.replace('/login?redirect=/book');
      }
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [router, serviceParam]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    setErrorMessage('');
    setFormData({
      ...formData,
      [e.target.name]: e.target.value,
    });
  };

  const fetchAvailability = useCallback(async (date: string) => {
    if (!date) {
      setAvailableTimeSlots([]);
      setAvailabilityError('');
      setClosedMessage('');
      setAvailabilityVerified(false);
      return;
    }

    setCheckingAvailability(true);
    setAvailabilityError('');
    setClosedMessage('');
    setAvailabilityVerified(false);
    setAvailableTimeSlots([]);

    try {
      const res = await fetch(`/api/availability?date=${encodeURIComponent(date)}`, {
        cache: 'no-store',
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        throw new Error(data.error || 'Unable to verify appointment availability. Please try again.');
      }

      if (data.closed) {
        setClosedMessage(data.closedReason || 'The clinic is closed on the selected date.');
        setAvailableTimeSlots([]);
        setAvailabilityVerified(true);
        return;
      }

      const clinicSlots: string[] = Array.isArray(data.clinicSlots) ? data.clinicSlots : [];
      const bookedSlotsArr: string[] = Array.isArray(data.bookedSlots) ? data.bookedSlots : [];

      setAvailableTimeSlots(
        clinicSlots.map((timeString) => ({
          time: timeString,
          booked: bookedSlotsArr.includes(timeString),
        }))
      );
      setAvailabilityVerified(true);
    } catch (err: unknown) {
      // NEVER fail open: block slot selection if availability cannot be verified
      const message =
        err instanceof Error
          ? err.message
          : 'Unable to verify appointment availability. Please try again.';
      setAvailabilityError(message);
      setAvailableTimeSlots([]);
      setAvailabilityVerified(false);
    } finally {
      setCheckingAvailability(false);
    }
  }, []);

  useEffect(() => {
    void fetchAvailability(formData.appointmentDate);
  }, [formData.appointmentDate, fetchAvailability]);

  const handleTimeSelect = (timeStr: string, isBooked: boolean) => {
    if (isBooked || !availabilityVerified) return;
    setErrorMessage('');
    setFormData((prev) => ({ ...prev, appointmentTime: timeStr }));
  };

  const hasCompleteProfile = Boolean(
    formData.firstName.trim() &&
      formData.lastName.trim() &&
      formData.dateOfBirth.trim() &&
      formData.phone.trim() &&
      formData.email.trim()
  );

  const nextStep = () => {
    if (step === 1 && formData.appointmentDetails.trim().length < 3) {
      setErrorMessage('Please describe your reason for visiting (at least 3 characters).');
      return;
    }
    if (step === 2) {
      if (!formData.appointmentDate) {
        setErrorMessage('Please select a date.');
        return;
      }
      if (!availabilityVerified || availabilityError || closedMessage) {
        setErrorMessage('Cannot proceed until availability is confirmed for an open clinic day.');
        return;
      }
      if (!formData.appointmentTime) {
        setErrorMessage(t.book.selectTimeError);
        return;
      }
    }
    setErrorMessage('');

    // Skip step 3 only if authenticated AND all required personal details are populated
    if (step === 2 && isAuthenticated && hasCompleteProfile) {
      setStep(4);
    } else {
      setStep((prev) => prev + 1);
    }
  };

  const prevStep = () => {
    setErrorMessage('');
    if (step === 4 && isAuthenticated && hasCompleteProfile) {
      setStep(2);
    } else {
      setStep((prev) => prev - 1);
    }
  };

  // Existing mock payment handler — preserved unchanged per project restrictions
  const handlePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    setPaymentStatus('processing');
    setPaymentError('');
    try {
      const res = await fetch('/api/payment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: formData.email,
          appointmentDate: formData.appointmentDate,
          appointmentTime: formData.appointmentTime,
          cardNumber: cardData.cardNumber,
          expiryDate: cardData.expiryDate,
          cvv: cardData.cvv,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Payment failed.');
      setPaymentStatus('paid');
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Payment failed.';
      setPaymentError(message);
      setPaymentStatus('error');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;
    submittingRef.current = true;

    setStatus('loading');
    setErrorMessage('');
    setBookingWarning('');

    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        router.replace('/login?redirect=/book');
        return;
      }

      const response = await fetch('/api/book', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify(formData),
      });

      const payload = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(payload.message || payload.error || 'Failed to book appointment.');
      }

      if (payload.emailWarning) {
        setBookingWarning(payload.message);
      }
      setStatus('success');
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Something went wrong. Please try again later.';
      setStatus('error');
      setErrorMessage(message);
    } finally {
      submittingRef.current = false;
    }
  };

  if (!authChecked || !isAuthenticated) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100vh', color: '#0f766e', fontSize: '1.1rem' }}>
        {t.book.checkingSession}
      </div>
    );
  }

  const minDateBerlin = getTodayBerlinDateString();

  return (
    <main className="container layout-2-col">
      <div className="left-col">
        <div className="hero fade-in">
          <div className="logo-container">
            <Image
              src="/logo.png"
              alt="ACOOR Logo"
              width={140}
              height={140}
              className="logo-img"
            />
            <div className="title-wrapper">
              <h1>ACOOR</h1>
              <p style={{ fontWeight: 600, color: 'var(--primary-color)', fontSize: '0.88rem', margin: '-0.2rem 0 0.3rem 0' }}>{t.common.brandSubtitleFull}</p>
              <p>{t.book.subtitle}</p>
            </div>
          </div>
        </div>

        <div className="booking-form-container fade-in" style={{ animationDelay: '0.2s' }}>
          {status === 'success' ? (
            <div className="fade-in">
              {bookingWarning && (
                <div role="status" style={{ background: '#fef9c3', border: '1px solid #fde68a', color: '#854d0e', padding: '0.75rem 1rem', borderRadius: '8px', marginBottom: '1rem', fontSize: '0.88rem' }}>
                  {bookingWarning}
                </div>
              )}
              {!MOCK_PAYMENT_ENABLED ? (
                <div className="success-state">
                  <div className="success-icon">✓</div>
                  <h2>{t.book.bookingReceivedTitle}</h2>
                  <p>
                    Your appointment request for{' '}
                    <strong>
                      {new Date(`${formData.appointmentDate}T12:00:00Z`).toLocaleDateString(undefined, { timeZone: 'UTC' })}
                    </strong>{' '}
                    {t.book.at} <strong>{format12Hour(formData.appointmentTime)}</strong> has been recorded.
                  </p>
                  <div role="note" style={{ background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '10px', padding: '0.85rem 1rem', margin: '1rem 0', fontSize: '0.88rem', color: '#334155', textAlign: 'left', lineHeight: 1.5 }}>
                    Online deposit payments are not currently active. No online payment has been charged or required at this stage.
                  </div>
                  <button type="button" className="btn outline" onClick={() => window.location.reload()}>{t.book.bookAnotherBtn}</button>
                </div>
              ) : paymentStatus === 'paid' ? (
                <div className="success-state">
                  <div className="success-icon">✓</div>
                  <h2>{t.book.allDoneTitle}</h2>
                  <p>{t.book.allDoneDescPrefix}<strong>GHS {DEPOSIT_AMOUNT}</strong>{t.book.allDoneDescSuffix}</p>
                  <div role="note" style={{ background: '#fef3c7', border: '1px solid #f59e0b', borderRadius: '10px', padding: '0.75rem 1rem', margin: '0.75rem 0', fontSize: '0.82rem', color: '#92400e', textAlign: 'left' }}>
                    <strong>Demo / Test Payment Only:</strong> This simulated deposit is not a genuine payment receipt. No real charge was processed.
                  </div>
                  <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '12px', padding: '1rem', margin: '1rem 0', textAlign: 'left' }}>
                    <p style={{ fontSize: '0.9rem', color: '#166534', marginBottom: '0.5rem' }}>{t.book.depositPaidLabel} <strong>GHS {DEPOSIT_AMOUNT}</strong></p>
                    <p style={{ fontSize: '0.9rem', color: '#166534' }}>{t.book.balanceDueLabel} <strong>GHS {BALANCE_AMOUNT}</strong></p>
                  </div>
                  <button type="button" className="btn outline" onClick={() => window.location.reload()}>{t.book.bookAnotherBtn}</button>
                </div>
              ) : (
                <div>
                  <div style={{ textAlign: 'center', marginBottom: '1.5rem' }}>
                    <div className="success-icon" style={{ background: '#fef9c3', color: '#854d0e' }}>💳</div>
                    <h2 style={{ marginBottom: '0.5rem' }}>{t.book.bookingReceivedTitle}</h2>
                    <p style={{ color: '#64748b', fontSize: '0.95rem' }}>{t.book.bookingReceivedSub}</p>
                  </div>

                  <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '1rem', marginBottom: '1.5rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                      <span style={{ color: '#64748b', fontSize: '0.9rem' }}>{t.book.consultationFee}</span>
                      <span style={{ fontWeight: 600 }}>GHS {CONSULTATION_FEE}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                      <span style={{ color: '#64748b', fontSize: '0.9rem' }}>{t.book.depositPayNow}</span>
                      <span style={{ fontWeight: 700, color: '#0f766e' }}>GHS {DEPOSIT_AMOUNT}</span>
                    </div>
                    <div style={{ borderTop: '1px solid #e2e8f0', paddingTop: '0.5rem', display: 'flex', justifyContent: 'space-between' }}>
                      <span style={{ color: '#64748b', fontSize: '0.9rem' }}>{t.book.balancePayArrival}</span>
                      <span style={{ fontWeight: 600 }}>GHS {BALANCE_AMOUNT}</span>
                    </div>
                  </div>

                  {paymentStatus === 'error' && (
                    <div role="alert" style={{ background: '#fee2e2', color: '#b91c1c', padding: '0.75rem 1rem', borderRadius: '8px', marginBottom: '1rem', fontSize: '0.9rem' }}>
                      {paymentError}
                    </div>
                  )}

                  <form onSubmit={handlePayment} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                    <div role="note" style={{ background: '#fef3c7', border: '1px solid #f59e0b', borderRadius: '8px', padding: '0.85rem', fontSize: '0.82rem', color: '#92400e', lineHeight: 1.5 }}>
                      <strong>DEMO / TEST PAYMENT ONLY — DO NOT ENTER REAL CARD DETAILS.</strong> {t.book.testModeNotice}
                    </div>
                    <div className="form-group">
                      <label htmlFor="pay-card-name">{t.book.cardholderName}</label>
                      <input id="pay-card-name" type="text" required placeholder="Test User" value={cardData.cardName} onChange={(e) => setCardData({ ...cardData, cardName: e.target.value })} />
                    </div>
                    <div className="form-group">
                      <label htmlFor="pay-card-number">{t.book.cardNumber}</label>
                      <input
                        id="pay-card-number"
                        type="text"
                        required
                        placeholder="1234 5678 9012 3456"
                        maxLength={19}
                        value={cardData.cardNumber}
                        onChange={(e) => {
                          const val = e.target.value.replace(/\D/g, '').slice(0, 16);
                          setCardData({ ...cardData, cardNumber: val.replace(/(.{4})/g, '$1 ').trim() });
                        }}
                      />
                    </div>
                    <div className="form-row">
                      <div className="form-group">
                        <label htmlFor="pay-expiry">{t.book.expiryDate}</label>
                        <input
                          id="pay-expiry"
                          type="text"
                          required
                          placeholder="MM/YY"
                          maxLength={5}
                          value={cardData.expiryDate}
                          onChange={(e) => {
                            const val = e.target.value.replace(/\D/g, '').slice(0, 4);
                            setCardData({ ...cardData, expiryDate: val.length > 2 ? `${val.slice(0, 2)}/${val.slice(2)}` : val });
                          }}
                        />
                      </div>
                      <div className="form-group">
                        <label htmlFor="pay-cvv">{t.book.cvv}</label>
                        <input
                          id="pay-cvv"
                          type="password"
                          required
                          placeholder="•••"
                          maxLength={3}
                          value={cardData.cvv}
                          onChange={(e) => setCardData({ ...cardData, cvv: e.target.value.replace(/\D/g, '').slice(0, 3) })}
                        />
                      </div>
                    </div>
                    <button type="submit" className="btn primary submit" disabled={paymentStatus === 'processing'}>
                      {paymentStatus === 'processing' ? t.book.processing : t.book.payDepositBtn}
                    </button>
                  </form>
                </div>
              )}
            </div>
          ) : (
            <>
              {/* Progress Bar */}
              <div className="progress-container" aria-label={`Booking step ${step} of 4`}>
                {[1, 2, 3, 4].map((num) => (
                  <div key={num} className={`progress-step ${step >= num ? 'active' : ''}`} aria-current={step === num ? 'step' : undefined}>
                    {num}
                  </div>
                ))}
              </div>

              {errorMessage && (
                <div role="alert" className="message error">
                  {errorMessage}
                </div>
              )}

              <form onSubmit={step === 4 ? handleSubmit : (e) => { e.preventDefault(); nextStep(); }}>
                {/* Step 1: Reason */}
                {step === 1 && (
                  <div className="step-content fade-in">
                    <h3>{t.book.step1Title}</h3>

                    <div className="form-group">
                      <span style={{ display: 'block', fontWeight: 500, marginBottom: '0.5rem', color: 'var(--text-primary)', fontSize: '0.95rem' }}>
                        {t.book.areYouNew}
                      </span>
                      <div className="radio-group" role="radiogroup" aria-label={t.book.areYouNew}>
                        <label className={`radio-card ${formData.patientStatus === 'new' ? 'selected' : ''}`}>
                          <input type="radio" name="patientStatus" value="new" checked={formData.patientStatus === 'new'} onChange={handleChange} />
                          <div>
                            <strong>{t.book.yes}</strong>
                            <span>{t.book.newPatientSub}</span>
                          </div>
                        </label>
                        <label className={`radio-card ${formData.patientStatus === 'returning' ? 'selected' : ''}`}>
                          <input type="radio" name="patientStatus" value="returning" checked={formData.patientStatus === 'returning'} onChange={handleChange} />
                          <div>
                            <strong>{t.book.no}</strong>
                            <span>{t.book.returningPatientSub}</span>
                          </div>
                        </label>
                      </div>
                    </div>

                    <div className="form-group">
                      <label htmlFor="appointmentDetails">{t.book.reasonLabel}</label>
                      <textarea
                        id="appointmentDetails"
                        name="appointmentDetails"
                        required
                        minLength={3}
                        maxLength={1000}
                        value={formData.appointmentDetails}
                        onChange={handleChange}
                        placeholder={t.book.reasonPlaceholder}
                        rows={3}
                      />
                    </div>

                    <div className="form-group">
                      <label htmlFor="insuranceType">{t.book.insuranceLabel}</label>
                      <select id="insuranceType" name="insuranceType" value={formData.insuranceType} onChange={handleChange}>
                        <option value="public">{t.book.insurancePublic}</option>
                        <option value="private">{t.book.insurancePrivate}</option>
                      </select>
                    </div>
                  </div>
                )}

                {/* Step 2: Date */}
                {step === 2 && (
                  <div className="step-content fade-in">
                    <h3>{t.book.step2Title}</h3>

                    <div className="form-group">
                      <label htmlFor="appointmentDate">{t.book.selectDateLabel}</label>
                      <input
                        type="date"
                        id="appointmentDate"
                        name="appointmentDate"
                        required
                        value={formData.appointmentDate}
                        onChange={(e) => {
                          setErrorMessage('');
                          setFormData((prev) => ({ ...prev, appointmentDate: e.target.value, appointmentTime: '' }));
                        }}
                        min={minDateBerlin}
                      />
                    </div>

                    {formData.appointmentDate ? (
                      <div className="form-group fade-in" style={{ marginTop: '2rem' }}>
                        <label>
                          {t.book.availableTimesLabel}{' '}
                          {checkingAvailability && (
                            <span style={{ color: '#0f766e', fontSize: '0.85rem', marginLeft: '0.5rem' }}>
                              {t.book.checkingCalendar}
                            </span>
                          )}
                        </label>

                        {availabilityError ? (
                          <div role="alert" style={{ background: '#fee2e2', border: '1px solid #fecaca', color: '#b91c1c', padding: '1rem', borderRadius: '10px', fontSize: '0.9rem' }}>
                            <p style={{ margin: '0 0 0.75rem 0' }}>{availabilityError}</p>
                            <button
                              type="button"
                              className="btn outline sm-btn"
                              onClick={() => { void fetchAvailability(formData.appointmentDate); }}
                            >
                              Retry Availability Check
                            </button>
                          </div>
                        ) : closedMessage ? (
                          <div role="status" style={{ background: '#fef9c3', border: '1px solid #fde68a', color: '#854d0e', padding: '1rem', borderRadius: '10px', fontSize: '0.9rem' }}>
                            {closedMessage}
                          </div>
                        ) : (
                          <>
                            <p className="hint-text">{t.book.slotsHint}</p>
                            <div className="time-slot-grid" style={{ opacity: checkingAvailability ? 0.5 : 1, transition: 'opacity 0.2s ease' }}>
                              {availableTimeSlots.map((slot) => (
                                <button
                                  key={slot.time}
                                  type="button"
                                  disabled={slot.booked || checkingAvailability || !availabilityVerified}
                                  aria-pressed={formData.appointmentTime === slot.time}
                                  className={`time-slot ${slot.booked ? 'booked' : ''} ${formData.appointmentTime === slot.time ? 'selected' : ''}`}
                                  onClick={() => handleTimeSelect(slot.time, slot.booked)}
                                >
                                  {format12Hour(slot.time)}
                                </button>
                              ))}
                            </div>
                          </>
                        )}
                      </div>
                    ) : (
                      <div style={{ marginTop: '2rem', padding: '2rem', textAlign: 'center', background: '#f8fafc', borderRadius: '10px', color: '#64748b' }}>
                        {t.book.selectDatePrompt}
                      </div>
                    )}
                  </div>
                )}

                {/* Step 3: Personal Details */}
                {step === 3 && (
                  <div className="step-content fade-in">
                    <h3>{t.book.step3Title}</h3>
                    <div className="form-row">
                      <div className="form-group">
                        <label htmlFor="firstName">{t.book.firstName}</label>
                        <input type="text" id="firstName" name="firstName" required maxLength={80} value={formData.firstName} onChange={handleChange} placeholder="John" />
                      </div>
                      <div className="form-group">
                        <label htmlFor="lastName">{t.book.lastName}</label>
                        <input type="text" id="lastName" name="lastName" required maxLength={80} value={formData.lastName} onChange={handleChange} placeholder="Doe" />
                      </div>
                    </div>

                    <div className="form-group">
                      <label htmlFor="dateOfBirth">{t.book.dob}</label>
                      <input type="date" id="dateOfBirth" name="dateOfBirth" required max={minDateBerlin} value={formData.dateOfBirth} onChange={handleChange} />
                    </div>

                    <div className="form-group">
                      <label htmlFor="phone">{t.book.phone}</label>
                      <input type="tel" id="phone" name="phone" required maxLength={30} value={formData.phone} onChange={handleChange} placeholder="+49 ..." />
                    </div>

                    <div className="form-group">
                      <label htmlFor="email">{t.book.email}</label>
                      <input type="email" id="email" name="email" required readOnly value={formData.email} style={{ background: '#f1f5f9', cursor: 'not-allowed' }} />
                    </div>

                    <div className="form-row">
                      <div className="form-group">
                        <label htmlFor="address">{t.book.addressOptional}</label>
                        <input type="text" id="address" name="address" maxLength={200} value={formData.address} onChange={handleChange} />
                      </div>
                      <div className="form-group">
                        <label htmlFor="city">{t.book.cityOptional}</label>
                        <input type="text" id="city" name="city" maxLength={100} value={formData.city} onChange={handleChange} />
                      </div>
                    </div>
                  </div>
                )}

                {/* Step 4: Review */}
                {step === 4 && (
                  <div className="step-content fade-in review-step">
                    <h3>{t.book.step4Title}</h3>

                    <div className="review-card">
                      <h4>{t.book.visitDetails}</h4>
                      <p><strong>{t.book.patientLabel}</strong> {formData.patientStatus === 'new' ? t.book.newStatus : t.book.returningStatus} / {formData.insuranceType === 'public' ? t.book.publicIns : t.book.privateIns}</p>
                      <p><strong>{t.book.reasonReview}</strong> {formData.appointmentDetails}</p>
                      <p>
                        <strong>{t.book.preferredSlot}</strong>{' '}
                        {new Date(`${formData.appointmentDate}T12:00:00Z`).toLocaleDateString(undefined, { timeZone: 'UTC' })}{' '}
                        {t.book.at} {format12Hour(formData.appointmentTime)}
                      </p>
                    </div>

                    <div className="review-card">
                      <h4>{t.book.personalInfo}</h4>
                      <p><strong>{t.book.nameReview}</strong> {formData.firstName} {formData.lastName}</p>
                      <p>
                        <strong>{t.book.dobReview}</strong>{' '}
                        {formData.dateOfBirth
                          ? new Date(`${formData.dateOfBirth}T12:00:00Z`).toLocaleDateString(undefined, { timeZone: 'UTC' })
                          : 'N/A'}
                      </p>
                      <p><strong>{t.book.contactReview}</strong> {formData.email} / {formData.phone}</p>
                      {(formData.address || formData.city) && (
                        <p><strong>{t.book.addressReview}</strong> {formData.address} {formData.city && `, ${formData.city}`}</p>
                      )}
                    </div>
                  </div>
                )}

                <div className="button-group">
                  {step > 1 && (
                    <button type="button" className="btn outline" onClick={prevStep} disabled={status === 'loading'}>
                      {t.common.back}
                    </button>
                  )}

                  {step < 4 ? (
                    <button
                      type="submit"
                      className="btn primary"
                      disabled={step === 2 && (checkingAvailability || !availabilityVerified || Boolean(availabilityError) || Boolean(closedMessage))}
                    >
                      {t.common.continue}
                    </button>
                  ) : (
                    <button type="submit" className="btn primary submit" disabled={status === 'loading'}>
                      {status === 'loading' ? t.book.submitting : t.book.confirmRequest}
                    </button>
                  )}
                </div>
              </form>
            </>
          )}
        </div>
      </div>

      <div className="right-col fade-in" style={{ animationDelay: '0.4s' }}>
        <div className="image-wrapper">
          <Image
            src="/albert-physio.png"
            alt="ACOOR Clinical Director"
            fill
            style={{ objectFit: 'cover', objectPosition: 'center top', borderRadius: '24px' }}
            priority
          />
        </div>
      </div>
    </main>
  );
}

export default function BookPage() {
  return (
    <Suspense
      fallback={
        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100vh', color: '#0f766e' }}>
          Loading booking portal...
        </div>
      }
    >
      <BookingContent />
    </Suspense>
  );
}
