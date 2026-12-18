// Point-in-time cross-venue diagnostics only. This module cannot access outcomes,
// model recommendations, market identifiers or post-cutoff settlement prices.
const daily = 0.035
const iso = t => new Date(t * 1000).toISOString()
const signed = x => (x > 0 ? '+' : '') + x.toFixed(2)
const pct = x => (x * 100).toFixed(2) + '%'

export function minuteSources(asOf) {
  // Each API labels candles by START, inclusive. Omit the forming minute.
  return [
    'https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60&start=' +
      iso(asOf-3600) + '&end=' + iso(asOf-60),
    'https://www.bitstamp.net/api/v2/ohlc/btcusd/?step=60&limit=60&start=' +
      (asOf-3600) + '&end=' + (asOf-60),
  ]
}

export function btcDiagnostics({asOf, spot, floor, cap}, coinbase, bitstamp) {
  const cb = new Map(coinbase.map(b => [b[0], b]))
  const bs = new Map(bitstamp.data.ohlc.map(b => [Number(b.timestamp), b]))
  const hour = Array.from({length: 60}, (_, i) => cb.get(asOf - 3600 + i*60))
  if (hour.some(b => !b || !(b[3] > 0 && b[4] > 0 && b[5] > 0 &&
      Number.isFinite(b[3]) && Number.isFinite(b[4]))) || hour.at(-1)[4] !== spot) {
    throw Error('Missing, stale or inconsistent Coinbase minute bars at ' + iso(asOf))
  }

  const stamp = b => {
    const other = bs.get(b[0])
    return Number(other?.volume) > 0 && Number.isFinite(Number(other.close)) && Number(other.close) > 0
      ? Number(other.close) : null
  }
  const other = stamp(hour.at(-1))
  if (!other) throw Error('Missing active Bitstamp minute at ' + iso(asOf))
  const spreads = hour.filter(b => stamp(b) !== null).map(b => stamp(b) - b[4])
  const straddles = (spot < floor) !== (other < floor) || (spot > cap) !== (other > cap)
  const buffer = Math.min(Math.abs(spot-floor), Math.abs(spot-cap))
  const move = minutes => spot - hour.at(-minutes)[3]
  // Include the first bar's open, then 60 consecutive minute closes.
  const sumSq = hour.reduce((s,b,i) => s + Math.log(b[4] / (i ? hour[i-1][4] : b[3]))**2, 0)
  const realized = Math.sqrt(sumSq * 24)
  const ratio = realized / daily
  const regime = ratio >= 2 ? 'at least 2x' : ratio <= 0.5 ? 'at most 0.5x' : 'between 0.5x and 2x'
  // Local additive Brownian approximation. Final-minute mean variance in
  // minute units = four minutes before averaging + one third minute within it.
  const sigma = spot * daily / Math.sqrt(1440)
  return [
    `At the same completed minute, Coinbase closed at $${spot} and Bitstamp BTC/USD at $${other}. Bitstamp minus Coinbase: ${signed(other-spot)} USD. Opposite sides of a bracket boundary: ${straddles ? 'yes' : 'no'}. Coinbase is $${buffer.toFixed(2)} from its nearest boundary.`,
    `Across ${spreads.length} matched active minutes of the past hour, Bitstamp minus Coinbase ranged from ${signed(Math.min(...spreads))} to ${signed(Math.max(...spreads))} USD. These are exchange last trades within each minute, not synchronous ticks or measured BRTI basis.`,
    `Coinbase movements to the cutoff over 1, 5, 15 minutes (USD): ${signed(move(1))}, ${signed(move(5))}, ${signed(move(15))}. All candles complete.`,
    `Coinbase realized daily volatility ${pct(realized)} (square root of 24 times the sum of squared log returns over 60 completed minutes), ${ratio.toFixed(3)}x the 3.5% assumption (${regime}). A short historical estimate can be noisy.`,
    `Sensitivity only: under local Brownian diffusion at 3.5% daily volatility, five-minute terminal SD is $${(sigma*Math.sqrt(5)).toFixed(2)}. Continuous averaging in the final minute gives SD $${(sigma*Math.sqrt(4+1/3)).toFixed(2)} (4+1/3 effective variance minutes), holding the benchmark basis fixed.`,
  ]
}
