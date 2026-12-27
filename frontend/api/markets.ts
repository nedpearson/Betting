import { protect, identity, marketConsent, forbidden, replyError } from './_access.js';
import { weatherBridge } from './_weatheredge.js';
import { weatherOdds, rememberWeatherSeries } from './_weather_odds.js';
import { matchedCapture } from './_matched.js';
import { weatherExit, positionExit } from './_weather_exit.js';
import { exitReview } from './_exit_review.mjs';
import { astraReview } from './_astra.mjs';
import { review } from './_evidence_review.js';
import { discussion, discussionSearch } from './_discussion.js';
import { terminal } from './_terminal.js';
import { tryProxyToBackend } from './_backend.js';

interface CachedMarkets {
  ts: number;
  markets: any[];
}
let marketsCache: CachedMarkets | null = null;

function inferCategory(ticker: string, title?: string): string {
  const t = (ticker || '').toUpperCase();
  const tit = (title || '').toLowerCase();

  if (
    t.startsWith('KXHIGH') || 
    t.startsWith('KXLOW') || 
    t.startsWith('KXRAIN') || 
    t.startsWith('KXSNOW') || 
    t.startsWith('KXTEMP') ||
    tit.includes('temperature') ||
    tit.includes('weather') ||
    tit.includes('rain')
  ) {
    return 'Climate and Weather';
  }

  if (
    t.startsWith('KXBTC') || 
    t.startsWith('KXETH') || 
    t.startsWith('KXSOL') || 
    t.startsWith('KXXRP') || 
    t.startsWith('KXDOGE') || 
    t.includes('CRYPTO') ||
    tit.includes('bitcoin') ||
    tit.includes('ethereum')
  ) {
    return 'Crypto';
  }

  if (
    t.startsWith('KXNFL') || 
    t.startsWith('KXNBA') || 
    t.startsWith('KXMLB') || 
    t.startsWith('KXNHL') || 
    t.startsWith('KXNCAAF') || 
    t.startsWith('KXWNBA') || 
    t.startsWith('KXLIGA') ||
    tit.includes('nfl') ||
    tit.includes('nba') ||
    tit.includes('touchdown')
  ) {
    return 'Sports';
  }

  if (
    t.startsWith('KXFED') ||
    t.startsWith('KXCPI') ||
    t.startsWith('KXPAYROLLS') ||
    t.startsWith('KXINX') ||
    t.startsWith('KXGDP') ||
    t.startsWith('KX30Y') ||
    t.startsWith('KX2YR') ||
    t.startsWith('FED') || 
    t.startsWith('CPI') || 
    t.startsWith('INX') || 
    t.startsWith('JOB') || 
    t.startsWith('GDP') || 
    t.startsWith('RATE') ||
    tit.includes('federal reserve') ||
    tit.includes('interest rate') ||
    tit.includes('inflation') ||
    tit.includes('cpi') ||
    tit.includes('payroll') ||
    tit.includes('mortgage')
  ) {
    return 'Economics';
  }

  return 'General';
}

const TARGET_CHUNKS = [
  // Chunk 1: Climate & Weather Core Cities
  ['KXHIGHDEN', 'KXHIGHMIA', 'KXHIGHCHI', 'KXHIGHNY'],
  // Chunk 2: Digital Assets / Crypto
  ['KXBTC', 'KXETH', 'KXDOGE', 'KXXRP'],
  // Chunk 3: Major Sports (NFL, NBA, NHL, MLB)
  ['KXNFLGAME', 'KXNBAGAME', 'KXNHLGAME', 'KXMLBGAME'],
  // Chunk 4: Macroeconomics & Federal Reserve Rates
  ['KXFED', 'KXCPI', 'KXPAYROLLS', 'KXINX'],
  // Chunk 5: Secondary Weather & Macro Indicators
  ['KXHIGHAUS', 'KXHIGHLAX', 'KXGDP', 'KX30YMORTW']
];

export async function fetchLiveKalshiMarkets(): Promise<any[]> {
  const now = Date.now();
  const fetchedAt = new Date(now).toISOString();
  if (marketsCache && now - marketsCache.ts < 45000 && marketsCache.markets.length > 200) {
    return marketsCache.markets;
  }

  const allRawMarkets: any[] = [];
  const seenTickers = new Set<string>();

  // Fetch in controlled chunks of 4 series to stay strictly within Kalshi rate-limits
  for (const chunk of TARGET_CHUNKS) {
    const chunkResults = await Promise.all(
      chunk.map(async (series) => {
        try {
          const res = await fetch(
            `https://api.elections.kalshi.com/trade-api/v2/markets?series_ticker=${series}&status=open&limit=${series === 'KXBTC' ? 1000 : 30}`,
            { cache: 'no-store', signal: AbortSignal.timeout(4000) }
          );
          if (res.ok) {
            const json = await res.json();
            rememberWeatherSeries(series,json,now);
            return Array.isArray(json?.markets) ? json.markets : [];
          }
        } catch {
          return [];
        }
        return [];
      })
    );

    for (const list of chunkResults) {
      for (const m of list) {
        if (typeof m?.ticker === 'string' && m.ticker && !seenTickers.has(m.ticker)) {
          seenTickers.add(m.ticker);
          allRawMarkets.push(m);
        }
      }
    }
  }

  const formatted = allRawMarkets.map((m: any) => {
    const quote = (dollars: unknown, cents: unknown) => {
      if (typeof dollars === 'string' && /^\d+(\.\d+)?$/.test(dollars) && Number(dollars) >= 0 && Number(dollars) <= 1) return dollars;
      return typeof cents === 'number' && Number.isFinite(cents) && cents >= 0 && cents <= 100 ? (cents / 100).toFixed(4) : null;
    };
    const yesBid = quote(m.yes_bid_dollars, m.yes_bid);
    const yesAsk = quote(m.yes_ask_dollars, m.yes_ask);
    let spread: string | null = null;
    if (yesBid && yesAsk) {
      spread = (parseFloat(yesAsk) - parseFloat(yesBid)).toFixed(4);
    }

    const cat = inferCategory(m.ticker, m.title);

    return {
      ticker: m.ticker,
      title: m.title || m.ticker,
      yes_sub_title: m.yes_sub_title || null,
      category: cat,
      status: m.status || 'unknown',
      open_time: m.open_time || null,
      close_time: m.close_time || null,
      yes_bid: yesBid,
      yes_ask: yesAsk,
      no_bid: quote(m.no_bid_dollars, m.no_bid),
      no_ask: quote(m.no_ask_dollars, m.no_ask),
      event_ticker: typeof m.event_ticker === 'string' ? m.event_ticker : null,
      spread,
      volume_24h: typeof m.volume_24h_fp === 'string' ? m.volume_24h_fp : Number.isFinite(m.volume_24h) ? String(m.volume_24h) : null,
      open_interest: typeof m.open_interest_fp === 'string' ? m.open_interest_fp : Number.isFinite(m.open_interest) ? String(m.open_interest) : null,
      is_stale: false,
      // When this server pulled the quote from Kalshi. Kalshi's REST market list
      // does not report when each quote was issued, so this is a fetch time.
      fetched_at: fetchedAt,
    };
  });

  // A partial result may contain valid live contracts. Never mix it with older quotes.
  if (formatted.length) {
    marketsCache = { ts: now, markets: formatted };
    return formatted;
  }
  return (marketsCache?.markets ?? []).map(m => ({...m, is_stale: true}));
}

export default async function handler(req: any, res: any) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
  res.setHeader('Surrogate-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');

  try {
    protect(req,res);
    const {user} = await identity(req,res);
    if (user.role !== 'owner') {
      if (!marketConsent(user) || req.method !== 'GET') throw forbidden();
      if (req.query?.view==='weather_odds') return weatherOdds(req,res,false);
      if (req.query?.view==='contract' || req.query?.view==='station') return terminal(req,res);
      throw forbidden();
    }
  } catch (err) { return replyError(res,err); }

  if(req.query?.view==="weatheredge")return weatherBridge(req,res);
  if(req.query?.view==="weather_odds")return weatherOdds(req,res);
  if(req.query?.view==="position_exit")return positionExit(req,res);
  if(req.query?.view==="weather_exit")return weatherExit(req,res);
  if(req.query?.view==="exit_review")return exitReview(req,res);
  if(req.query?.view==="matched")return matchedCapture(req,res);
  if(req.query?.view==="astra")return astraReview(req,res);
  if(req.query?.view==="evidence_review")return review(req,res);
  if(req.query?.view==="discussion_search")return discussionSearch(req,res);
  if(req.query?.view==="discussion")return discussion(req,res);
  if(req.query?.view)return terminal(req,res);
  const category = req.query?.category;
  const ticker = req.query?.ticker;

  // 1. If ticker is requested, return deep Level-2 Order Book and Settlement drill-down
  if (ticker) {
    if (typeof ticker!=='string' || !/^[A-Z0-9_.-]{1,128}$/.test(ticker)) return res.status(400).json({error:'Invalid ticker'});
    try {
      const [mktRes, obRes] = await Promise.allSettled([
        fetch(`https://api.elections.kalshi.com/trade-api/v2/markets/${encodeURIComponent(ticker)}`, { cache: 'no-store', signal:AbortSignal.timeout(6000) }),
        fetch(`https://api.elections.kalshi.com/trade-api/v2/markets/${encodeURIComponent(ticker)}/orderbook?depth=50`, { cache: 'no-store', signal:AbortSignal.timeout(6000) }),
      ]);

      let marketData: any = {};
      let rawOb: any = {};

      if (mktRes.status === 'fulfilled' && mktRes.value.ok) {
        marketData = (await mktRes.value.json()).market || {};
      }

      if (obRes.status === 'fulfilled' && obRes.value.ok) {
        const obJson = await obRes.value.json();
        rawOb = obJson.orderbook_fp || obJson.orderbook || {};
      }

      if (marketData.ticker !== ticker) return res.status(502).json({error:'Contract could not be verified.'});
      const levels = (side:string) => {
        const fixed = rawOb[side+'_dollars'];
        const rows = fixed ?? rawOb[side];
        return !Array.isArray(rows) ? [] : rows.flatMap(row => {
          if (!Array.isArray(row) || row.length !== 2) return [];
          const [price,count] = row;
          if (!/^\d+(\.\d+)?$/.test(String(price)) || !/^\d+(\.\d+)?$/.test(String(count)) || !(Number(count)>0)) return [];
          const p = Number(price)/(fixed == null ? 100 : 1);
          return p>0 && p<1 ? [[p.toFixed(4),String(count)]] : [];
        });
      };
      const yesBids = levels('yes');
      const noBids = levels('no');
      const derivedYesAsks = noBids.map(([price, count]: [string, string]) => {
        const p = parseFloat(price);
        return [(1.0 - p).toFixed(4), count];
      }).sort((a: any, b: any) => parseFloat(a[0]) - parseFloat(b[0]));

      return res.status(200).json({
        ticker,
        title: marketData.title || ticker,
        category: marketData.category || inferCategory(ticker, marketData.title),
        market: marketData,
        orderbook: {
          yes_bids: yesBids,
          no_bids: noBids,
          yes_asks: derivedYesAsks,
        },
        volume_24h: marketData.volume_24h_fp ?? null,
        volume_total: marketData.volume_fp ?? null,
        open_interest: marketData.open_interest_fp ?? null,
        rules_primary: marketData.rules_primary || '',
        rules_secondary: marketData.rules_secondary || '',
        close_time: marketData.close_time || null,
        expiration_time: marketData.expiration_time || null,
        yes_bid: marketData.yes_bid_dollars || (marketData.yes_bid ? (marketData.yes_bid / 100).toFixed(2) : null),
        yes_ask: marketData.yes_ask_dollars || (marketData.yes_ask ? (marketData.yes_ask / 100).toFixed(2) : null),
      });
    } catch (err: any) {
      return res.status(500).json({ error: err.message });
    }
  }

  // 2. Try authoritative Python backend for category list
  const backendQuery = category ? `/api/markets?category=${encodeURIComponent(category)}` : '/api/markets';
  const backendRes = await tryProxyToBackend(backendQuery);
  if (backendRes.proxied && backendRes.data && backendRes.data.markets?.length > 0) {
    return res.status(200).json(backendRes.data);
  }

  // 3. Authoritative live multi-series Kalshi discovery
  try {
    let markets = await fetchLiveKalshiMarkets();

    if (category && category !== 'ALL') {
      const catLower = String(category).toLowerCase();
      markets = markets.filter((m: any) =>
        m.category && m.category.toLowerCase().includes(catLower)
      );
    }

    return res.status(200).json({
      count: markets.length,
      markets,
    });
  } catch (e: any) {
    console.error('Error in markets handler', e);
    return res.status(200).json({ count: 0, markets: [] });
  }
}
