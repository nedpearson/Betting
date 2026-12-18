import { useId, useState } from 'react';
import { Bell, ChevronDown, Copy } from 'lucide-react';
import { timestamp, utc } from './forwardScores';

const repository = 'https://github.com/nedpearson/Betting';
const receipts = 'https://raw.githubusercontent.com/nedpearson/Betting/paper-reports/forward/receipts.jsonl';
const link = 'font-medium text-emerald-200 underline underline-offset-2';
const action = 'flex min-h-11 items-center gap-2 rounded-lg border border-emerald-400/30 px-3 text-sm font-medium text-emerald-200 hover:bg-emerald-400/10';

function SetupCheck() {
  const [status, setStatus] = useState<string | null>('');
  async function check() {
    setStatus(null);
    try {
      const response = await fetch(receipts, {
        credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000),
      });
      const limit = 524288;
      if (!response.ok || Number(response.headers.get('content-length')) > limit) throw Error();
      const raw = await response.text();
      if (raw.length > limit || (raw && !raw.endsWith('\n'))) throw Error();
      const setup = raw.split('\n').filter(Boolean).map(line => JSON.parse(line)).find(r => r.key === 'setup');
      if (!setup) return setStatus('Waiting for the first setup receipt. Check again after the next workflow run.');
      const at = timestamp(setup.acceptedAt);
      if (!Number.isFinite(at) || at > Date.now() + 300_000) throw Error();
      setStatus(`ntfy accepted a setup message on ${utc(setup.acceptedAt)} UTC. Check your phone for delivery. This receipt cannot verify your current settings.`);
    } catch {
      setStatus('Couldn’t verify the setup receipt from GitHub. Try again later.');
    }
  }
  return <div className="space-y-1">
    <button type="button" className={action} disabled={status === null} onClick={check}>Check setup</button>
    <p role="status" className="text-xs text-zinc-300">{status ?? 'Checking GitHub…'}</p>
  </div>;
}

// The topic only exists in this open panel. Closing the panel unmounts the
// generator, including any copy feedback, without writing browser storage.
function Setup() {
  const [topic, setTopic] = useState('');
  const [feedback, setFeedback] = useState('');

  function generate() {
    const bytes = crypto.getRandomValues(new Uint8Array(20));
    setTopic(Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(''));
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(topic);
      setFeedback('Topic copied');
    } catch {
      setFeedback('Select the topic above and copy it manually.');
    }
  }

  return <div className="space-y-3 border-t border-zinc-800 p-3 text-sm leading-relaxed text-zinc-300">
    <p>Get alerts for Winner + value paper entries and results. Chat checks hourly as a backup. Already subscribed and receiving alerts? Skip setup.</p>
    <SetupCheck/>
    <ol className="list-decimal space-y-3 pl-5 marker:text-emerald-300">
      <li>Install the <strong className="text-white">ntfy</strong> phone app and allow notifications. Use the default server <code>ntfy.sh</code>.</li>
      <li>
        Already subscribed? Skip generation and use the existing topic from your phone in step 3.
        Otherwise, generate a topic here and subscribe to it in ntfy. Use 32–64 letters or digits.
        <p className="my-2 text-xs text-amber-200">Keep the name secret. Anyone with it can read or post alerts. Closing this panel clears the name from the page.</p>
        {topic ? <>
          <code className="block select-all break-all rounded-lg bg-black/40 p-2 font-mono text-sm text-white">{topic}</code>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button type="button" className={action} onClick={copy}><Copy className="size-4" aria-hidden="true"/>Copy topic</button>
            <span aria-live="polite" className="text-xs text-zinc-300">{feedback}</span>
          </div>
        </> : <button type="button" className={action} onClick={generate}>Generate topic</button>}
      </li>
      <li>
        <a className={link} href={repository + '/settings/secrets/actions/new'} target="_blank" rel="noopener noreferrer">Add a GitHub Actions secret</a>.
        {' '}Set <strong>Name</strong> to <code className="break-all text-white">PAPER_NTFY_TOPIC</code> and paste only the topic name into <strong>Secret</strong>. Select <strong>Add secret</strong>.
      </li>
    </ol>
    <p>The next workflow run sends a setup message. To test manually, open the{' '}
      <a className={link} href={repository + '/actions/workflows/paper-notifications.yml'} target="_blank" rel="noopener noreferrer">notification workflow</a>,
      {' '}choose <strong>Run workflow</strong>, select <strong>Send test notification</strong> and run it.</p>
  </div>;
}

export function PhoneAlerts({ initiallyOpen }: { initiallyOpen: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  const id = useId();
  return <div id="paper-phone" className="scroll-mt-24 rounded-xl border border-zinc-800 bg-zinc-900/40">
    <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}
      className="flex min-h-11 w-full items-center gap-2 px-3 text-sm font-medium text-zinc-200 hover:text-white">
      <Bell className="size-4 text-emerald-300" aria-hidden="true"/>Phone alerts
      <ChevronDown className={'ml-auto size-4 text-zinc-400' + (open ? ' rotate-180' : '')} aria-hidden="true"/>
    </button>
    <div id={id} hidden={!open}>{open && <Setup/>}</div>
  </div>;
}
