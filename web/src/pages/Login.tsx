import { useState, type FormEvent } from 'react';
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
  if (e.code === 'CODE_INVALID' && typeof d.attempts_left === 'number') return `${e.message}. ${d.attempts_left} tries left.`;
  if (e.code === 'ACCOUNT_EXISTS') return 'This account already has a PIN. Sign in with it instead.';
  if (e.code === 'ADMIN_NOT_FOUND') {
    return 'There is no admin account with this email. Ask a Zamtel-Admin or ZRA-Admin of your institution to add you under Accounts → Add. Suppliers and buyers use the Smart-Factor app.';
  }
  return e.message;
}

const PIN = /^\d{4}$/;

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

  const go = (next: Mode) => {
    setError(null);
    setPin('');
    setPin2('');
    setCode('');
    setMode(next);
  };

  async function attempt(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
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
        if (pin !== pin2) {
          setError("The two PINs don't match.");
          return;
        }
        void attempt(() => auth.finishPinSetup(signupToken!, pin));
        break;
    }
  };

  const disabled =
    busy ||
    (mode === 'signin' && (!email.trim() || !PIN.test(pin))) ||
    (mode === 'setup-email' && !email.trim()) ||
    (mode === 'setup-code' && !/^\d{6}$/.test(code)) ||
    (mode === 'setup-pin' && (!PIN.test(pin) || !PIN.test(pin2)));

  return (
    <div className="login-page">
      <form className="login-card" onSubmit={submit} noValidate>
        <div className="login-brand">
          <span className="logo" aria-hidden>
            SF
          </span>
          <div>
            <b>Smart-Factor</b>
            <small>Zamtel-Admin · ZRA-Admin</small>
          </div>
        </div>

        {auth.notice && mode === 'signin' && <Banner kind="info">{auth.notice}</Banner>}

        {mode === 'signin' && (
          <>
            <h1>Sign in</h1>
            <label className="field">
              <span>Email</span>
              <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
            </label>
            <label className="field">
              <span>PIN</span>
              <input
                type="password"
                inputMode="numeric"
                autoComplete="current-password"
                maxLength={4}
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
              />
            </label>
          </>
        )}

        {mode === 'setup-email' && (
          <>
            <h1>Set your PIN</h1>
            <p className="sub">Admin accounts are created by the Smart-Factor team. The first time, we email you a code to set your PIN.</p>
            <label className="field">
              <span>Admin email</span>
              <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
            </label>
          </>
        )}

        {mode === 'setup-code' && (
          <>
            <h1>Check your email</h1>
            <p className="sub">
              Enter the 6-digit code we sent to <b>{email}</b>.
            </p>
            {devCode && (
              <Banner kind="warn">
                Development code: <b className="mono">{devCode}</b> (shown because <span className="mono">AUTH_DEV_CODES=true</span>)
              </Banner>
            )}
            <label className="field">
              <span>Code</span>
              <input
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                autoFocus
              />
            </label>
          </>
        )}

        {mode === 'setup-pin' && (
          <>
            <h1>Choose a PIN</h1>
            <p className="sub">4 digits. Avoid easy ones like 1234 or 0000.</p>
            <label className="field">
              <span>New PIN</span>
              <input
                type="password"
                inputMode="numeric"
                autoComplete="new-password"
                maxLength={4}
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                autoFocus
              />
            </label>
            <label className="field">
              <span>Enter it again</span>
              <input
                type="password"
                inputMode="numeric"
                autoComplete="new-password"
                maxLength={4}
                value={pin2}
                onChange={(e) => setPin2(e.target.value.replace(/\D/g, ''))}
              />
            </label>
          </>
        )}

        {error && <Banner kind="bad">{error}</Banner>}

        <button type="submit" className="btn wide" disabled={disabled}>
          {busy ? 'Please wait…' : mode === 'signin' ? 'Sign in' : mode === 'setup-email' ? 'Send code' : mode === 'setup-code' ? 'Continue' : 'Set PIN and sign in'}
        </button>

        {mode === 'signin' ? (
          <button type="button" className="link" onClick={() => go('setup-email')}>
            First time here? Set your PIN
          </button>
        ) : (
          <button type="button" className="link" onClick={() => go('signin')}>
            Back to sign in
          </button>
        )}

        <p className="fine">Suppliers and buyers use the Smart-Factor mobile app.</p>
      </form>
    </div>
  );
}
