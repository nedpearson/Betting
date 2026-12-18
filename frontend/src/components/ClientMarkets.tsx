import { useCallback, useEffect, useState } from 'react';
import { memberRequest } from '../membership';
import type { Market, Opportunity } from '../types';
import { MarketOverview } from './MarketOverview';

// Only the licensed market snapshot crosses this boundary. The account,
// research terminal, execution and private feed paths stay owner-only.
export default function ClientMarkets() {
  const [data,setData] = useState<{markets:Market[],opportunities:Opportunity[],likelyWinners:Opportunity[],tickers:string[]}>();
  const [revision,advance] = useState(0);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const refresh = useCallback(async () => {
    setBusy(true);
    try {
      const [m,w] = await Promise.all([
        memberRequest<{markets:Market[],opportunities:Opportunity[],likelyWinners:Opportunity[]}>('markets'),
        memberRequest<{tickers:string[]}>('watchlist'),
      ]);
      setData({...m,...w}); advance(v => v+1); setError('');
    } catch { setData(undefined); setError('Market data could not be verified.'); }
    finally { setBusy(false); }
  },[]);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => { if (!document.hidden) void refresh(); },30000);
    return () => clearInterval(timer);
  },[refresh]);
  return <>
    {error && <p role="alert" className="text-sm text-amber-200">{error}</p>}
    <MarketOverview refreshRevision={revision} likelyWinners={data?.likelyWinners ?? []} markets={data?.markets ?? []} opportunities={data?.opportunities ?? []}
      refreshing={busy} onRefresh={refresh} onWeather={undefined}
      watchlist={{isWatchlisted:t => !!data?.tickers.includes(t), watchlistLoading:busy,
        onToggleWatchlist:async ticker => {
          try {
            const {tickers} = await memberRequest<{tickers:string[]}>('watchlist',{ticker,save:!data?.tickers.includes(ticker)});
            setData(d => d && {...d,tickers});
          } catch { setError('Could not save this change.'); }
        }}} />
  </>;
}
