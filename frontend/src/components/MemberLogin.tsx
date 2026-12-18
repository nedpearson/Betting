import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, ArrowRight, BarChart3, Eye, EyeOff, LoaderCircle } from 'lucide-react';
import { memberRequest } from '../membership';

const screens = {
  login: { title: 'Sign in', submit: 'Sign in', description: '' },
  signup: {
    title: 'Create an account', submit: 'Create account',
    description: 'Verify your email first. An administrator will review your request for access.',
  },
  forgot: {
    title: 'Forgot your password?', submit: 'Email reset link',
    description: 'Enter your account email to request a reset link.',
  },
  reset: {
    title: 'Choose a new password', submit: 'Save new password',
    description: 'Enter the email address that received this link. You’ll sign in again after saving.',
  },
};
type Screen = keyof typeof screens;

const inputStyle = 'block min-h-12 w-full rounded-xl border border-zinc-700 bg-[#080d10] px-3.5 py-3 text-base text-white focus:border-emerald-300';
const linkStyle = 'min-h-11 cursor-pointer text-sm font-semibold text-emerald-300 hover:underline underline-offset-4';

export function MemberLogin({ onLogin, initialError = '' }: {
  onLogin: () => Promise<void>;
  initialError?: string;
}) {
  // The signup URL is a navigation shortcut only. It carries no identity or access rights.
  const [invited] = useState(() => !location.hash && new URLSearchParams(location.search).get('signup') === '1');
  const [screen, setScreen] = useState<Screen>(invited ? 'signup' : 'login');
  const [error, setError] = useState(initialError);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [visible, setVisible] = useState(false);
  const recovery = useRef('');
  const heading = useRef<HTMLHeadingElement>(null);
  const previous = useRef(screen);

  // Email links never sign the browser in. Only an explicit reset may use the
  // bearer token, and it stays out of form fields, links and persistent storage.
  useLayoutEffect(() => {
    const params = new URLSearchParams(location.hash.slice(1));
    if (!['access_token', 'refresh_token', 'error', 'error_code', 'error_description', 'type'].some(key => params.has(key))) return;
    history.replaceState(history.state, '', location.pathname + location.search);
    const token = params.get('access_token');
    const type = params.get('type');
    if (!token || params.getAll('access_token').length !== 1 || params.getAll('type').length !== 1 ||
        params.has('error') || params.has('error_code') || params.has('error_description')) {
      setError('This email link is incomplete or expired. Request a new link and try again.');
    } else if (type === 'recovery') {
      setError('');
      recovery.current = token;
      setScreen('reset');
    } else {
      setError('');
      setMessage('Sign in to continue after verifying your email.');
    }
  }, []);

  useLayoutEffect(() => {
    if (previous.current !== screen) heading.current?.focus();
    previous.current = screen;
  }, [screen]);

  function switchTo(next: Screen, notice = '') {
    if (invited && next === 'login') history.replaceState(history.state, '', location.pathname);
    recovery.current = '';
    setScreen(next);
    setVisible(false);
    setError('');
    setMessage(notice);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const value = (field: string) => String(fields.get(field) ?? '');
    const email = value('email').trim().toLowerCase();
    const password = value('password');
    setBusy(true);
    setError('');
    setMessage('');
    setVisible(false);
    try {
      if (screen === 'login') {
        await memberRequest('login', { identifier: value('identifier').trim(), password });
        form.reset();
        await onLogin();
        return;
      }
      const payload = screen === 'signup'
        ? { email, password, username: value('username').trim().toLowerCase(), adult: fields.has('adult') }
        : screen === 'reset'
          ? { email, password, access_token: recovery.current }
          : { email };
      const result = await memberRequest<{ message: string }>(screen, payload);
      form.reset();
      switchTo('login', result.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to complete the request. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  const { title, submit: action, description } = screens[screen];
  const signingIn = screen === 'login';

  return (
    <main className="grid min-h-dvh place-items-center bg-[#080c0e] px-4 py-6 text-zinc-100">
      <section aria-labelledby="login-heading" className="w-full min-w-0 max-w-[27rem] overflow-hidden rounded-3xl border border-zinc-800 bg-[#101619] shadow-2xl">
        <div className="relative flex items-center gap-3 overflow-hidden border-b border-emerald-200/10 bg-emerald-300/5 px-5 py-5 sm:px-8">
          <span className="grid size-10 place-items-center rounded-xl bg-emerald-400/15 text-emerald-300"><BarChart3 aria-hidden className="size-6" /></span>
          <span className="text-xl font-semibold tracking-tight">Betting <span className="ml-0.5 text-sm font-normal text-zinc-400">by BridgeBox</span></span>
          <svg aria-hidden className="absolute inset-y-0 right-0 h-full w-1/3 max-w-[calc(100%-14.75rem)] text-emerald-300" preserveAspectRatio="none" viewBox="0 0 144 80" fill="none" stroke="currentColor">
            <path opacity=".12" d="M12 80V0m24 80V0m24 80V0m24 80V0m24 80V0m24 80V0M0 20h144M0 40h144M0 60h144"/>
            <path opacity=".25" d="M0 55 20 47 32 58 57 37 72 46 99 31 114 46 144 18"/>
            <path opacity=".7" strokeWidth="1.7" d="M0 68 24 56 38 63 69 32 88 38 112 14 129 23 144 8"/>
            <circle cx="112" cy="14" r="3" fill="currentColor" />
          </svg>
        </div>
        <div className="px-5 pb-4 pt-6 sm:px-8 sm:pb-6 sm:pt-8">
          <h1 id="login-heading" ref={heading} tabIndex={-1} className="text-2xl font-semibold tracking-tight text-white focus:outline-none">{title}</h1>
          {description && <p className="mt-2 text-sm leading-relaxed text-zinc-300">{description}</p>}
          {invited && screen === 'signup' && <p className="mt-3 text-sm text-emerald-200">Choose a private password. If you received an invitation, use the email address it was sent to.</p>}
          {message && <p role="status" className="mt-4 rounded-xl border border-emerald-400/20 bg-emerald-400/10 p-3 text-sm text-emerald-200">{message}</p>}
          {error && <p role="alert" className="mt-4 rounded-xl border border-rose-400/20 bg-rose-400/10 p-3 text-sm text-rose-200">{error}</p>}
          <form key={screen} method="post" onSubmit={submit} aria-busy={busy} className="mt-5">
            <fieldset disabled={busy} className="min-w-0 space-y-4 text-sm font-medium">
              {screen === 'signup' && <div>
                <label htmlFor="member-username" className="mb-2 block">Username</label>
                <input id="member-username" name="username" type="text" autoComplete="username" autoCapitalize="none" spellCheck={false}
                  required minLength={3} maxLength={32} pattern="[a-zA-Z][a-zA-Z0-9_]{2,31}" aria-describedby="username-hint"
                  onChange={event => { event.currentTarget.value = event.currentTarget.value.toLowerCase(); }} className={inputStyle} />
                <p id="username-hint" className="mt-2 text-xs font-normal leading-relaxed text-zinc-400">Start with a letter. Use 3–32 letters, digits or underscores.</p>
              </div>}
              <div>
                <label htmlFor="member-identifier" className="mb-2 block">{signingIn ? 'Username or email' : 'Email address'}</label>
                <input id="member-identifier" name={signingIn ? 'identifier' : 'email'} type={signingIn ? 'text' : 'email'} required
                  autoComplete={signingIn ? 'username' : 'email'} autoCapitalize="none" spellCheck={false} maxLength={254} className={inputStyle} />
              </div>
              {screen !== 'forgot' && <div>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-x-2">
                  <label htmlFor="member-password">{screen === 'reset' ? 'New password' : 'Password'}</label>
                  {signingIn && <button type="button" className={linkStyle + ' -my-3'} onClick={() => switchTo('forgot')}>Forgot password?</button>}
                </div>
                <div className="relative">
                  <input id="member-password" name="password" required type={visible ? 'text' : 'password'}
                    autoComplete={signingIn ? 'current-password' : 'new-password'} minLength={signingIn ? 1 : 12} maxLength={128}
                    aria-describedby={signingIn ? undefined : 'password-hint'} className={inputStyle + ' pr-14'} />
                  <button type="button" aria-label={visible ? 'Hide password' : 'Show password'}
                    className="absolute inset-y-0 right-0 grid w-12 cursor-pointer place-items-center rounded-xl text-zinc-400 hover:text-white"
                    onClick={() => setVisible(!visible)}>{visible ? <EyeOff aria-hidden size={19} /> : <Eye aria-hidden size={19} />}</button>
                </div>
                {!signingIn && <p id="password-hint" className="mt-2 text-xs font-normal text-zinc-400">Use 12–128 characters.</p>}
              </div>}
              {screen === 'signup' && <label className="flex min-h-11 cursor-pointer items-center gap-3 font-normal">
                <input type="checkbox" name="adult" className="size-5 shrink-0 accent-emerald-400" required />
                I’m at least 18 years old.
              </label>}
              <button type="submit" className="mt-2 flex min-h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-emerald-300 p-3 text-base font-semibold text-zinc-950 hover:bg-emerald-200 disabled:cursor-wait disabled:opacity-60">
                {action}{busy ? <LoaderCircle className="animate-spin" size={18} aria-hidden /> : <ArrowRight size={18} aria-hidden />}
              </button>
            </fieldset>
          </form>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-x-2 border-t border-zinc-800 pt-3 text-sm text-zinc-400">
            {signingIn ? <>New to Betting? <button type="button" disabled={busy} className={linkStyle} onClick={() => switchTo('signup')}>Create an account</button></>
              : <button type="button" disabled={busy} className={linkStyle + ' flex items-center gap-2'} onClick={() => switchTo('login')}><ArrowLeft aria-hidden size={16} /> Back to sign in</button>}
          </div>
        </div>
      </section>
    </main>
  );
}
