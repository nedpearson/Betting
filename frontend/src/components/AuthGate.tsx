import React, {
  createContext, useCallback, useContext, useEffect, useRef, useState,
} from 'react';

export interface AuthUser {
  id: string;
  email: string;
  role: 'owner' | 'viewer';
}

interface AuthState {
  user: AuthUser | null;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState>({
  user: null,
  logout: async () => {},
});

export function useAuth(): AuthState {
  return useContext(AuthContext);
}

type Screen = 'login' | 'signup' | 'forgot' | 'reset';

async function postAction(payload: Record<string, unknown>): Promise<any> {
  const response = await fetch('/api/auth', {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Unable to complete the request');
  return data;
}

export function AuthGate({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [checking, setChecking] = useState(true);
  const [screen, setScreen] = useState<Screen>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isAdult, setIsAdult] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [google, setGoogle] = useState<'checking' | 'available' | 'unavailable'>('checking');
  const [recovery, setRecovery] = useState<{ access_token: string } | null>(null);
  const initialLinkHandled = useRef(false);

  const readSession = useCallback(async () => {
    try {
      const response = await fetch('/api/auth', { credentials: 'same-origin', cache: 'no-store' });
      if (response.ok) {
        const body = await response.json();
        setUser(body.user || null);
        setError('');
      } else {
        setUser(null);
        if (response.status === 503) setError('Sign-in is not configured yet. The site owner must connect a dedicated authentication provider.');
      }
    } catch {
      setUser(null);
      setError('Cannot reach the sign-in service. Check your connection.');
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    // Handle once even when StrictMode replays the effect. Never silently sign a
    // browser into an identity supplied in a URL, including a valid confirmation link.
    if (!initialLinkHandled.current) {
      initialLinkHandled.current = true;
      const url = new URL(window.location.href);
      if (url.searchParams.get('auth_error') === 'google' || url.searchParams.has('code')) {
        // Only the server callback exchanges Google codes. A code pasted into
        // the application URL must never establish a browser session.
        for (const key of ['auth_error', 'code', 'state', 'sb_flow_id']) url.searchParams.delete(key);
        window.history.replaceState(null, '', url.pathname + url.search + url.hash);
        setError('Google sign-in could not be verified or was cancelled. Try again, or use email and password.');
      }
      const params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
      const access_token = params.get('access_token');
      const refresh_token = params.get('refresh_token');
      const isEmailLink = params.has('access_token') || params.has('refresh_token') ||
        params.has('error') || params.has('error_description');
      if (isEmailLink) {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
        setUser(null);
        setChecking(false);
        if (params.has('error') || params.has('error_description')) {
          setError('This email link has expired or could not be verified. Request a new link or sign in.');
        } else if (!access_token || !refresh_token) {
          setError('This email link is incomplete. Request a new link or sign in.');
        } else if (access_token && refresh_token && params.get('type') === 'recovery') {
          setRecovery({ access_token });
          setScreen('reset');
        } else {
          setMessage('Sign in with your email and password to continue after confirming your email.');
        }
      } else {
        void readSession();
      }
    }

    const expired = () => {
      setUser(null); setRecovery(null); setPassword(''); setScreen('login');
      setError('Your session ended. Sign in again.');
    };
    window.addEventListener('boi:session-expired', expired);
    return () => {
      window.removeEventListener('boi:session-expired', expired);
    };
  }, [readSession]);

  useEffect(() => {
    if (checking || user || (screen !== 'login' && screen !== 'signup')) return;
    const controller = new AbortController();
    void fetch('/api/auth?action=providers', {
      credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
    }).then(async (response) => {
      const result = await response.json().catch(() => ({}));
      if (!controller.signal.aborted) {
        setGoogle(response.ok && result.google?.available === true ? 'available' : 'unavailable');
      }
    }).catch(() => {
      if (!controller.signal.aborted) setGoogle('unavailable');
    });
    return () => controller.abort();
  }, [checking, user, screen]);

  const logout = useCallback(async () => {
    try {
      await postAction({ action: 'logout' });
      setUser(null);
      setRecovery(null);
      setScreen('login');
      setPassword('');
      setMessage('Signed out.');
    } catch (err: any) {
      setError(err.message || 'Sign out failed');
    }
  }, []);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      if (screen === 'reset') {
        if (!recovery) throw new Error('Reset link is no longer available. Request another email.');
        const result = await postAction({ action: 'reset', ...recovery, email, password });
        setUser(null);
        setRecovery(null);
        setPassword('');
        setScreen('login');
        setMessage(result.message || 'Password updated. Sign in with your email and new password.');
      } else {
        const result = await postAction({ action: screen, email, password, is_adult: screen === 'signup' && isAdult });
        setPassword('');
        if (result.authenticated) {
          await readSession();
        } else {
          setMessage(result.message || 'Check your email for further instructions.');
          if (screen !== 'forgot') setScreen('login');
        }
      }
    } catch (err: any) {
      setError(err.message || 'Request failed');
    } finally {
      setBusy(false);
    }
  };

  const continueWithGoogle = async () => {
    if (busy || google !== 'available') return;
    setError('');
    setMessage('');
    if (!isAdult) {
      setError('Confirm that you are at least 18 years old to continue with Google.');
      return;
    }
    setBusy(true);
    try {
      const result = await postAction({ action: 'google-start', is_adult: true });
      const target = new URL(result.url);
      const localDevelopment = window.location.protocol === 'http:' &&
        ['localhost', '127.0.0.1'].includes(target.hostname) && target.protocol === 'http:';
      if ((!localDevelopment && target.protocol !== 'https:') || target.pathname !== '/auth/v1/authorize' ||
        target.searchParams.get('provider') !== 'google') throw new Error('Google sign-in is unavailable. Use email and password.');
      window.location.assign(target.toString());
    } catch (err: any) {
      setError(err.message || 'Google sign-in could not be started. Try again.');
      setBusy(false);
    }
  };

  if (checking) {
    return (
      <div className="min-h-screen bg-[#070b0e] text-white flex items-center justify-center p-6">
        <p role="status" className="text-sm text-zinc-300">Verifying your session…</p>
      </div>
    );
  }

  return (
    <AuthContext.Provider value={{ user, logout }}>
      {user ? children : (
        <main className="min-h-screen bg-[#070b0e] text-white flex items-center justify-center px-4 py-10">
          <div className="w-full max-w-md bg-[#10181c] border border-zinc-800 rounded-3xl shadow-2xl p-6 sm:p-9">
            <div className="flex items-center gap-3 mb-7">
              <span className="h-10 w-10 rounded-2xl bg-emerald-500/15 border border-emerald-400/40 flex items-center justify-center text-emerald-300 font-black">BI</span>
              <div>
                <h1 className="text-xl font-black tracking-tight">BETTING INTELLIGENCE OS</h1>
                <p className="text-xs text-zinc-400">Verified market research • Personal account access</p>
              </div>
            </div>
            <h2 className="text-2xl font-bold mb-2">
              {screen === 'signup' ? 'Create an account' : screen === 'forgot' ? 'Reset your password' :
                screen === 'reset' ? 'Choose a new password' : 'Welcome back'}
            </h2>
            <p className="text-sm text-zinc-400 mb-6">
              {screen === 'signup' ? 'Sign up to browse live prediction-market research.' :
                screen === 'forgot' ? 'We will email a reset link if your account exists.' :
                screen === 'reset' ? 'Confirm the email address this link was sent to and choose a new password. You will sign in afterward.' :
                'Sign in to access your private dashboard.'}
            </p>

            {message && <p role="status" className="mb-4 rounded-xl border border-emerald-700 bg-emerald-950/40 text-emerald-200 px-4 py-3 text-sm">{message}</p>}
            {error && <p role="alert" className="mb-4 rounded-xl border border-rose-700 bg-rose-950/40 text-rose-200 px-4 py-3 text-sm">{error}</p>}

            {(screen === 'login' || screen === 'signup') && (
              <div className="mb-5 space-y-3">
                <button type="button" onClick={continueWithGoogle} disabled={busy || google !== 'available'}
                  className="w-full rounded-xl bg-white hover:bg-zinc-100 text-zinc-950 font-bold py-3.5 text-base transition disabled:opacity-50">
                  Continue with Google
                </button>
                {google === 'available' ? (
                  <label className="flex gap-3 items-start text-sm text-zinc-300">
                    <input type="checkbox" checked={isAdult} onChange={(e) => setIsAdult(e.target.checked)}
                      className="mt-0.5 h-5 w-5 shrink-0 accent-emerald-400" />
                    <span>I confirm that I am at least 18 years old.</span>
                  </label>
                ) : (
                  <p className="text-xs text-zinc-400">{google === 'checking' ? 'Checking Google sign-in…' :
                    'Google sign-in is not available yet. Use email below.'}</p>
                )}
                <p className="text-center text-xs text-zinc-500 pt-2">or continue with email</p>
              </div>
            )}

            <form onSubmit={submit} className="space-y-4">
                <label className="block text-sm font-semibold text-zinc-200">
                  {screen === 'reset' ? 'Email address for this reset link' : 'Email address'}
                  <input name="email" type="email" autoComplete="email" required value={email}
                    onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com"
                    className="mt-2 w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3.5 text-base text-white focus:outline-none focus:ring-2 focus:ring-emerald-400" />
                </label>
              {screen !== 'forgot' && (
                <label className="block text-sm font-semibold text-zinc-200">
                  {screen === 'reset' ? 'New password' : 'Password'}
                  <input name="password" type="password" autoComplete={screen === 'login' ? 'current-password' : 'new-password'}
                    minLength={8} maxLength={128} required value={password}
                    onChange={(e) => setPassword(e.target.value)} placeholder="At least 8 characters"
                    className="mt-2 w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3.5 text-base text-white focus:outline-none focus:ring-2 focus:ring-emerald-400" />
                </label>
              )}
              {screen === 'signup' && google !== 'available' && (
                <label className="flex gap-3 items-start text-sm text-zinc-300">
                  <input type="checkbox" checked={isAdult} onChange={(e) => setIsAdult(e.target.checked)}
                    required className="mt-1 h-5 w-5 shrink-0 accent-emerald-400" />
                  <span>I confirm that I am at least 18 years old. This is a self-declaration, not identity verification.</span>
                </label>
              )}
              <button type="submit" disabled={busy}
                className="w-full rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-black py-4 text-base transition disabled:opacity-50">
                {busy ? 'Processing…' : screen === 'signup' ? 'Create account' : screen === 'forgot' ? 'Email reset link' :
                  screen === 'reset' ? 'Save new password' : 'Sign in'}
              </button>
            </form>

            <div className="mt-6 flex flex-wrap gap-3 items-center justify-between text-sm">
              {screen === 'login' ? (
                <>
                  <button type="button" onClick={() => { setScreen('signup'); setError(''); setMessage(''); }} className="text-emerald-300 underline underline-offset-4">Create an account</button>
                  <button type="button" onClick={() => { setScreen('forgot'); setError(''); setMessage(''); }} className="text-zinc-300 underline underline-offset-4">Forgot password?</button>
                </>
              ) : (
                <button type="button" onClick={() => { setScreen('login'); setRecovery(null); setPassword(''); setError(''); setMessage(''); }} className="text-emerald-300 underline underline-offset-4">Back to sign in</button>
              )}
            </div>
            <p className="mt-8 text-xs text-zinc-500 leading-relaxed">
              Market intelligence is informational and does not guarantee profits. Trading availability depends on applicable age, location and exchange requirements. Other members cannot access the site owner's Kalshi account.
            </p>
          </div>
        </main>
      )}
    </AuthContext.Provider>
  );
}
