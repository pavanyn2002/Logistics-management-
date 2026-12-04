import { useState } from 'react';
import { useAuth } from '../auth';
import { ApiError, api, errorMessage } from '../lib/api';
import { errorKey, mobile } from './booking';
import { BrandMark, CareFooter, LanguageSelect } from './Layout';
import { useBookT } from './strings';
import { TermsModal, useBookingTerms } from './Terms';
import type { Branding } from './types';

type Step = 'PHONE' | 'CODE' | 'TERMS';

/**
 * Sign-in by mobile OTP (PRD BKG-1). A number the platform has not seen needs the person's name and their acceptance
 * of the current terms; the server says so (`TERMS_REQUIRED`) without using up the code.
 */
export function BookLogin({ branding }: { branding: Branding | undefined }) {
  const { t, lang } = useBookT();
  const { signIn } = useAuth();
  const terms = useBookingTerms();
  const [step, setStep] = useState<Step>('PHONE');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  // The acceptance belongs to the terms shown, in the language shown, for the number typed: change any and the box is
  // empty again, so it is never ticked for the customer by an earlier choice (Dark Patterns Guidelines 2023).
  const termsShown = `${terms.data?.version ?? ''}|${lang}|${phone}`;
  const [acceptedFor, setAcceptedFor] = useState<string | null>(null);
  const accepted = acceptedFor === termsShown;
  const setAccepted = (yes: boolean) => setAcceptedFor(yes ? termsShown : null);
  const [showTerms, setShowTerms] = useState(false);
  const [devCode, setDevCode] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const say = (err: unknown) => {
    const key = errorKey(err);
    setProblem(key ? t(key) : errorMessage(err));
  };

  async function sendCode() {
    const number = mobile(phone);
    if (!number) return setProblem(t('errPhone'));
    setBusy(true);
    setProblem(null);
    try {
      const sent = await api.requestBookingOtp(number, lang);
      setDevCode(sent.devCode ?? null);
      setCode('');
      setStep('CODE');
    } catch (err) {
      say(err);
    } finally {
      setBusy(false);
    }
  }

  async function verify() {
    const number = mobile(phone);
    if (!number) return setProblem(t('errPhone'));
    if (!/^\d{6}$/.test(code.trim())) return setProblem(t('errCode'));
    if (step === 'TERMS') {
      if (name.trim().length < 2) return setProblem(t('errName'));
      if (!accepted || !terms.data) return setProblem(t('errTerms'));
    }
    setBusy(true);
    setProblem(null);
    try {
      const body = step === 'TERMS' && terms.data ? { phone: number, code: code.trim(), name: name.trim(), termsVersion: terms.data.version, language: lang } : { phone: number, code: code.trim(), language: lang };
      signIn(await api.verifyBookingOtp(body));
    } catch (err) {
      // A new number: ask for the name and the terms, then send the same code again.
      if (err instanceof ApiError && err.code === 'TERMS_REQUIRED') {
        setAccepted(false);
        setStep('TERMS');
      } else if (err instanceof ApiError && err.code === 'UNKNOWN_CONSENT_TEXT') {
        setAccepted(false);
        void terms.refetch();
        setProblem(errorMessage(err));
      } else say(err);
    } finally {
      setBusy(false);
    }
  }

  const closed = branding && !branding.bookingEnabled;
  return (
    <div className="dapp bapp" lang={lang}>
      <header className="dapp-top">
        <BrandMark branding={branding} />
        <LanguageSelect />
      </header>
      <main className="dapp-main">
        <section className="dcard book-login">
          <h1>{t('signInTitle')}</h1>
          {closed ? (
            <p className="notice notice-warn">{t('bookingClosed')}</p>
          ) : (
            <form
              noValidate
              className="stack-tight"
              onSubmit={(e) => {
                e.preventDefault();
                if (!busy) void (step === 'PHONE' ? sendCode() : verify());
              }}
            >
              <p className="muted">{t('signInSub')}</p>
              <label className="field">
                <span className="field-label">{t('mobileNumber')}</span>
                <input className="input input-big" type="tel" inputMode="tel" autoComplete="tel" value={phone} disabled={step !== 'PHONE'} onChange={(e) => setPhone(e.target.value)} data-testid="book-phone" />
              </label>
              {step !== 'PHONE' && (
                <label className="field">
                  <span className="field-label">{t('code')}</span>
                  <input className="input input-big" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} data-testid="book-code" />
                </label>
              )}
              {devCode && step !== 'PHONE' && (
                <p className="dev-code">
                  {t('devCode')}: <span className="mono" data-testid="book-dev-code">{devCode}</span>
                </p>
              )}
              {step === 'TERMS' && (
                <fieldset className="fieldset">
                  <legend>{t('newAccountTitle')}</legend>
                  <label className="field">
                    <span className="field-label">{t('yourName')}</span>
                    <input className="input input-big" autoComplete="name" maxLength={160} value={name} onChange={(e) => setName(e.target.value)} data-testid="book-name" />
                  </label>
                  {/* Nothing is ticked for the customer (Dark Patterns Guidelines 2023). */}
                  <label className="check">
                    <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} data-testid="book-accept-terms" />
                    <span>{t('acceptTerms')}</span>
                  </label>
                  <button type="button" className="linklike" onClick={() => setShowTerms(true)}>
                    {t('readTerms')}
                  </button>
                </fieldset>
              )}
              {problem && (
                <p className="text-error" role="alert">
                  {problem}
                </p>
              )}
              <button type="submit" className="btn btn-primary btn-big btn-block" disabled={busy} data-testid="book-submit">
                {step === 'PHONE' ? t('sendCode') : t('verify')}
              </button>
              {step !== 'PHONE' && (
                <div className="book-row">
                  <button type="button" className="linklike" onClick={() => { setStep('PHONE'); setProblem(null); }}>
                    {t('changeNumber')}
                  </button>
                  <button type="button" className="linklike" disabled={busy} onClick={() => void sendCode()}>
                    {t('resend')}
                  </button>
                </div>
              )}
            </form>
          )}
        </section>
        <CareFooter branding={branding} />
      </main>
      {showTerms && <TermsModal onClose={() => setShowTerms(false)} />}
    </div>
  );
}
