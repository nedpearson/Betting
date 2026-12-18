import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { LogOut, Users } from 'lucide-react';
import { MemberLogin } from './components/MemberLogin';
import { bindActor, memberRequest, MembershipError, type Member } from './membership';

const Dashboard = lazy(() => import('./App'));
const Admin = lazy(async () => ({ default:(await import('./components/ClientAdmin')).ClientAdmin }));
const Portal = lazy(async () => ({ default:(await import('./components/ClientPortal')).ClientPortal }));
const ClientMarkets = lazy(() => import('./components/ClientMarkets'));
const checking = <div className="grid min-h-dvh place-items-center text-sm text-emerald-200" role="status">Opening Betting…</div>;
const emailReturn = () => /(?:^#|&)(access_token|refresh_token|error|error_code|error_description)=/.test(location.hash);

export default function MemberApp() {
  const [fromEmail] = useState(emailReturn);
  const [user,setUser] = useState<Member | null>(null);
  const [busy,setBusy] = useState(!fromEmail);
  const [admin,setAdmin] = useState(() => new URLSearchParams(location.search).get('admin') === '1');
  function showAdmin(open:boolean) {
    const url = new URL(location.href);
    if (open) url.searchParams.set('admin','1');
    else url.searchParams.delete('admin');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
    setAdmin(open);
  }
  const [error,setError] = useState('');
  const sequence = useRef(0);
  const clear = useCallback(() => {
    bindActor('');
    setUser(null);
    setAdmin(false);
  }, []);
  const reload = useCallback(async () => {
    const seq = ++sequence.current;
    try {
      const result = await memberRequest<{user:Member}>('session');
      if (seq !== sequence.current) return;
      if (!result?.user?.id || !['owner','client'].includes(result.user.role)) throw new Error();
      bindActor(result.user.id);
      if (result.user.role === 'owner' && new URLSearchParams(location.search).get('admin') === '1') setAdmin(true);
      setUser(result.user);
      setError('');
    } catch (err) {
      if (seq !== sequence.current) return;
      clear();
      const signedOut = err instanceof MembershipError && err.status === 401;
      setError(signedOut ? '' : 'Account verification is unavailable. Please try again.');
    } finally {
      if (seq === sequence.current) setBusy(false);
    }
  },[clear]);

  useEffect(() => { if (!fromEmail) void reload(); },[fromEmail,reload]);
  // An email opened in the same tab can change only the fragment. Re-enter
  // the same startup checks and clear the token in MemberLogin before paint.
  useEffect(() => {
    const onHash = () => { if (emailReturn()) location.reload(); };
    window.addEventListener('hashchange',onHash);
    return () => window.removeEventListener('hashchange',onHash);
  },[]);
  useEffect(() => {
    if (!user) return;
    const refresh = () => { if (!document.hidden) void reload(); };
    const timer = window.setInterval(refresh, 60000);
    const onPage = (e: PageTransitionEvent) => { if (e.persisted) location.reload(); };
    // A different tab may have signed out or switched identities.
    const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('boi-login');
    if (channel) channel.onmessage = () => location.reload();
    window.addEventListener('pageshow',onPage);
    window.addEventListener('boi:recheck',refresh);
    document.addEventListener('visibilitychange',refresh);
    return () => {
      clearInterval(timer);
      channel?.close();
      window.removeEventListener('pageshow',onPage);
      window.removeEventListener('boi:recheck',refresh);
      document.removeEventListener('visibilitychange',refresh);
    };
  },[user?.id,reload]);

  function notify() {
    if (typeof BroadcastChannel !== 'undefined') {
      const c = new BroadcastChannel('boi-login');
      c.postMessage('changed');
      c.close();
    }
  }
  async function logout() {
    ++sequence.current;
    try { await memberRequest('logout',{}); }
    catch { setError('Sign-out could not be confirmed. Close this browser and try again.'); return; }
    clear(); notify();
    setError('');
    window.history.replaceState(null,'','/');
  }
  if (busy) return checking;
  if (!user) return <MemberLogin initialError={error} onLogin={async () => {notify(); await reload();}} />;
  return <Suspense fallback={checking} key={user.id}>
    {error && <p role="alert" className="p-3 text-center text-sm text-rose-200">{error}</p>}
    {user.role === 'owner' ? <>
      <nav aria-label="Account administration" className="border-b border-white/5 bg-[#090e11]">
        <div className="mx-auto flex max-w-7xl items-center justify-end gap-4 px-4 text-xs text-zinc-300 sm:px-6">
          <span className="mr-auto truncate font-medium text-emerald-300">Admin <span className="ml-2 hidden text-zinc-400 sm:inline">{user.username}</span></span>
          {!admin && <button className="flex min-h-10 items-center gap-1.5 hover:text-emerald-300" onClick={() => showAdmin(true)}><Users size={15}/>Manage clients</button>}
          <button className="flex min-h-10 items-center gap-1.5 hover:text-white" onClick={logout}><LogOut size={14}/>Sign out</button>
        </div>
      </nav>
      {admin ? <Admin onClose={() => showAdmin(false)}/> : <Dashboard/>}
    </> : <Portal user={user} logout={logout} reload={reload}>
      {user.marketEnabled && user.status==='active' && user.acceptedVersion===user.feeVersion && <ClientMarkets/>}
    </Portal>}
  </Suspense>;
}
