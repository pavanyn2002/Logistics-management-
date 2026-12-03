import { useState } from 'react';
import { useAuth } from '../auth';
import { api } from '../lib/api';
import { RE, normalisePhone, phoneError } from '../lib/format';
import { storedLang } from '../lib/i18n';
import { Button, ErrorBanner, Notice, TextField, errs, useAction, useForm } from '../ui';

type Mode = 'staff' | 'phone';
const MODE_KEY = 'lms.loginMode';

function readMode(): Mode {
  try {
    return localStorage.getItem(MODE_KEY) === 'phone' ? 'phone' : 'staff';
  } catch {
    return 'staff';
  }
}

function StaffLogin() {
  const { signIn } = useAuth();
  const form = useForm({ email: '', password: '' }, (v) =>
    errs<typeof v>({
      email: !v.email.trim() ? 'Enter your email' : !RE.email.test(v.email.trim()) ? 'Enter a valid email address' : undefined,
      password: !v.password ? 'Enter your password' : undefined,
    }),
  );
  const login = useAction((v: { email: string; password: string }) => api.login(v.email.trim(), v.password), { onSuccess: signIn });
  return (
    <form onSubmit={form.submit(login.run)} noValidate className="stack">
      <TextField label="Email" type="email" autoComplete="username" inputMode="email" value={form.values.email} onChange={(e) => form.set('email', e.target.value)} error={form.errors.email} maxLength={200} autoFocus />
      <TextField label="Password" type="password" autoComplete="current-password" value={form.values.password} onChange={(e) => form.set('password', e.target.value)} error={form.errors.password} maxLength={200} />
      <ErrorBanner error={login.error} />
      <Button type="submit" className="btn btn-primary btn-block" pending={login.pending}>
        Sign in
      </Button>
    </form>
  );
}

function PhoneLogin() {
  const { signIn } = useAuth();
  const [phone, setPhone] = useState('');
  const [phoneTried, setPhoneTried] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [devCode, setDevCode] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [codeTried, setCodeTried] = useState(false);

  const request = useAction((p: string) => api.requestOtp(p, storedLang() ?? undefined), {
    onSuccess: (res) => {
      setSentTo(normalisePhone(phone));
      setDevCode(res.devCode ?? null);
      setCode('');
      setCodeTried(false);
    },
  });
  const verify = useAction((v: { phone: string; code: string }) => api.verifyOtp(v.phone, v.code), { onSuccess: signIn });

  const pErr = phoneError(phone);
  const cErr = RE.otp.test(code) ? undefined : 'Enter the 6-digit code';

  if (!sentTo) {
    return (
      <form
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setPhoneTried(true);
          const n = normalisePhone(phone);
          if (n) request.run(n);
        }}
      >
        <TextField label="Mobile number" type="tel" inputMode="numeric" autoComplete="tel-national" placeholder="10-digit mobile number" value={phone} onChange={(e) => setPhone(e.target.value)} error={phoneTried ? pErr : undefined} maxLength={15} autoFocus />
        <ErrorBanner error={request.error} />
        <Button type="submit" className="btn btn-primary btn-block btn-big" pending={request.pending}>
          Send code
        </Button>
        <p className="muted small">We will send a 6-digit code by SMS. It is valid for 5 minutes.</p>
      </form>
    );
  }
  return (
    <form
      className="stack"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setCodeTried(true);
        if (!cErr) verify.run({ phone: sentTo, code });
      }}
    >
      <p>
        If <strong>{sentTo}</strong> is registered, a code has been sent to it.
      </p>
      {devCode && (
        <Notice tone="warn">
          Development mode: the code is{' '}
          <strong className="dev-code" data-testid="dev-code">
            {devCode}
          </strong>
        </Notice>
      )}
      <TextField label="Login code" inputMode="numeric" autoComplete="one-time-code" placeholder="6 digits" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} error={codeTried ? cErr : undefined} maxLength={6} autoFocus />
      <ErrorBanner error={verify.error ?? request.error} />
      <Button type="submit" className="btn btn-primary btn-block btn-big" pending={verify.pending}>
        Verify and sign in
      </Button>
      <div className="row row-between">
        <button
          type="button"
          className="link"
          onClick={() => {
            setSentTo(null);
            setDevCode(null);
            verify.reset();
            request.reset();
          }}
        >
          Change number
        </button>
        <Button className="link" pending={request.pending} onClick={() => request.run(sentTo)}>
          Send again
        </Button>
      </div>
    </form>
  );
}

export function Login() {
  const { notice, clearNotice } = useAuth();
  const [mode, setModeState] = useState<Mode>(readMode);
  const setMode = (m: Mode) => {
    setModeState(m);
    clearNotice();
    try {
      localStorage.setItem(MODE_KEY, m);
    } catch {
      /* preference only */
    }
  };
  return (
    <main className="login">
      <div className="login-card">
        <div className="login-brand">
          <img src="/icon.svg" alt="" width="40" height="40" />
          <h1>Logistics</h1>
        </div>
        <div className="tabs" role="tablist" aria-label="Sign-in method">
          <button type="button" role="tab" aria-selected={mode === 'staff'} className={mode === 'staff' ? 'tab tab-active' : 'tab'} onClick={() => setMode('staff')}>
            Staff
          </button>
          <button type="button" role="tab" aria-selected={mode === 'phone'} className={mode === 'phone' ? 'tab tab-active' : 'tab'} onClick={() => setMode('phone')}>
            Driver / Supplier
          </button>
        </div>
        {notice && <Notice tone="warn">{notice}</Notice>}
        {mode === 'staff' ? <StaffLogin /> : <PhoneLogin />}
      </div>
    </main>
  );
}
