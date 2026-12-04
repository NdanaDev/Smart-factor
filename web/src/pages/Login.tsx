import { useState, type FormEvent, type InputHTMLAttributes, type ReactNode } from 'react';
import { ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { when } from '../lib/format';
import { Banner } from '../components/ui';

// Admin sign-in. Admin accounts are seeded and never sign up (roles-and-auth.md):
// they sign in with email + PIN, and the first time they set their PIN with an
// email code (auth API steps 1, 2 and 7).

type Mode = 'signin' | 'setup-email' | 'setup-code' | 'setup-pin';

function message(e: unknown): string {
  if (!(e instanceof ApiError)) return 'Something went wrong. Try again.';
  const d = e.details ?? {};
  if (e.code === 'ACCOUNT_LOCKED' && typeof d.locked_until === 'string') return `${e.message} (until ${when(d.locked_until)}).`;
  if (e.code === 'PIN_INVALID') return 'Email or PIN is incorrect.';
  if (e.code === 'ACCOUNT_EXISTS') return 'This account already has a PIN. Sign in with it instead.';
  if (e.code === 'ADMIN_NOT_FOUND') {
    return 'There is no admin account with this email. Ask a Zamtel-Admin or ZRA-Admin of your institution to add you under Accounts → Add. Suppliers and buyers use the Smart-Factor app.';
  }
  return e.message;
}

const BAD_CODE = 'That code is incorrect or has expired. Check your email and try again.';
const PIN = /^\d{4}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type FieldName = 'email' | 'code' | 'pin' | 'pin2';
type Errors = Partial<Record<FieldName, string>>;

function validate(mode: Mode, v: Record<FieldName, string>): Errors {
  const errors: Errors = {};
  if (mode === 'signin' || mode === 'setup-email') {
    if (!v.email.trim()) errors.email = 'Enter your email address.';
    else if (!EMAIL.test(v.email.trim())) errors.email = 'Enter a valid email, like name@example.com.';
  }
  if (mode === 'setup-code' && !/^\d{6}$/.test(v.code)) errors.code = 'Enter all 6 digits.';
  if (mode === 'signin' || mode === 'setup-pin') {
    if (!v.pin) errors.pin = 'Enter your PIN.';
    else if (!PIN.test(v.pin)) errors.pin = 'Your PIN is 4 digits.';
  }
  if (mode === 'setup-pin') {
    if (!v.pin2) errors.pin2 = 'Enter the PIN again.';
    else if (v.pin2 !== v.pin) errors.pin2 = "The two PINs don't match.";
  }
  return errors;
}

type FieldProps = InputHTMLAttributes<HTMLInputElement> & { name: FieldName; label: string; error?: string; children?: ReactNode };

function Field({ name, label, error, children, ...input }: FieldProps) {
  return (
    <div className="lf">
      <label htmlFor={name}>{label}</label>
      <div className="lf-box">
        <input id={name} name={name} aria-invalid={error ? true : undefined} aria-describedby={error ? `${name}-err` : undefined} {...input} />
        {children}
      </div>
      {error && (
        <p className="lf-err" id={`${name}-err`}>
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
            <circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" strokeWidth="1.6" />
            <path d="M8 4.5v4M8 11v.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
          {error}
        </p>
      )}
    </div>
  );
}

export function Login() {
  const auth = useAuth();
  const [mode, setMode] = useState<Mode>('signin');
  const [email, setEmail] = useState('');
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [code, setCode] = useState('');
  const [devCode, setDevCode] = useState<string | null>(null);
  const [signupToken, setSignupToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const [showPin, setShowPin] = useState(false);
  const [denied, setDenied] = useState(false); // a valid account that isn't an admin
  const [codeError, setCodeError] = useState<string | null>(null); // rejected by the API

  // Shown from the first submit on, then updated as the officer types.
  const errors: Errors = tried ? validate(mode, { email, code, pin, pin2 }) : {};
  if (codeError) errors.code = codeError;

  // Errors from the API clear as soon as the officer edits an input.
  const clearErrors = () => {
    setError(null);
    setDenied(false);
    setCodeError(null);
  };

  const go = (next: Mode) => {
    clearErrors();
    setPin('');
    setPin2('');
    setCode('');
    setTried(false);
    setShowPin(false);
    setMode(next);
  };

  async function attempt(fn: () => Promise<void>) {
    setBusy(true);
    clearErrors();
    try {
      await fn();
    } catch (e) {
      const rejected = e instanceof ApiError ? e.code : null;
      if (rejected === 'NOT_ADMIN') setDenied(true);
      else if (rejected === 'CODE_INVALID' || rejected === 'CODE_EXPIRED') setCodeError(BAD_CODE);
      else setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy || denied) return;
    setTried(true);
    const invalid = Object.keys(validate(mode, { email, code, pin, pin2 }))[0];
    if (invalid) {
      setError(null);
      (e.currentTarget as HTMLFormElement).querySelector<HTMLInputElement>(`#${invalid}`)?.focus();
      return;
    }
    switch (mode) {
      case 'signin':
        void attempt(() => auth.login(email, pin));
        break;
      case 'setup-email':
        void attempt(async () => {
          const res = await auth.startPinSetup(email);
          setDevCode(res.dev_code ?? null);
          go('setup-code');
        });
        break;
      case 'setup-code':
        void attempt(async () => {
          setSignupToken(await auth.verifyPinSetup(email, code));
          go('setup-pin');
        });
        break;
      case 'setup-pin':
        void attempt(() => auth.finishPinSetup(signupToken!, pin));
        break;
    }
  };

  const title = { signin: 'Sign in', 'setup-email': 'Set your PIN', 'setup-code': 'Check your email', 'setup-pin': 'Choose a PIN' }[mode];
  const action = { signin: 'Sign in', 'setup-email': 'Send code', 'setup-code': 'Continue', 'setup-pin': 'Set PIN and sign in' }[mode];
  const edit = (set: (v: string) => void) => (value: string) => {
    clearErrors();
    set(value);
  };
  const text = (set: (v: string) => void) => (e: { target: { value: string } }) => edit(set)(e.target.value);
  const digits = (set: (v: string) => void) => (e: { target: { value: string } }) => edit(set)(e.target.value.replace(/\D/g, ''));
  const differentEmail = () => {
    go('signin');
    setEmail('');
    document.getElementById('email')?.focus();
  };

  return (
    <div className="login-page">
      <main className="login-card">
        <header className="login-head">
          <div className="login-brand">
            <svg width="36" height="36" viewBox="0 0 36 36" aria-hidden>
              <rect width="36" height="36" rx="9" fill="#0B5D3B" />
              <path d="m10 18.5 5.5 5.5L26 13" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <div>
              <b>Smart-Factor</b>
              <small>For Zamtel and ZRA officers</small>
            </div>
          </div>
          <span className="login-sim" title="Simulated data from the mock ZRA, lender or Zamtel services">
            Simulation
          </span>
        </header>

        <div className="login-title">
          <h1>{title}</h1>
          {mode === 'signin' && <p>Use your officer email and PIN to continue.</p>}
          {mode === 'setup-email' && <p>Admin accounts are created by the Smart-Factor team. The first time, we email you a code to set your PIN.</p>}
          {mode === 'setup-code' && (
            <p>
              Enter the 6-digit code we sent to <strong>{email}</strong>.
            </p>
          )}
          {mode === 'setup-pin' && <p>4 digits. Avoid easy ones like 1234 or 0000.</p>}
        </div>

        <form className="login-form" onSubmit={submit} noValidate>
          {denied && (
            <div className="login-denied" role="alert">
              <span className="login-denied-icon" aria-hidden>
                <svg width="20" height="20" viewBox="0 0 20 20">
                  <path d="M10 2 3.5 4.5v5c0 4 2.700 6.8 6.500 8.5 3.800-1.700 6.500-4.500 6.500-8.500v-5Z" fill="none" stroke="currentColor" strokeWidth="1.600" strokeLinejoin="round" />
                  <path d="m7.5 7.5 5 5m0-5-5 5" stroke="currentColor" strokeWidth="1.600" strokeLinecap="round" />
                </svg>
              </span>
              <div>
                <h2>This account can't use the dashboard</h2>
                <p>The dashboard is for Zamtel-Admin and ZRA-Admin accounts. Suppliers and buyers use the Smart-Factor mobile app.</p>
                <button type="button" onClick={differentEmail}>
                  Use a different email
                </button>
              </div>
            </div>
          )}
          {error && <Banner kind="bad">{error}</Banner>}
          {auth.notice && mode === 'signin' && <Banner kind="info">{auth.notice}</Banner>}
          {mode === 'setup-code' && devCode && (
            <div className="login-dev">
              <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden>
                <path d="M9 2 1.5 15.5h15Z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
                <path d="M9 7v4m0 2v.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </svg>
              <div>
                <p className="login-dev-label">Development code · dev only</p>
                <div className="login-dev-row">
                  <code>{devCode}</code>
                  <button type="button" onClick={() => edit(setCode)(devCode)}>
                    Use this code
                  </button>
                </div>
                <p className="login-dev-note">Shown because AUTH_DEV_CODES=true</p>
              </div>
            </div>
          )}

          {(mode === 'signin' || mode === 'setup-email') && (
            <Field name="email" label="Email" type="email" autoComplete="username" placeholder="you@example.com" error={errors.email} value={email} onChange={text(setEmail)} autoFocus />
          )}

          {mode === 'signin' && (
            <Field
              name="pin"
              label="PIN"
              type={showPin ? 'text' : 'password'}
              inputMode="numeric"
              autoComplete="current-password"
              maxLength={4}
              className="has-toggle"
              error={errors.pin}
              value={pin}
              onChange={digits(setPin)}
            >
              <button type="button" className="lf-toggle" aria-pressed={showPin} aria-label={showPin ? 'Hide PIN' : 'Show PIN'} onClick={() => setShowPin(!showPin)}>
                {showPin ? 'Hide' : 'Show'}
              </button>
            </Field>
          )}

          {mode === 'setup-code' && (
            <Field key="code" name="code" label="Code" type="text" className="code" placeholder="000000" inputMode="numeric" autoComplete="one-time-code" maxLength={6} error={errors.code} value={code} onChange={digits(setCode)} autoFocus />
          )}

          {mode === 'setup-pin' && (
            <>
              <Field key="new-pin" name="pin" label="New PIN" type="password" inputMode="numeric" autoComplete="new-password" maxLength={4} error={errors.pin} value={pin} onChange={digits(setPin)} autoFocus />
              <Field name="pin2" label="Enter it again" type="password" inputMode="numeric" autoComplete="new-password" maxLength={4} error={errors.pin2} value={pin2} onChange={digits(setPin2)} />
            </>
          )}

          <button type="submit" className="login-submit" disabled={busy || denied}>
            {busy && <span className="login-spin" aria-hidden />}
            {busy ? (mode === 'signin' ? 'Signing in…' : 'Please wait…') : action}
          </button>

          <p className="login-alt">
            {mode === 'signin' ? (
              <>
                First time here?{' '}
                <button type="button" onClick={() => go('setup-email')}>
                  Set your PIN
                </button>
              </>
            ) : (
              <button type="button" onClick={() => go('signin')}>
                Back to sign in
              </button>
            )}
          </p>
        </form>

        <div className="login-info">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
            <circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path d="M8 7.5v4M8 4.5V5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
          <div>
            {!denied && <p>Suppliers and buyers use the Smart-Factor mobile app.</p>}
            <p>Synthetic data only. Nothing here is a real invoice, payment or tax record.</p>
          </div>
        </div>
      </main>
    </div>
  );
}
