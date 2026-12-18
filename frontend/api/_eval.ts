/**
 * Authoritative Quantitative Opportunity & Evaluation Engine.
 *
 * Combines:
 * 1. Weather analysis is delegated to the private research workspace.
 * 2. Real-time digital asset spot feeds (Coinbase Exchange) and diffusion models
 * 3. Live Kalshi order books and quadratic taker fee schedules
 *
 * Experimental evaluation; model performance is not certified.
 */

export interface EvaluatedOpportunity {
  ticker: string;
  action: 'BUY_YES' | 'BUY_NO';
  category: 'STRONG_CANDIDATE' | 'CANDIDATE';
  entry_price: string;
  max_entry_price: string;
  estimated_probability: string;
  conservative_probability: string;
  market_probability: string | null;
  conservative_edge: string;
  net_roi: string;
  recommended_contracts: string;
  recommended_stake: string;
  max_loss: string;
  max_profit: string;
  model: string;
  evidence_summary: string;
}

export function calculateQuadraticTakerFee(contracts: number, price: number): number {
  if (price <= 0 || price >= 1 || contracts <= 0) return 0;
  const raw = 0.07 * contracts * price * (1.0 - price);
  return Math.ceil(raw * 100) / 100;
}

function normalCdf(x: number): number {
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const p = 0.3275911;

  const sign = x < 0 ? -1 : 1;
  const absX = Math.abs(x) / Math.sqrt(2.0);
  const t = 1.0 / (1.0 + p * absX);
  const erf = 1.0 - ((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t * Math.exp(-absX * absX);
  return 0.5 * (1.0 + sign * erf);
}

function wilsonLowerBound(p: number, n: number, z = 1.96): number {
  if (n === 0) return Math.max(0.001, p - 0.05);
  const denom = 1 + (z * z) / n;
  const center = p + (z * z) / (2 * n);
  const spread = z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n);
  return Math.max(0, (center - spread) / denom);
}

/** Shared by the live scanner and point-in-time KXBTC replays. Times in ms. */
export function evaluateBtcContract(
  m: { strike_type: string; floor_strike?: number | string; cap_strike?: number | string },
  spotPrice: number, now: number, closeTime: number, yesAsk: number,
) {
  const dailyVol = 0.035;
  const annualVol = dailyVol * Math.sqrt(365);
  const timeRemYears = Math.max(1 / (365 * 24 * 12), (closeTime - now) / (365 * 24 * 3600 * 1000));
  const volSqrtT = annualVol * Math.sqrt(timeRemYears);

  let pPoint = 0;
  const floor = parseFloat(String(m.floor_strike));
  const cap = parseFloat(String(m.cap_strike));
  const strikeType = m.strike_type;

  if (strikeType === 'greater' && !isNaN(floor) && floor > 0) {
    const d2 = (Math.log(spotPrice / floor) - 0.5 * annualVol * annualVol * timeRemYears) / Math.max(0.001, volSqrtT);
    pPoint = normalCdf(d2);
  } else if (strikeType === 'less' && !isNaN(cap) && cap > 0) {
    const d2 = (Math.log(spotPrice / cap) - 0.5 * annualVol * annualVol * timeRemYears) / Math.max(0.001, volSqrtT);
    pPoint = 1.0 - normalCdf(d2);
  } else if (strikeType === 'between' && !isNaN(floor) && !isNaN(cap)) {
    const d2Floor = (Math.log(spotPrice / floor) - 0.5 * annualVol * annualVol * timeRemYears) / Math.max(0.001, volSqrtT);
    const d2Cap = (Math.log(spotPrice / cap) - 0.5 * annualVol * annualVol * timeRemYears) / Math.max(0.001, volSqrtT);
    pPoint = Math.max(0, normalCdf(d2Floor) - normalCdf(d2Cap));
  }

  pPoint = Math.max(0.005, Math.min(0.995, pPoint));
  return evaluateBtcProbability(pPoint, yesAsk);
}

/** Legacy decision, cost and sizing rules shared by both forecast versions. */
export function evaluateBtcProbability(pPoint: number, yesAsk: number) {
  const pCons = Math.max(0.001, pPoint - 0.04);
  const takerFee = calculateQuadraticTakerFee(10, yesAsk) / 10;
  const edge = (pCons - yesAsk) - takerFee - 0.005;
  const roi = edge / yesAsk;

  if (yesAsk > 0 && yesAsk < 1 && edge >= 0.05 && roi >= 0.10) {
    const isStrong = edge >= 0.12 && roi >= 0.30;
    const b = (1.0 - yesAsk) / yesAsk;
    const q = 1.0 - pPoint;
    const kelly = Math.max(0.01, (pPoint * b - q) / b);
    const safeFraction = Math.min(0.05, kelly * 0.5);
    const recommendedStake = Math.max(2.0, Math.min(5.0, 100.0 * safeFraction));
    const recommendedContracts = Math.max(1, Math.floor(recommendedStake / yesAsk));
    return { pPoint, pCons, takerFee, edge, roi, isStrong, recommendedContracts };
  }
  return { pPoint, pCons, takerFee, edge, roi, isStrong: false, recommendedContracts: 0 };
}

type BtcMinutes = { spot: number; realizedVariance: number; ewmaVariance: number };
type BtcFeatures = BtcMinutes & { floor: number; cap: number; minutes: number };

/** Estimate daily variances using only the 60 completed one-minute candles at nowMs. */
export function btcMinuteFeatures(candles: unknown, nowMs: number): BtcMinutes | null {
  if (!Array.isArray(candles) || !Number.isFinite(nowMs)) return null;
  const end = Math.floor(nowMs / 60000) * 60;
  const byTime = new Map<number, number[]>();
  for (const row of candles) {
    if (!Array.isArray(row) || !Number.isInteger(row[0])) return null;
    const t = row[0];
    if (t < end - 3600 || t >= end) continue;
    const [, low, high, open, close, volume] = row;
    if (byTime.has(t) || t % 60 !== 0 ||
        ![low, high, open, close, volume].every(n => Number.isFinite(n) && n > 0) ||
        low > Math.min(open, close) || high < Math.max(open, close)) return null;
    byTime.set(t, row);
  }
  let spot = 0, realized = 0, ewma = 0, weight = 0;
  const decay = 2 ** (-1 / 15); // 15-minute half-life, normalized over the observed window
  for (let t = end - 3600; t < end; t += 60) {
    const bar = byTime.get(t);
    if (!bar) return null;
    const squared = Math.log(bar[4] / (spot || bar[3])) ** 2;
    realized += squared;
    ewma = decay * ewma + squared;
    weight = decay * weight + 1;
    spot = bar[4];
  }
  if (spot <= 10000 || !Number.isFinite(realized)) return null;
  return { spot, realizedVariance: 24 * realized, ewmaVariance: 1440 * ewma / weight };
}

// Equal weights on long-run prior, trailing realized variance and recent variation.
// Fixed in advance. No market quote or settlement value enters the raw forecast.
function btcDailyVariance(f: BtcMinutes) {
  return (0.035 ** 2 + f.realizedVariance + f.ewmaVariance) / 3;
}

export function btcRawProbability(f: BtcFeatures): number | null {
  const { spot, floor, cap, minutes, realizedVariance, ewmaVariance } = f;
  if (![spot, floor, cap, minutes, realizedVariance, ewmaVariance].every(Number.isFinite) ||
      spot <= 10000 || floor <= 0 || cap <= floor || minutes < 1 || minutes > 60 ||
      realizedVariance < 0 || ewmaVariance < 0) return null;
  // Approximate final-minute BRTI averaging by a lognormal with effective
  // Brownian variance time (T - 1) + 1/3. Coinbase remains a proxy for BRTI.
  const variance = btcDailyVariance(f) * (minutes - 2 / 3) / 1440;
  if (!Number.isFinite(variance)) return null;
  const above = (strike: number) =>
    normalCdf((Math.log(spot / strike) - 0.5 * variance) / Math.sqrt(variance));
  return Math.max(0.01, Math.min(0.99, above(floor) - above(cap)));
}

// Feed validation only. Replay and paper models take independently locked inputs.
function decimal(value: unknown) {
  const n = typeof value === 'string' && /^\d+(\.\d+)?$/.test(value) ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : NaN;
}

function utc(value: unknown) {
  return typeof value === 'string' && /(Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
}

// Research-only companion to the standard YES scan. Never feed this list to
// bestTrade, the order path or the paper journal. Require a quoted NO ask
// matching the opposite bid, then recheck both hurdles for one contract.
function researchWinner(ticker: string, pYes: number, yesBid: number, yesAsk: number, noAsk: number, spot: number): EvaluatedOpportunity | null {
  if (!(pYes >= 0 && pYes <= 1 && noAsk > 0 && noAsk < 1) ||
      noAsk !== Number((1 - yesBid).toFixed(4)) || Math.abs(noAsk + yesBid - 1) > 1e-8) return null;
  const side = pYes > 0.5 ? 'YES' : 'NO';
  const price = side === 'YES' ? yesAsk : noAsk;
  const chance = Number((side === 'YES' ? pYes : 1 - pYes).toFixed(4));
  const conservative = Number((chance - 0.04).toFixed(4));
  const fee = calculateQuadraticTakerFee(1, price);
  const cost = Number((price + fee + 0.005).toFixed(4));
  const edge = Number((conservative - cost).toFixed(4));
  const roi = edge / price;
  if (chance <= 0.5 || edge < 0.05 || roi < 0.10) return null;
  const cents = (d: number) => Number((d * 100).toFixed(2)) + '¢';
  return {
    ticker, action: side === 'YES' ? 'BUY_YES' : 'BUY_NO', category: 'CANDIDATE',
    entry_price: price.toFixed(4), max_entry_price: price.toFixed(4),
    estimated_probability: chance.toFixed(4), conservative_probability: conservative.toFixed(4),
    market_probability: price.toFixed(4), conservative_edge: edge.toFixed(4), net_roi: (roi * 100).toFixed(1) + '%',
    recommended_contracts: '0', recommended_stake: '0', max_loss: '0', max_profit: '0',
    model: side === 'YES' ? 'crypto_diffusion_v1_yes_research' : 'crypto_diffusion_v1_no_research',
    evidence_summary: `${side} · ${(chance * 100).toFixed(1)}% estimated win chance. Coinbase spot $${spot.toFixed(2)} is a proxy for the settlement index. The model assumes 3.5% daily volatility. One contract costs an estimated ${cents(cost)} including a ${cents(fee)} fee and 0.5¢ slippage. After reducing the forecast by 4 percentage points, the estimated edge is ${cents(edge)}. Research only.`,
  };
}

export async function evaluateLiveMarkets(): Promise<{
  bestTrade: EvaluatedOpportunity | null;
  opportunities: EvaluatedOpportunity[];
  likelyWinners?: EvaluatedOpportunity[];
  reason?: string;
}> {
  try {
    const candidates: EvaluatedOpportunity[] = [];
    const likelyWinners: EvaluatedOpportunity[] = [];

    const diagnostics: string[] = [];

    diagnostics.push("Weather research only: independent calibration not certified.");

    // 2. Evaluate Crypto Markets (BTC) against live Coinbase spot
    try {
      const [cbRes, btcMarketsRes] = await Promise.all([
        fetch('https://api.exchange.coinbase.com/products/BTC-USD/ticker', { cache: 'no-store', signal: AbortSignal.timeout(8000) }),
        fetch('https://api.elections.kalshi.com/trade-api/v2/markets?status=open&limit=1000&series_ticker=KXBTC', { cache: 'no-store', signal: AbortSignal.timeout(8000) }),
      ]);

      if (cbRes.ok && btcMarketsRes.ok) {
        const cbData = await cbRes.json();
        const btcData = await btcMarketsRes.json();
        const now = Date.now();
        const spotPrice = decimal(cbData.price);
        const age = now - utc(cbData.time);
        if (spotPrice > 10000 && age >= -5000 && age < 90_000 && Array.isArray(btcData.markets)) {
          // Kalshi sorts strikes downwards. Thirty entries can cover only the
          // far tail. Expand research coverage without expanding live execution.
          for (const [index,m] of btcData.markets.entries()) {
            if (!m || !/^KXBTC-[A-Z0-9]+-[A-Z0-9.]+$/.test(m.ticker) || !['active', 'open'].includes(m.status)) continue;
            const yesAsk = decimal(m.yes_ask_dollars);
            const yesBid = decimal(m.yes_bid_dollars);
            const closeTime = utc(m.close_time);
            if (!(yesBid > 0 && yesAsk > yesBid && yesAsk < 1 && closeTime > now)) continue;
            const floor = decimal(m.floor_strike), cap = decimal(m.cap_strike);
            if (!(m.strike_type === 'between' ? floor > 0 && cap > floor :
                  m.strike_type === 'greater' ? floor > 0 : m.strike_type === 'less' && cap > 0)) continue;
            const { pPoint, pCons, takerFee, edge, roi, isStrong, recommendedContracts } =
              evaluateBtcContract(m, spotPrice, now, closeTime, yesAsk);

            const winner = researchWinner(m.ticker, pPoint, yesBid, yesAsk, decimal(m.no_ask_dollars), spotPrice);
            if (winner && (winner.action==='BUY_NO' || index>=30)) likelyWinners.push(winner);

            if (index < 30 && recommendedContracts > 0) {
              const totalStake = (recommendedContracts * yesAsk).toFixed(2);
              const maxProfit = (recommendedContracts * (1.0 - yesAsk)).toFixed(2);

              candidates.push({
                ticker: m.ticker,
                action: 'BUY_YES',
                category: isStrong ? 'STRONG_CANDIDATE' : 'CANDIDATE',
                entry_price: yesAsk.toFixed(4),
                max_entry_price: (yesAsk + edge * 0.5).toFixed(4),
                estimated_probability: pPoint.toFixed(3),
                conservative_probability: pCons.toFixed(3),
                market_probability: yesAsk.toFixed(3),
                conservative_edge: edge.toFixed(3),
                net_roi: (roi * 100).toFixed(1) + '%',
                recommended_contracts: String(recommendedContracts),
                recommended_stake: totalStake,
                max_loss: totalStake,
                max_profit: maxProfit,
                model: 'crypto_diffusion_v1',
                evidence_summary: `Coinbase spot price ($${spotPrice.toLocaleString('en-US', { minimumFractionDigits: 2 })}) implies ${(pPoint * 100).toFixed(1)}% probability under lognormal geometric diffusion vs. Kalshi market ${(yesAsk * 100).toFixed(1)}%. After quadratic taker fee ($${takerFee.toFixed(3)}/contract) and slippage buffer, conservative edge is +$${edge.toFixed(3)}/contract (+${(roi * 100).toFixed(1)}% net ROI).`,
              });
            }
          }
        } else diagnostics.push('Bitcoin spot or market data is stale or unverified.');
      } else diagnostics.push('Bitcoin feeds unavailable.');
    } catch { diagnostics.push('Bitcoin feeds unavailable.'); }

    // Rank candidates by edge descending
    candidates.sort((a, b) => {
      const edgeA = parseFloat(a.conservative_edge) || 0;
      const edgeB = parseFloat(b.conservative_edge) || 0;
      return edgeB - edgeA;
    });

    if (candidates.length === 0) {
      return {
        bestTrade: null,
        opportunities: [],
        likelyWinners,
        reason: `Evaluated available non-weather contracts. No market currently clears conservative edge thresholds (+5.0¢ / contract, +10.0% net ROI) after quadratic taker fees and slippage. [${diagnostics.join('; ')}]`,
      };
    }

    return {
      bestTrade: candidates[0],
      opportunities: candidates,
      likelyWinners,
    };
  } catch (err: any) {
    return {
      bestTrade: null,
      opportunities: [],
      reason: `Live market evaluation error: ${err.message}`,
    };
  }
}
