import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpRight, CheckCircle2, Inbox, MessagesSquare, Plus, RefreshCw, Send, ShieldCheck } from 'lucide-react';
import { memberRequest, type Ticket } from '../membership';

type Props = {
  clients?: { id: string; username: string; email: string }[];
  onClient?: (id: string) => void;
  onChange?: (tickets: Ticket[]) => void;
};

const card = 'min-w-0 rounded-2xl border border-zinc-800 bg-[#0c1114]';
const button = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-3 text-sm font-semibold enabled:cursor-pointer disabled:opacity-50';
const primary = button + ' bg-emerald-300 text-zinc-950 enabled:hover:bg-emerald-200';
const secondary = button + ' border border-zinc-700 text-zinc-200 enabled:hover:bg-zinc-800';
const field = 'block min-h-11 w-full min-w-0 rounded-xl border border-zinc-700 bg-[#080c0e] px-3 py-2 text-base text-white';
const time = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' });

export function MemberHelp({ clients, onClient, onChange }: Props) {
  const owner = clients !== undefined;
  const directory = new Map(clients?.map(c => [c.id, c]));
  const [tickets, setTickets] = useState<Ticket[] | null>(null);
  const [selection, setSelection] = useState('');
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [subject, setSubject] = useState('');
  // Keep drafts in memory and separate by request to prevent replying to the wrong person.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const sequence = useRef(0);
  const thread = useRef<HTMLOListElement>(null);
  const ticket = tickets?.find(t => t.id === selection);
  const client = ticket && directory.get(ticket.clientId);
  const creating = !owner && selection === 'new';
  const body = drafts[selection] ?? '';
  const needsReply = (t: Ticket) => t.status === 'open' && t.messages.at(-1)?.author === (owner ? 'client' : 'owner');
  const shown = (tickets ?? []).filter(t => {
    if (filter === 'reply' ? !needsReply(t) : filter !== 'all' && filter !== t.status) return false;
    const user = directory.get(t.clientId);
    return [t.subject, user?.username, user?.email].join(' ').toLowerCase().includes(search.trim().toLowerCase());
  });

  const load = useCallback(async () => {
    const request = ++sequence.current;
    setBusy(true);
    setError('');
    try {
      const result = await memberRequest<{ tickets: Ticket[] }>('tickets');
      if (request !== sequence.current) return;
      const rows = [...result.tickets].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
      setTickets(rows);
      onChange?.(rows);
    } catch {
      if (request === sequence.current) {
        setTickets(null);
        setError('Could not update the inbox. Refresh to check the latest messages.');
      }
    } finally {
      if (request === sequence.current) setBusy(false);
    }
  }, [onChange]);

  useEffect(() => {
    void load();
    return () => { sequence.current++; };
  }, [load]);

  useEffect(() => {
    if (thread.current) thread.current.scrollTop = thread.current.scrollHeight;
  }, [selection, ticket?.messages.length]);

  function select(id: string) {
    setSelection(id);
    setNotice('');
    setError('');
  }

  async function save(op: 'openTicket' | 'replyTicket' | 'ticketStatus') {
    if (busy || (op !== 'openTicket' && !ticket)) return;
    const request = ++sequence.current;
    const status = ticket?.status === 'open' ? 'resolved' : 'open';
    const data = op === 'ticketStatus' ? { id: selection, status }
      : op === 'replyTicket' ? { id: selection, body: body.trim() } : { subject: subject.trim(), body: body.trim() };
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await memberRequest(op, data);
    } catch (err) {
      if (request !== sequence.current) return;
      setError(err instanceof Error ? err.message : 'Could not confirm the update. Refresh before trying again.');
      setBusy(false);
      return;
    }
    if (request !== sequence.current) return;
    if (op !== 'ticketStatus') setDrafts(current => ({ ...current, [selection]: '' }));
    if (op === 'openTicket') {
      setSubject('');
      setSelection('');
      setFilter('all');
      setSearch('');
    }
    setNotice(op === 'openTicket' ? 'Request sent. Check here for replies from your administrator.'
      : op === 'replyTicket' ? 'Reply sent.' : status === 'open' ? 'Request reopened.' : 'Request resolved.');
    await load();
  }

  return <section aria-label="Support inbox" className="min-w-0 space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="flex items-center gap-2 text-lg font-semibold"><MessagesSquare className="text-emerald-300" size={20} />
          {owner ? 'Support inbox' : 'My support requests'}</h2>
        {tickets && <p className="mt-1 text-sm text-zinc-400">{tickets.filter(t => t.status === 'open').length} open · {tickets.filter(needsReply).length} awaiting your reply</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        <button aria-label="Refresh requests" className={secondary} onClick={() => void load()} disabled={busy}>
          <RefreshCw size={16} className={busy ? 'animate-spin' : ''} />
        </button>
        {!owner && !creating && <button className={primary} onClick={() => select('new')} disabled={busy || !tickets}>
          <Plus size={16} />New request</button>}
      </div>
    </div>
    {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
    {notice && <p role="status" className="text-sm text-emerald-300">{notice}</p>}
    {!tickets && busy && <p role="status" className="text-sm text-zinc-400">Loading requests…</p>}
    {tickets && <div className={'grid items-start gap-4 ' + (ticket || creating ? 'lg:grid-cols-[minmax(16rem,2fr)_minmax(0,3fr)]' : '')}>
      <div className={card + (ticket || creating ? ' hidden lg:block' : '')}>
        {!tickets.length ? <div className="mx-auto max-w-md px-5 py-10 text-center">
          <Inbox className="mx-auto mb-3 text-emerald-300" size={28} />
          <h3 className="font-semibold">No requests yet</h3>
          <p className="mt-2 text-sm leading-relaxed text-zinc-400">{owner
            ? 'Verified clients can use Get help while waiting for approval. Their messages will appear here for you to answer.'
            : 'Choose New request to ask about approval, commission terms or setting up your account. Replies appear here.'}</p>
        </div> : <>
          <div className="flex flex-wrap gap-2 p-3">
            <input type="search" autoComplete="off" aria-label="Search requests" placeholder={owner ? 'Subject, username or email' : 'Search by subject'}
              className={field + ' flex-[2_1_12rem]'} value={search} onChange={e => setSearch(e.target.value)} />
            <select aria-label="Filter requests" className={field + ' flex-[1_1_10rem]'} value={filter} onChange={e => setFilter(e.target.value)}>
              <option value="all">All requests</option><option value="reply">Needs reply</option>
              <option value="open">Open</option><option value="resolved">Resolved</option>
            </select>
          </div>
          {shown.length === 0 && <p className="p-5 text-sm text-zinc-400">No matching requests.</p>}
          <ul className="max-h-[32rem] overflow-y-auto">
            {shown.map(t => <li key={t.id}>
              <button disabled={busy} onClick={() => select(t.id)} aria-pressed={ticket?.id === t.id}
                className="block w-full cursor-pointer space-y-2 border-t border-zinc-800 p-4 text-left text-sm hover:bg-white/5 focus-visible:-outline-offset-2 aria-pressed:bg-emerald-300/5">
                <span className="flex flex-wrap items-center justify-between gap-2">
                  <span className="wrap-anywhere font-semibold">{t.subject}</span>
                  <span className={'text-xs ' + (needsReply(t) ? 'text-amber-200' : t.status === 'open' ? 'text-emerald-300' : 'text-zinc-400')}>
                    {needsReply(t) ? 'Needs reply' : t.status === 'open' ? 'Open' : 'Resolved'}</span>
                </span>
                <span className="block wrap-anywhere text-xs text-zinc-400">
                  {owner && (directory.get(t.clientId)?.username ?? 'Client') + ' · '}{time.format(new Date(t.updatedAt))}</span>
              </button>
            </li>)}
          </ul>
        </>}
      </div>
      {(ticket || creating) && <article className={card + ' space-y-4 p-4 sm:p-5'}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button className={button + ' text-zinc-300 hover:bg-zinc-800'} disabled={busy} onClick={() => select('')}><ArrowLeft size={16} />All requests</button>
          {ticket && owner && <button className={secondary} disabled={busy} onClick={() => void save('ticketStatus')}>
            <CheckCircle2 size={16} />{ticket.status === 'open' ? 'Resolve' : 'Reopen'}</button>}
        </div>
        <div>
          <h3 className="wrap-anywhere text-lg font-semibold">{ticket?.subject ?? 'New request'}</h3>
          {client && onClient && <button className="flex min-h-11 items-center gap-2 text-sm font-medium text-emerald-300 hover:underline"
            onClick={() => onClient(client.id)} disabled={busy}><span className="wrap-anywhere">{client.username} · View account</span><ArrowUpRight size={15} /></button>}
        </div>
        {ticket && <ol ref={thread} aria-label="Conversation" className="max-h-[26rem] space-y-4 overflow-y-auto border-y border-zinc-800 py-4">
          {ticket.messages.map((m, index) => {
            const mine = m.author === (owner ? 'owner' : 'client');
            return <li key={index} className={'w-fit max-w-[94%] rounded-xl p-3 text-sm ' + (mine ? 'ml-auto bg-emerald-300/10' : 'bg-zinc-800/70')}>
              <div className="flex flex-wrap items-center gap-x-2 text-xs">
                <strong className="wrap-anywhere">{mine ? 'You' : owner ? client?.username ?? 'Client' : 'Administrator'}</strong>
                <time dateTime={m.createdAt} className="text-zinc-400">{time.format(new Date(m.createdAt))}</time>
              </div>
              <p dir="auto" className="mt-2 wrap-anywhere whitespace-pre-wrap leading-relaxed">{m.body}</p>
            </li>;
          })}
        </ol>}
        {ticket?.status === 'resolved' ? <p className="text-sm text-zinc-400">Resolved.{!owner && ' Open a new request if you still need help.'}</p> :
          <form className="space-y-3" onSubmit={e => {
            e.preventDefault();
            if (body.trim() && (!creating || subject.trim())) void save(creating ? 'openTicket' : 'replyTicket');
          }}>
            {creating && <label className="block space-y-2 text-sm">Subject
              <input required className={field} autoComplete="off" maxLength={100} disabled={busy}
                value={subject} onChange={e => setSubject(e.target.value)} placeholder="What do you need help with?" /></label>}
            <label className="block space-y-2 text-sm">{creating ? 'Message' : 'Your reply'}
              <textarea required autoComplete="off" className={field + ' resize-y'} rows={4} maxLength={1500} disabled={busy} value={body}
                onChange={e => setDrafts({ ...drafts, [selection]: e.target.value })} /></label>
            <p className="flex gap-2 text-xs leading-relaxed text-zinc-400"><ShieldCheck size={16} className="shrink-0" />
              Never share passwords, login codes, API keys or payment details here.</p>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs tabular-nums text-zinc-400">{body.length} / 1500</span>
              <button type="submit" className={primary} disabled={busy || !body.trim() || (creating && !subject.trim())}>
                <Send size={15} />{creating ? 'Send request' : 'Send reply'}</button>
            </div>
          </form>}
      </article>}
    </div>}
  </section>;
}
