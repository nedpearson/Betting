// Node 24. Run once per desired window: node scripts/quarter-paper.mjs capture FILE.jsonl
// Later use settle FILE.jsonl for final public results or report FILE.jsonl offline.
// Separate from hourly BTC and weather journals. Never reads accounts or places orders.
import {appendFileSync, existsSync, readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {featuredSeries, featuredSnapshot, normalizeContract} from '../api/_terminal.ts'
import {forecast} from './astra-backtest.mjs'
import {digest, iso, seal} from './live-evidence.mjs'
import {economics, simulate} from './quant-validation.mjs'

const period = 900000
const start = time => Math.floor(time / period) * period
const check = (ok, why) => { if (!ok) throw Error(why) }
const stamp = s => typeof s === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(s) ? Date.parse(s) : NaN
const identity = m => digest([m.event_ticker, m.ticker, stamp(m.open_time), stamp(m.close_time),
  m.floor_strike, m.strike_type, m.rules_primary, m.rules_secondary ?? null])

// The two baselines use exactly the same depth snapshot. Size weighting tilts
// the midpoint towards the ask when bid size dominates. Neither is validated.
export function lock(snapshot, at) {
  const {series, market:m, fetched_at} = snapshot
  const age = at - stamp(fetched_at)
  check(featuredSeries.includes(series) && m?.status === 'active' && !m.result && !m.settlement_ts &&
    age >= 0 && age < 5000 && stamp(fetched_at) >= start(at) &&
    stamp(m.open_time) === start(at) && stamp(m.close_time) === start(at) + period,
  'Stale or inactive window')
  check(m.quote_source === 'orderbook_fp' && m.event_ticker.startsWith(series+'-') && m.ticker.startsWith(m.event_ticker+'-') &&
    Number.isFinite(m.floor_strike) && m.strike_type === 'greater_or_equal' && m.rules_primary?.trim(),
  'Unsupported contract')
  const numbers = [m.yes_bid, m.yes_ask, m.no_bid, m.no_ask, m.yes_bid_size, m.yes_ask_size]
  check(numbers.every(s=>typeof s === 'string' && /^\d+(\.\d+)?$/.test(s) && Number.isFinite(Number(s))),
    'Missing depth')
  const [bid, ask, noBid, noAsk, buy, sell] = numbers.map(Number)
  check(numbers.slice(0,4).every(x=>/^0\.\d{1,4}$/.test(x)) &&
    bid > 0 && bid < ask && ask < 1 && buy > 0 && sell > 0 && Number.isFinite(buy+sell) &&
    Math.abs(bid+noAsk-1) < 1e-8 && Math.abs(ask+noBid-1) < 1e-8, 'Invalid depth')
  const market = (Math.round(10000*bid)+Math.round(10000*ask))/20000
  const weighted = bid + (ask-bid)*(buy/(buy+sell))
  // Match the board's highlight criteria. Keep all valid midpoint observations for scoring.
  const eligible = Math.min(buy,sell) >= 1 && Math.round((ask-bid)*10000) <= 300 && stamp(m.close_time)-at > 30000
  const favorite = !eligible ? null : bid > 0.5 ? 'yes' : noBid > 0.5 ? 'no' : null
  return {ticker:m.ticker, series, asOf:iso(at), close:m.close_time, rules:identity(m),
    yesBid:bid, yesAsk:ask, probs:{market,weighted}, sides:{market:favorite}}
}

export function settle(row, market, now) {
  if (market?.status !== 'finalized') return null
  const contract = normalizeContract(market)
  check(contract && identity({...contract,open_time:market.open_time}) === row.rules &&
    market.ticker === row.ticker && (market.series_ticker == null || market.series_ticker === row.series),
  'Settlement contract mismatch')
  const settled = stamp(market.settlement_ts)
  check(settled >= stamp(row.close) && settled <= now && ['yes','no'].includes(market.result),
    'Invalid settlement')
  const outcome = Number(market.result === 'yes')
  check(market.settlement_value_dollars === String(outcome)+'.0000', 'Settlement payout mismatch')
  return {ticker:row.ticker, rules:row.rules, settledAt:iso(settled), outcome}
}

function metrics(rows, key) {
  if (!rows.length) return null
  const p = r => r.probs[key]
  const bins = Object.groupBy(rows, r => Math.floor(p(r)*10))
  const error = Object.values(bins).reduce((e, bin) =>
    e + Math.abs(bin.reduce((sum,r)=>sum+p(r)-r.outcome,0)),0) / rows.length
  const {n,brier,logLoss} = forecast(rows,p)
  return {n,brier,logLoss,calibrationError:error}
}

export function replay(records, now=Date.now()) {
  const pending = new Map(), settled = [], seen = new Set()
  let previous = null, last = 0, latest = -1, attempts = 0
  for (const {hash,...record} of records) {
    const time = stamp(record.at)
    check(record.previous === previous && hash === digest(record) && time >= last && time <= now, 'Invalid journal')
    if (record.type === 'capture') {
      check(start(time) > latest && record.snapshots.length === featuredSeries.length, 'Duplicate or incomplete window')
      latest = start(time)
      for (const [i,s] of record.snapshots.entries()) {
        check(s.series === featuredSeries[i], 'Unexpected series')
        attempts++
        if (!s.market) continue
        const row = lock(s,time)
        check(!seen.has(row.ticker), 'Duplicate ticker')
        seen.add(row.ticker)
        pending.set(row.ticker,row)
      }
    } else {
      const row = pending.get(record.ticker)
      check(record.type === 'result' && row && record.rules === row.rules && [0,1].includes(record.outcome) &&
        stamp(record.settledAt) >= stamp(row.close) && stamp(record.settledAt) <= time, 'Unmatched result')
      pending.delete(record.ticker)
      settled.push({...row, outcome:record.outcome, available:record.at})
    }
    previous = hash
    last = time
  }
  const captured = settled.length + pending.size
  const report = {status:'PAPER ONLY', attempts, captured, missing:attempts-captured,
    coverage:attempts ? captured/attempts : null, settled:settled.length, pending:pending.size,
    midpoint:metrics(settled,'market'), sizeWeighted:metrics(settled,'weighted'),
    bySeries:Object.fromEntries(featuredSeries.map(series=>{
      const rows = settled.filter(r=>r.series === series)
      return [series,{settled:rows.length,midpoint:metrics(rows,'market'),sizeWeighted:metrics(rows,'weighted')}]
    })),
    favoritePaper:economics(settled.map(r=>simulate(r,'market')).filter(Boolean)),
    notes:['Coverage counts attempted series only. Exchange quote issuance time is unknown.',
      'Scores compare YES probabilities on the same finalized contracts. Calibration uses ten equal-width bins.',
      'Paper candidates need a majority bid above 50¢, both sizes at least one, spread at most 3¢ and more than 30 seconds left.',
      'Paper favorite uses one contract at ask with a 7% quadratic fee rounded up to cents and $0.005 assumed slippage. No fill or edge established.']}
  return {report,pending,latest}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode,file] = process.argv.slice(2)
  check(['capture','settle','report'].includes(mode) && file && (mode==='capture'||existsSync(file)),
    'Use capture, settle or report followed by the journal path')
  const raw = existsSync(file) ? readFileSync(file,'utf8') : ''
  check(!raw || raw.endsWith('\n'), 'Truncated journal')
  const records = raw ? raw.trimEnd().split('\n').map(line=>JSON.parse(line)) : []
  const {pending,latest} = replay(records)
  const count = records.length
  if (mode === 'capture') {
    const window = start(Date.now())
    check(window > latest, 'Already captured this window')
    const pages = await Promise.allSettled(featuredSeries.map(series=>featuredSnapshot(series)))
    const at = Date.now()
    check(start(at) === window, 'Request crossed window boundary')
    const snapshots = pages.map(({value},i)=>{
      try { lock(value,at); return value }
      catch { return {series:featuredSeries[i],market:null,error:value?.error||'No fresh two-sided book'} }
    })
    records.push(seal(records,{type:'capture',at:iso(at),snapshots}))
  } else if (mode === 'settle') {
    const labels = []
    for (const row of pending.values()) {
      if (stamp(row.close) > Date.now()) continue
      try {
        const response = await fetch('https://external-api.kalshi.com/trade-api/v2/markets/'+encodeURIComponent(row.ticker),
          {credentials:'omit',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(5000)})
        if (!response.ok) throw Error('HTTP '+response.status)
        const result = settle(row,(await response.json()).market,Date.now())
        if (result) labels.push(result)
      } catch (e) { console.error(row.ticker,e.message); process.exitCode = 1 }
    }
    // One availability time per settlement batch keeps drawdown independent of request order.
    const at = iso(Date.now())
    for (const result of labels) records.push(seal(records,{type:'result',at,...result}))
  }
  const {report} = replay(records)
  if (records.length > count) {
    check((existsSync(file) ? readFileSync(file,'utf8') : '') === raw,'Journal changed during run')
    appendFileSync(file,records.slice(count).map(r=>JSON.stringify(r)+'\n').join(''))
  }
  console.log(JSON.stringify(report,null,2))
}
