import { ExternalLink, RefreshCw } from 'lucide-react';
import type { Market } from '../types';
import { holdingDisplay, portfolioMoney, portfolioCount, portfolioTimestamp, portfolioNumber } from './portfolioDisplay';
import type { HoldingInput } from './portfolioDisplay';
import { HoldingLive } from './HoldingLive';
import { MapPin } from 'lucide-react';
import { weatherLocationLabel } from '../marketPresentation';
import { holdingClosed } from '../holdingMath';

export function PortfolioHeading({ onRefresh, onConnect, loading, connected, personal = false }: {
  onRefresh?: () => void; onConnect?: () => void; loading?: boolean; connected?: boolean; personal?: boolean;
}) {
  return (
    <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-5">
      <div>
        <h2 className="text-2xl font-semibold tracking-tight text-zinc-100 sm:text-3xl">My bets</h2>
        <p className="mt-1 text-sm text-zinc-400">{personal ? 'Your personal Kalshi holdings.' : 'Holdings, orders, and recent trades.'}</p>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
        <a href="https://kalshi.com/portfolio" target="_blank" rel="noopener noreferrer"
          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-emerald-400 px-3 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-300 sm:px-4">
          Open Kalshi <ExternalLink className="h-4 w-4" />
        </a>
        {onRefresh && <button onClick={onRefresh} disabled={loading} aria-label="Refresh your Kalshi portfolio"
          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-zinc-700 px-3 py-2.5 text-sm text-zinc-200 hover:bg-zinc-800 disabled:opacity-50 sm:px-3.5">
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </button>}
        {onConnect && <button onClick={onConnect} className="min-h-11 rounded-xl px-2 py-2 text-sm text-zinc-400 underline decoration-zinc-700 underline-offset-4 hover:text-zinc-100 sm:px-3">
          {connected ? 'Manage account' : personal ? 'Link My Kalshi' : 'Account settings'}
        </button>}
      </div>
    </header>
  );
}

export function PortfolioTotals({ cash, holdingsValue, equity, sourceTime, checkedAt }: {
  cash: unknown; holdingsValue: unknown; equity: unknown; sourceTime?: unknown; checkedAt?: unknown;
}) {
  return (
    <div>
      <dl className="grid grid-cols-3 gap-2 sm:gap-3">
        {[
          ['Cash available', 'Cash', cash, 'Available balance reported by Kalshi'],
          ['Holdings value', 'Holdings', holdingsValue, 'Reported value of your current positions'],
          ['Account total', 'Total', equity, 'Cash plus holdings value'],
        ].map(([label, shortLabel, value, note]) => (
          <div key={String(label)} className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/50 p-3 sm:rounded-2xl sm:p-5">
            <dt className="text-xs text-zinc-400 sm:text-sm"><span className="sm:hidden">{String(shortLabel)}</span><span className="hidden sm:inline">{String(label)}</span></dt>
            <dd className="mt-1 break-words text-base font-semibold leading-snug tabular-nums text-zinc-100 sm:mt-2 sm:text-2xl">{portfolioMoney(value)}</dd>
            <p className="mt-2 hidden text-xs leading-relaxed text-zinc-500 sm:block">{String(note)}</p>
          </div>
        ))}
      </dl>
      <details className="mt-2 text-xs leading-relaxed text-zinc-500">
        <summary className="min-h-9 cursor-pointer py-2 text-zinc-400 hover:text-zinc-100">Balance details and update times</summary>
        <p className="mt-1 sm:hidden">Cash is your available balance. Holdings is the reported value of your positions. Total is cash plus holdings.</p>
        <p className="mt-1">Balance source updated: {portfolioTimestamp(sourceTime)}. Checked: {portfolioTimestamp(checkedAt)}. Holdings value is not a guaranteed sale price.</p>
      </details>
    </div>
  );
}

export function PortfolioHoldings({ positions, markets = [], complete, verifiedAt }: {
  positions?: HoldingInput[]; markets?: Market[]; complete?: boolean; verifiedAt?: string;
}) {
  const visible = positions?.filter(position => portfolioNumber(position.contracts) !== 0);
  return (
    <section aria-labelledby="your-bets-heading" className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="your-bets-heading" className="text-lg font-semibold text-zinc-100">Current bets</h3>
        {visible && <span className="text-sm text-zinc-500">{visible.length} {visible.length === 1 ? 'holding' : 'holdings'} shown</span>}
      </div>
      {!visible ? <p className="rounded-2xl border border-zinc-800 p-6 text-sm text-zinc-400">Holdings are unavailable. Refresh or check your account on Kalshi.</p>
        : visible.length === 0 ? <div className="rounded-2xl border border-zinc-800 bg-zinc-900/30 px-5 py-8">
          <p className="font-medium text-zinc-200">No current bets returned by Kalshi.</p>
          <p className="mt-2 text-sm leading-relaxed text-zinc-400">Save bets to your watchlist while you compare them. Review and place any order on Kalshi.</p>
        </div>
        : <div className="grid gap-4 2xl:grid-cols-2">{visible.map((position, index) => {
          const bet = holdingDisplay(position, markets);
          const location = bet.ticker ? weatherLocationLabel(bet.ticker) : null;
          const closed = holdingClosed(bet.status, bet.closeTime?.toISOString());
          const settled = bet.status === 'settled' || bet.status === 'finalized';
          return (
            <article key={`${bet.ticker}-${index}`} className="min-w-0 rounded-2xl border border-zinc-800 bg-zinc-900/40 p-5 sm:p-6">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  {location && <p aria-label="Location" className="mb-1.5 inline-flex items-center gap-1.5 rounded-lg bg-sky-400/10 px-2 py-1 text-sm font-semibold text-sky-200"><MapPin className="h-4 w-4 shrink-0" />{location}</p>}
                  <h4 className="break-words text-base font-semibold leading-relaxed text-zinc-100">{bet.title}</h4>
                  {bet.subtitle && bet.subtitle !== bet.title && <p className="mt-1 text-sm text-zinc-400">Yes means: {bet.subtitle}</p>}
                  {bet.ticker && bet.title !== bet.ticker && <p className="mt-2 break-all text-xs text-zinc-500">{bet.ticker}</p>}
                </div>
                <span className="shrink-0 rounded-lg border border-emerald-400/20 bg-emerald-400/10 px-2.5 py-1.5 text-sm font-medium text-emerald-300">{bet.side ? `${bet.side} holding` : 'Side unavailable'}</span>
              </div>
              <dl className="mt-6 grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-3">
                <div><dt className="text-xs text-zinc-500">Contracts</dt><dd className="mt-1 text-lg font-medium tabular-nums text-zinc-100">{portfolioCount(bet.contracts)}</dd></div>
                <div><dt className="text-xs text-zinc-500">Paid (cost basis)</dt><dd className="mt-1 text-lg font-medium tabular-nums text-zinc-100">{portfolioMoney(bet.cost)}</dd></div>
                <div><dt className="text-xs text-zinc-500">Payout if {bet.side?.toLowerCase() || 'your side'} wins</dt><dd className="mt-1 text-lg font-medium tabular-nums text-emerald-300">{portfolioMoney(bet.payout)}</dd></div>
              </dl>
              {!closed && bet.ticker && <HoldingLive ticker={bet.ticker} side={bet.side as 'Yes' | 'No' | null} contracts={bet.contracts}
                cost={bet.cost} costExcludesFees={bet.costExcludesFees} payout={bet.payout} fees={bet.fees}
                realizedPnl={bet.realizedPnl} verifiedAt={verifiedAt} market={markets.find(m => m.ticker === bet.ticker)} />}
              <p className="mt-3 text-xs leading-relaxed text-zinc-500">{bet.costExcludesFees && 'Cost basis excludes fees. '}Payout assumes $1 per winning contract under the market rules.</p>
              {(bet.closeTime || closed || !location) && <div className="mt-5 border-t border-zinc-800 pt-4 text-sm text-zinc-400">
                <p>{closed ? 'Trading closed' : 'Trading closes'}: <span className="text-zinc-300">{portfolioTimestamp(bet.closeTime?.toISOString())}</span></p>
                {closed && !settled && <p className="mt-1 text-xs text-zinc-500">Awaiting the exchange outcome or settlement.</p>}
              </div>}
              <details className="mt-4 text-sm">
                <summary className="min-h-8 cursor-pointer text-zinc-400 hover:text-zinc-100">Value, fees, and update time</summary>
                <dl className="mt-3 space-y-2 text-xs">
                  {[
                    ...(bet.currentValue === null ? [] : [['Current position value', portfolioMoney(bet.currentValue)]]),
                    ...(bet.unrealizedPnl === null ? [] : [['Unrealized profit / loss', portfolioMoney(bet.unrealizedPnl)]]),
                    ['Realized profit / loss before fees', portfolioMoney(bet.realizedPnl)],
                    ['Fees paid in this market', portfolioMoney(bet.fees)],
                    ['Position source updated', portfolioTimestamp(bet.sourceTime)],
                  ].map(([label, value]) => <div key={label} className="flex flex-wrap justify-between gap-2"><dt className="text-zinc-500">{label}</dt><dd className="tabular-nums text-zinc-300">{value}</dd></div>)}
                </dl>
                {bet.currentValue === null && <p className="mt-3 text-xs leading-relaxed text-zinc-500">Kalshi did not report a current value for this position. Settlement estimates can differ from what you could sell for now.</p>}
                <p className="mt-3 text-xs leading-relaxed text-zinc-500">Realized results and fees can include earlier trades in this market.</p>
              </details>
            </article>
          );
        })}</div>}
      {complete === false && <p className="text-sm text-amber-300">More holdings may be available. Open Kalshi to review your complete account.</p>}
    </section>
  );
}
