import { expect, test, type Page } from '@playwright/test'
import { privateOwnerFixture } from './private-owner-fixture'

test.use({ serviceWorkers: 'block' })

const event = 'KXHIGHMIA-26DEC21'
const asOf = '2026-12-21T17:06:00.000Z'
const close = '2026-12-22T04:59:00.000Z'
const middle = event + '-B78.5'
const brackets = [
  ['T74', '73° or below', 'less', null, 74],
  ['B74.5', '74° to 75°', 'between', 74, 75],
  ['B76.5', '76° to 77°', 'between', 76, 77],
  ['B78.5', '78° to 79°', 'between', 78, 79],
  ['B80.5', '80° to 81°', 'between', 80, 81],
  ['T81', '82° or above', 'greater', 81, null],
] as const

async function board(page: Page, conflict = false, skipTracked = false) {
  await privateOwnerFixture(page)
  await page.clock.setFixedTime(new Date(asOf))
  await page.route('https://weatheredge.bridgebox.ai/**', route => route.abort())
  const posts: string[] = []
  // Keep the middle quote identical in both cases. A conflict in a sibling
  // bracket must prevent the whole event from entering the shortlist.
  const estimates = conflict ? [.001, .004, .008, .53, .452, .005] : [.001, .004, .22, .60, .17, .005]
  const bids = conflict ? [0, 12, 36, 45, 3, 0] : [0, 1, 30, 45, 21, 0]
  const contracts = brackets.map(([suffix, label, strike_type, floor_strike, cap_strike], i) => {
    const bid = bids[i], ask = bid + (conflict && i === 4 ? 2 : 1)
    const model_yes = estimates[i], market_yes = (bid + ask) / 200
    return {
      ticker: event + '-' + suffix, label, strike_type, floor_strike, cap_strike, status: 'active', close_time: close,
      yes_bid: bid / 100, yes_ask: ask / 100, no_bid: (100 - ask) / 100, no_ask: (100 - bid) / 100,
      model_yes, market_yes, gap: model_yes - market_yes, conflict: conflict && i === 4,
      without_minutetemp_yes: i===3 ? .5 : undefined, pick: null, holdReason: 'Live weather probabilities have not been validated against enough out-of-sample settlements.',
    }
  })
  const markets = contracts.map(c => ({
    ticker: c.ticker, event_ticker: event, title: 'Miami high ' + c.label, yes_sub_title: c.label,
    strike_type: c.strike_type, floor_strike: c.floor_strike, cap_strike: c.cap_strike,
    category: 'Weather', status: c.status, is_stale: false, fetched_at: asOf, close_time: close,
    open_time: '2026-12-20T15:00:00.000Z', rules_primary: 'Daily high at Miami (CLIMIA) for Dec 21, 2026.',
    yes_bid: c.yes_bid.toFixed(4), yes_ask: c.yes_ask.toFixed(4), no_bid: c.no_bid.toFixed(4), no_ask: c.no_ask.toFixed(4),
    yes_bid_size: c.yes_bid ? '12.00' : '0.00', yes_ask_size: '20.00', spread: (c.yes_ask - c.yes_bid).toFixed(4),
  }))
  const models = ['ncep_nbm_conus', 'ecmwf_ifs025', 'icon_global'].map((id, i) =>
    ({ id, label: id, max: 77 + i, bias: 0, mae: 1.5, biasSource: 'measured' }))
  await page.route('**/api/markets**', route => {
    const request = route.request(), params = new URL(request.url()).searchParams
    const view = params.get('view')
    if (request.method() !== 'GET') {
      if (view !== 'weatheredge' || params.get('action') !== 'ticket') posts.push(request.url())
      return route.fulfill({ status: 403, json: {} })
    }
    if (view === 'weather_odds' && params.get('ticker') === event) return route.fulfill({ json: {
      minute_board:{high_f:75.5,markets},event, retrieved: asOf, quotes_fetched_at: asOf, contracts, validation: { status: 'research_only', reason: contracts[0].holdReason },
      city: { key: 'mia', name: 'Miami', station: 'KMIA' },
      climate_day: { date: '2026-12-21', start: '2026-12-21T05:00:00.000Z', end: '2026-12-22T05:00:00.000Z' },
      sources: { kalshi: true, minutetemp: true, nws_observations: true, nws_hourly: true, open_meteo: true },
      nws_coverage: { status: 'complete' },
      model: {
        over: false, hours_left: 11.9, readings: 'minuteTemp', models,
        current: { source: 'minuteTemp', time: '2026-12-21T17:03:00.000Z', f: conflict ? 78.8 : 75.2 },
        running_high: conflict ? { lo: 78, hi: 81, point: 79.5 } : { lo: 75, hi: 76, point: 75.5 },
        forecast: { models: models.length, mu: 78, sigma: 1.5, spread: 1 },
      },
    } })
    if (view === 'contract') return route.fulfill({ json: {
      contract: markets.find(m => m.ticker === params.get('ticker')), retrieved: asOf,
    } })
    if (view) return route.fulfill({ status: 503, json: {} })
    // Both one-sided tails arrive ahead of the more informative brackets.
    return route.fulfill({ json: { markets: skipTracked ? [] : [markets[5], markets[0], ...markets.slice(1, 5)] } })
  })
  await page.goto('/')
  const picks = page.getByRole('region', { name: 'Weather picks', exact: true })
  await expect(picks).toBeVisible()
  await expect(picks).toContainText(/No verified weather picks/i)
  return { picks, posts }
}

test('a clean weather bracket leads research, stays available in Weather and opens a neutral review', async ({ page }) => {
  const { picks, posts } = await board(page)
  await expect(picks).toContainText(/Research only/i)
  await expect(picks).toContainText('Miami')
  const gaps = picks.getByRole('region',{name:'Top MinuteTemp gaps'})
  const ranks = gaps.getByRole('listitem')
  await expect(ranks).toHaveCount(2)
  await expect(ranks.first()).toContainText('Lean YES')
  await expect(ranks.first()).toContainText('+11.5¢ net')
  await expect(ranks.first()).toContainText('MinuteTemp high so far 75.5°F')
  await expect(ranks.first()).toContainText('+10.0 pts')
  await expect(ranks.last()).toContainText('Lean NO')
  await expect(ranks.last()).toContainText('78% model chance for NO vs 70¢ ask')
  await expect(gaps).toContainText('outcomes are linked')
  const review = ranks.first().getByRole('button', { name: /Review/i })
  await expect(review).toBeVisible()
  await page.getByRole('button', { name: 'Weather', exact: true }).click()
  await expect(page.getByText('Daily high forecasts · Four cities', { exact: true })).toBeVisible()
  await expect(review).toBeVisible()
  const cards = page.getByRole('article', { name: /^Miami high / })
  await expect(cards).toHaveCount(6)
  await expect(cards.first()).toHaveAttribute('aria-label', 'Miami high 78° to 79°')
  await expect(page.getByRole('button', { name: /Likely winners only/ })).toContainText('0')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
  await review.click()
  const contract = page.getByRole('region', { name: 'Contract review', exact: true })
  await expect(contract).toContainText(middle)
  await expect(contract.getByRole('button', { pressed: true })).toHaveCount(0)
  const destination = new URL((await contract.getByRole('link', { name: /Kalshi/ }).getAttribute('href'))!)
  expect(destination.searchParams.get('op_market_ticker')).toBe(middle)
  expect(destination.searchParams.has('op_order_side')).toBe(false)
  expect(posts).toEqual([])
})

test('a 41.2-point Miami conflict explains the hold and suppresses every watch candidate for that day', async ({ page }) => {
  const { picks, posts } = await board(page, true)
  const card = page.getByRole('article', { name: 'Miami high 80° to 81°', exact: true })
  await expect(card.getByLabel('Live odds')).toContainText('41.2')
  await expect(picks.getByRole('button', { name: /Review|Watch/i })).toHaveCount(0)
  await expect(page.locator('[aria-label$="quote, model pick"]')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Likely winners only/ })).toContainText('0')
  expect(posts).toEqual([])
})

test('a missing tracked station still has all six contracts and expiring research gaps', async ({page})=>{
  const {picks,posts} = await board(page,false,true)
  const gaps = picks.getByRole('region',{name:'Top MinuteTemp gaps'})
  await expect(gaps.getByRole('listitem')).toHaveCount(2)
  await expect(picks).toContainText('6 open daily high contracts')
  await page.clock.setFixedTime(new Date(Date.parse(asOf)+91000))
  await expect(gaps).toBeHidden()
  expect(posts).toEqual([])
})
