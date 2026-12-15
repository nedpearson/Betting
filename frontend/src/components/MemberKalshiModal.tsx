import React, { useCallback, useEffect, useState } from 'react';
import { KeyRound, ShieldCheck, X, RefreshCw, ExternalLink, Trash2, LockKeyhole } from 'lucide-react';

type Status = { connected: boolean; status?: string; key_id?: string; error?: string };

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onChanged: () => void;
}

async function accountRequest(init?: RequestInit) {
  const response = await fetch('/api/auth?resource=kalshi', {
    credentials: 'same-origin', cache: 'no-store',
    ...init,
  });
  if (response.status === 401) window.dispatchEvent(new Event('boi:session-expired'));
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || 'Could not contact your Kalshi account');
  return payload;
}

export function MemberKalshiModal({ isOpen, onClose, onChanged }: Props) {
  const [status, setStatus] = useState<Status | null>(null);
  const [keyId, setKeyId] = useState('');
  const [privateKey, setPrivateKey] = useState('');
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    setStatus(null);
    try { setStatus(await accountRequest()); }
    catch (err: any) { setStatus(null); setError(err.message); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    if (isOpen) { void load(); }
    else { setKeyId(''); setPrivateKey(''); setError(''); setMessage(''); }
  }, [isOpen, load]);

  if (!isOpen) return null;

  async function connect(event: React.FormEvent) {
    event.preventDefault();
    if (loading) return;
    setLoading(true);
    setError('');
    setMessage('');
    try {
      const data = await accountRequest({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key_id: keyId.trim(), private_key: privateKey.trim() }),
      });
      setPrivateKey('');
      setKeyId('');
      setStatus({ connected: true, status: 'linked', key_id: data.key_id });
      setMessage('Your Kalshi account is linked for read-only balance and position views.');
      onChanged();
    } catch (err: any) {
      setError(err.message || 'Kalshi connection failed');
    } finally { setLoading(false); }
  }

  async function unlink() {
    if (!window.confirm('Disconnect your personal Kalshi account from Betting Intelligence OS?')) return;
    setLoading(true); setError(''); setMessage('');
    try {
      await accountRequest({ method: 'DELETE' });
      setStatus({ connected: false, status: 'unlinked' });
      setMessage('Your Kalshi account has been disconnected.');
      onChanged();
    } catch (err: any) { setError(err.message); }
    finally { setLoading(false); }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-md flex justify-center items-end sm:items-center p-0 sm:p-5">
      <section role="dialog" aria-modal="true" aria-label="My Kalshi account"
        className="w-full max-w-lg max-h-[95dvh] overflow-y-auto rounded-t-3xl sm:rounded-3xl border border-zinc-700 bg-[#10171b] text-white shadow-2xl p-5 sm:p-8">
        <div className="flex items-center justify-between gap-3 mb-5">
          <div className="flex items-center gap-2.5">
            <KeyRound className="w-6 h-6 text-emerald-400" aria-hidden />
            <h2 className="font-black text-xl">My Kalshi Account</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Close account settings"
            className="p-2 rounded-xl bg-zinc-800 hover:bg-zinc-700"><X className="w-5 h-5" /></button>
        </div>

        <p className="text-sm text-zinc-300 mb-4">
          Connect <strong>your own</strong> Kalshi account. Your account information, balances,
          positions, and API key are separate from the site owner's account.
        </p>
        <div className="rounded-xl bg-sky-950/35 border border-sky-700/40 p-3 text-sky-200 text-xs mb-5 flex gap-2">
          <ShieldCheck className="w-4 h-4 shrink-0" />
          <span>Only read-only portfolio viewing is enabled. Orders are not submitted from a shared member account.
            Market research may use the website's centrally funded services, subject to provider licensing.</span>
        </div>

        {error && <p role="alert" className="mb-4 rounded-xl border border-rose-700 bg-rose-950/40 p-3 text-rose-200 text-sm">{error}</p>}
        {message && <p role="status" className="mb-4 rounded-xl border border-emerald-700 bg-emerald-950/40 p-3 text-emerald-200 text-sm">{message}</p>}

        {status?.connected ? (
          <div className="space-y-4">
            <div className="rounded-2xl border border-emerald-600/40 bg-emerald-950/20 p-5">
              <p className="font-semibold text-emerald-300 flex items-center gap-2">
                <ShieldCheck className="w-5 h-5" /> Connected — read-only
              </p>
              <p className="text-sm text-zinc-300 mt-2 font-mono">Key ID: {status.key_id || 'Linked'}</p>
              <p className="text-xs text-zinc-400 mt-2">Your private key is encrypted on the server and is never displayed here.</p>
            </div>
            <button type="button" onClick={() => void load()} disabled={loading}
              className="w-full p-3 rounded-xl border border-zinc-600 hover:bg-zinc-800 flex items-center justify-center gap-2 disabled:opacity-50">
              <RefreshCw className="w-4 h-4" /> Refresh Connection
            </button>
            <button type="button" onClick={() => void unlink()} disabled={loading}
              className="w-full p-3 rounded-xl border border-rose-800 text-rose-300 hover:bg-rose-950/40 flex items-center justify-center gap-2 disabled:opacity-50">
              <Trash2 className="w-4 h-4" /> Disconnect My Kalshi Account
            </button>
          </div>
        ) : status?.connected === false ? (
          <form onSubmit={connect} className="space-y-5">
            <div className="rounded-xl border border-zinc-700 bg-zinc-900/50 p-3 text-xs text-zinc-300">
              <p className="font-semibold text-white mb-1">How to connect</p>
              <p>Create a new, <strong>read-only</strong> API key in your own Kalshi account.
                Copy its Key ID and download the private PEM key. Never use someone else's key.</p>
              <a href="https://kalshi.com/account/profile" target="_blank" rel="noopener noreferrer"
                className="mt-2 text-emerald-300 underline inline-flex gap-1 items-center">
                Kalshi API Key Settings <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>
            <label className="text-sm font-semibold block">
              Your Kalshi Key ID
              <input required autoComplete="off" maxLength={200} value={keyId} onChange={(e) => setKeyId(e.target.value)}
                placeholder="Paste your account's Key ID"
                className="w-full mt-2 bg-zinc-950 border border-zinc-700 p-3 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-400 text-base"/>
            </label>
            <label className="text-sm font-semibold block">
              Your private key (PEM format)
              <textarea required autoComplete="off" rows={5} maxLength={16000} value={privateKey} onChange={(e) => setPrivateKey(e.target.value)}
                placeholder="Paste your PRIVATE KEY PEM here"
                className="w-full mt-2 bg-zinc-950 border border-zinc-700 p-3 rounded-xl font-mono text-xs focus:outline-none focus:ring-2 focus:ring-emerald-400"/>
            </label>
            <p className="text-xs text-zinc-400 flex items-center gap-2">
              <LockKeyhole className="w-4 h-4 shrink-0" /> Kept encrypted on the server; never stored in this browser.
            </p>
            <button type="submit" disabled={loading}
              className="w-full py-4 rounded-xl bg-emerald-500 text-zinc-950 font-black hover:bg-emerald-400 disabled:opacity-50">
              {loading ? 'Verifying with Kalshi…' : 'Verify and Link My Kalshi Account'}
            </button>
          </form>
        ) : !loading && <button type="button" onClick={() => void load()}
          className="w-full p-3 rounded-xl border border-zinc-600 hover:bg-zinc-800">Retry account check</button>}
        {!status && loading && <p className="text-zinc-400 text-xs mt-3" role="status">Checking your personal account…</p>}
      </section>
    </div>
  );
}
