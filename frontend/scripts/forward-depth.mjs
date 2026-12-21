// Read-only top of book for the paper test. Kalshi publishes bids only.
const api = 'https://external-api.kalshi.com/trade-api/v2/markets/'
const maxAge = 5000

function opposingAsk(bids) {
  if (!Array.isArray(bids) || bids.length > 1) throw Error('Expected depth one')
  if (!bids.length) return null
  const level = bids[0]
  if (!Array.isArray(level) || level.length !== 2) throw Error('Invalid level')
  const [price, count] = level
  if (typeof price !== 'string' || !/^0\.\d{1,4}$/.test(price) || Number(price) <= 0 ||
      typeof count !== 'string' || !/^\d+(\.\d{1,2})?$/.test(count) || Number(count) <= 0 ||
      !Number.isSafeInteger(Math.round(Number(count) * 100))) throw Error('Invalid bid')
  const ticks = Math.round(Number(price) * 10000)
  return {ask:(10000 - ticks) / 10000, size:Number(count)}
}

export async function captureDepth(ticker) {
  if (typeof ticker !== 'string' || !/^[A-Z0-9]+-[A-Z0-9.-]+$/.test(ticker)) return null
  const start = Date.now()
  try {
    const response = await fetch(api + encodeURIComponent(ticker) + '/orderbook?depth=1', {
      cache:'no-store', credentials:'omit', redirect:'error', signal:AbortSignal.timeout(maxAge),
    })
    if (!response.ok) return null
    const {orderbook_fp:book,ticker:actual} = await response.json()
    if (actual != null && actual !== ticker) return null
    // This endpoint has no matching-engine timestamp. Bound the age of the
    // HTTP response and record when we actually received the complete book.
    const received = Date.now()
    const date = Date.parse(response.headers.get('date'))
    const age = response.headers.get('age')
    if (!Number.isFinite(date) || date > received + 2000 || received - date > maxAge ||
        received < start || received - start > maxAge || (age !== null && age !== '0')) return null
    const yes = opposingAsk(book.no_dollars)
    const no = opposingAsk(book.yes_dollars)
    if (yes && no && yes.ask + no.ask <= 1) return null
    return {observedAt:new Date(received).toISOString(), yes, no}
  } catch {
    return null
  }
}

// A displayed single-contract opportunity, never a guarantee of execution.
export function supportedFill(depth, side, price) {
  if (!['yes','no'].includes(side) || !Number.isFinite(price) || price <= 0 || price >= 1) return false
  const level = depth?.[side]
  // The simulated NO price may be computed as 1 - yesBid.
  return Number.isFinite(level?.size) && level.size >= 1 && Number.isFinite(level.ask) &&
    level.ask > 0 && level.ask < 1 && level.ask <= price + Number.EPSILON
}
