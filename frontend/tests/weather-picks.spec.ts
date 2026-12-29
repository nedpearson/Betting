import { expect, test, type Page } from '@playwright/test'
import { privateOwnerFixture } from './private-owner-fixture'

test.use({ serviceWorkers: 'block' })

const asOf = '2026-12-21T17:06:00.000Z'
const middle = 'KXHIGHMIA-26DEC21-B78.5'
const miamiBrackets = [
  ['T74', '73° or below', 'less', null, 74],
  ['B74.5', '74° to 75°', 'between', 74, 75],
  ['B76.5', '76° to 77°', 'between', 76, 77],
  ['B78.5', '78° to 79°', 'between', 78, 79],
  ['B80.5', '80° to 81°', 'between', 80, 81],
  ['T81', '82° or above', 'greater', 81, null],
] as const
const chicagoBrackets = [
  ['T41', '40° or below', 'less', null, 41],
  ['B41.5', '41° to 42°', 'between', 41, 42],
  ['B43.5', '43° to 44°', 'between', 43, 44],
  ['B45.5', '45° to 46°', 'between', 45, 46],
  ['B47.5', '47° to 48°', 'between', 47, 48],
  ['T48', '49° or above', 'greater', 48, null],
] as const

async function board(page: Page, { polling = false, conflict = false, fullBoard = false, skipTracked = false, dayAhead = false, measuredHistory = true, chicago = false, drift = false, oneSided = false } = {}) {
  const owner = await privateOwnerFixture(page)
  const event = chicago ? 'KXHIGHCHI-26DEC26' : 'KXHIGHMIA-26DEC21'
  const brackets = chicago ? chicagoBrackets : miamiBrackets
  const retrieved = dayAhead ? '2026-12-26T02:52:00.000Z' : chicago ? '2026-12-26T06:12:00.000Z' : asOf
  const close = chicago ? '2026-12-27T05:59:00.000Z' : '2026-12-22T04:59:00.000Z'
  if (polling) await page.clock.install({time:new Date(retrieved)})
  else await page.clock.setFixedTime(new Date(retrieved))
  await page.route('https://weatheredge.bridgebox.ai/**', route => route.abort())
  const posts: string[] = []
  // Keep the middle quote identical in both cases. A conflict in a sibling
  // bracket must prevent the whole event from entering the shortlist.
  const estimates = oneSided ? [.005, .005, .95, .03, .005, .005]
    : fullBoard ? [.16, .13, .24, .23, .12, .12] : chicago ? [.148, .185, .241, .215, .128, .083]
    : conflict ? [.001, .004, .008, .53, .452, .005] : [.001, .004, .22, .60, .17, .005]
  const bids = oneSided ? [0, 0, 99, 1, 0, 0]
    : fullBoard ? [10, 20, 11, 33, 4, 21] : chicago ? [18, 6, 32, 14, 13, 12]
    : conflict ? [0, 12, 36, 45, 3, 0] : [0, 1, 30, 45, 21, 0]
  const contracts = brackets.map(([suffix, label, strike_type, floor_strike, cap_strike], i) => {
    const bid = bids[i], ask = bid + (conflict && i === 4 ? 2 : 1)
    const model_yes = estimates[i], market_yes = (bid + ask) / 200
    return {
      ticker: event + '-' + suffix, label, strike_type, floor_strike, cap_strike, status: 'active', close_time: close,
      yes_bid: bid / 100, yes_ask: ask / 100, no_bid: (100 - ask) / 100, no_ask: (100 - bid) / 100,
      model_yes, market_yes, gap: model_yes - market_yes, conflict: conflict && i === 4,
      without_minutetemp_yes: dayAhead && measuredHistory && i === 2 ? .29 : !chicago && i === 3 ? .5 : undefined,
      pick: null, holdReason: 'Live weather probabilities have not been validated against enough out-of-sample settlements.',
    }
  })
  const markets = contracts.map(c => ({
    ticker: c.ticker, event_ticker: event, title: (chicago ? 'Chicago high ' : 'Miami high ') + c.label, yes_sub_title: c.label,
    strike_type: c.strike_type, floor_strike: c.floor_strike, cap_strike: c.cap_strike,
    category: 'Weather', status: c.status, is_stale: false, fetched_at: retrieved, close_time: close,
    open_time: chicago ? '2026-12-25T15:00:00.000Z' : '2026-12-20T15:00:00.000Z',
    rules_primary: chicago ? 'Daily high at Chicago Midway (CLIMDW) for Dec 26, 2026.' : 'Daily high at Miami (CLIMIA) for Dec 21, 2026.',
    yes_bid: c.yes_bid.toFixed(4), yes_ask: c.yes_ask.toFixed(4), no_bid: c.no_bid.toFixed(4), no_ask: c.no_ask.toFixed(4),
    yes_bid_size: c.yes_bid ? '12.00' : '0.00', yes_ask_size: c.no_bid ? '20.00' : '0.00', spread: (c.yes_ask - c.yes_bid).toFixed(4),
  }))
  const models = ['ncep_nbm_conus', 'ecmwf_ifs025', 'icon_global'].map((id, i) =>
    ({ id, label: id, max: (chicago ? 43 : 77) + i, bias: 0, mae: 1.5, biasSource: measuredHistory ? 'measured' : 'default' }))
  const station = dayAhead ? {day:'2026-12-25',time:'2026-12-26T02:50:00Z',temperature_f:36.5,high_f:52}
    : chicago ? {day:'2026-12-26',time:'2026-12-26T06:10:00Z',temperature_f:35.6,high_f:35.6}
    : {day:'2026-12-21',time:'2026-12-21T17:03:00Z',temperature_f:75.2,high_f:75.5}
  await page.route('**/api/markets**', route => {
    const request = route.request(), params = new URL(request.url()).searchParams
    const view = params.get('view')
    if (request.method() !== 'GET') {
      if (view !== 'weatheredge' || params.get('action') !== 'ticket') posts.push(request.url())
      return route.fulfill({ status: 403, json: {} })
    }
    if (view === 'weather_odds' && dayAhead && measuredHistory && params.get('ticker') === 'KXHIGHCHI-26DEC25')
      return route.fulfill({status:502,json:{event:'KXHIGHCHI-26DEC25',city:{key:'chi',station:'KMDW'},
        minute_station:station,retrieved,error:'Complete weather quotes are unavailable. No pick.'}})
    if (view === 'weather_odds' && params.get('ticker') === event) return route.fulfill({ json: {
      terms_verified: true,
      ...(measuredHistory && !conflict && {minute_station:station}),
      ...(!dayAhead && { minute_board: { high_f: chicago ? 35.6 : 75.5, markets } }),
      event, retrieved, quotes_fetched_at: retrieved, contracts, validation: { status: 'research_only', reason: contracts[0].holdReason },
      city: chicago ? { key: 'chi', name: 'Chicago (Midway)', station: 'KMDW' } : { key: 'mia', name: 'Miami', station: 'KMIA' },
      climate_day: chicago ? { date: '2026-12-26', start: '2026-12-26T06:00:00.000Z', end: '2026-12-27T06:00:00.000Z' }
        : { date: '2026-12-21', start: '2026-12-21T05:00:00.000Z', end: '2026-12-22T05:00:00.000Z' },
      sources: { kalshi: true, minutetemp: measuredHistory, nws_observations: !chicago, nws_hourly: true, open_meteo: true },
      nws_coverage: { status: chicago ? 'unavailable' : 'complete' },
      model: dayAhead ? {
        over: false, hours_left: 27.13, models,
        ...(measuredHistory && { minute_adjusted_models: models.length }),
        forecast: { models: models.length, mu: 43.9, sigma: 3.2, spread: 1.9 },
      } : chicago ? {
        over: false, hours_left: 23.8, readings: 'minuteTemp', models,
        current: { source: 'minuteTemp', time: '2026-12-26T06:10:00.000Z', f: 35.6 },
        running_high: { lo: 34.7, hi: 37.4, point: 36.05 },
        forecast: { models: models.length, mu: 43.9, sigma: 3.2, spread: 1.9 },
      } : {
        over: false, hours_left: 11.9, readings: 'minuteTemp', models,
        current: { source: 'minuteTemp', time: '2026-12-21T17:03:00.000Z', f: conflict ? 78.8 : 75.2 },
        running_high: conflict ? { lo: 78, hi: 81, point: 79.5 } : { lo: 75, hi: 76, point: 75.5 },
        forecast: { models: models.length, mu: 78, sigma: 1.5, spread: 1 },
      },
    } })
    if (view === 'contract') {
      const selected = markets.find(m => m.ticker === params.get('ticker'))
      const contract = drift ? { ...selected, yes_ask: '0.3400', no_bid: '0.6600', spread: '0.0200' } : selected
      return route.fulfill({ json: { contract, retrieved } })
    }
    if (view) return route.fulfill({ status: 503, json: {} })
    // Both one-sided tails arrive ahead of the more informative brackets.
    return route.fulfill({ json: { markets: skipTracked ? [] : [markets[5], markets[0], ...markets.slice(1, 5)] } })
  })
  await page.goto('/')
  const picks = page.getByRole('region', { name: 'Weather picks', exact: true })
  await expect(picks).toBeVisible()
  await expect(picks).toContainText(/No verified weather picks/i)
  return { picks, posts, owner, retrieved, contracts }
}

const chicagoEvent = 'KXHIGHCHI-26DEC26-'
const liveTable = (page:Page) => page.getByRole('table',{name:'Your live weather positions'})
type ExitBook = {yes:number[][], no:number[][], group?:{event:string;outcomes:string[]}}
async function mockExits(page:Page, books:Record<string,ExitBook>) {
  const reviews:{positions:{ticker:string,side:string,win:number,netBid:number|null}[]}[] = []
  await page.route('**/api/markets**',async route=>{
    const request = route.request(), params = new URL(request.url()).searchParams
    if (params.get('view')==='exit_review' && request.method()==='POST') {
      reviews.push(request.postDataJSON())
      return route.fulfill({json:{reviews:[{index:0,action:'SELL',why:'The net bid exceeds expected settlement value.'}]}})
    }
    if (params.get('view')!=='weather_exit' || request.method()!=='GET') return route.fallback()
    const ticker = params.get('ticker') ?? '', book = books[ticker]
    if (!book) return route.fulfill({status:404,json:{}})
    return route.fulfill({json:{
      ticker, fetched_at:await page.evaluate(()=>new Date().toISOString()), close_time:'2026-12-27T05:59:00.000Z',
      ...book, feeRate:.07,
    }})
  })
  return reviews
}

function holding(bracket:string, side:'YES'|'NO', cost:string, fee:string|null, realized='0.00') {
  return {
    ticker: chicagoEvent+bracket, side, contracts:'10.00', max_payout:'10.00',
    cost_basis:cost, cost_basis_excludes_fees:true, fees_paid:fee, realized_pnl:realized,
  }
}

async function myBets(page:Page, retrieved:string, positions:ReturnType<typeof holding>[], complete = true) {
  const cost = positions.reduce((sum,p)=>sum+Number(p.cost_basis),0).toFixed(2)
  await page.route('**/api/portfolio**', route=>{
    if (route.request().method()!=='GET' || new URL(route.request().url()).searchParams.has('watch')) return route.fallback()
    return route.fulfill({json:{
      status:'verified_live', verified_at:retrieved, available_cash:'100.00', portfolio_value:'20.00', total_equity:'120.00',
      open_positions_count:positions.length, positions_complete:complete, total_cost_basis:cost, total_open_risk:cost,
      positions, orders:[], resting_orders:[], recent_fills:[],
    }})
  })
  await page.goto('/?tab=portfolio')
  const cards = page.getByRole('region',{name:'Current bets',exact:true}).getByRole('article')
  await expect(cards).toHaveCount(positions.length)
  return (bracket:string)=>cards.filter({hasText:chicagoEvent+bracket}).getByRole('region',{name:'Weather position estimate'})
}

test('My Bets prices the held side through settlement, including a partial sale, an opposing lean and a PASS', async ({page})=>{
  const {posts,owner,retrieved} = await board(page,{chicago:true})
  const estimate = await myBets(page,retrieved,[
    holding('B43.5','NO','6.50','0.14','0.25'),
    holding('B45.5','NO','8.20','0.12'),
    holding('B47.5','YES','1.70','0.10'),
    holding('B41.5','YES','1.50',null),
  ])
  const table = liveTable(page)
  await expect(table.locator('thead th')).toHaveText(['Weather bet','Your side','Win probability','Hold P&L after fees','Sell now P&L after fees','HOLD or SELL'])
  await expect(table.locator('tbody tr')).toHaveCount(4)
  // The first position has a prior sale. $7.59 expected payout - $6.50 still open + $0.25 realized - $0.14 fees.
  for (const [bracket,side,chance,result] of [
    ['B43.5','NO','75.9%','+$1.20'],
    ['B45.5','NO','78.5%','−$0.47'], // Find bets leans YES on this bracket.
    ['B47.5','YES','12.8%','−$0.52'], // PASS applies to a new purchase.
    ['B41.5','YES','18.5%','Fees unavailable'],
  ]) {
    const region = estimate(bracket)
    await expect(region).toBeVisible()
    for (const text of ['MinuteTemp', side, chance, result]) await expect(region).toContainText(text)
    const row = table.locator('tbody tr').filter({hasText:chance})
    await expect(row.locator('td:nth-child(2)')).toContainText(side)
    if (bracket!=='B41.5') {
      await expect(region).toContainText('Expected P&L after fees')
      await expect(row.locator('td:nth-child(4)')).toContainText(result)
    } else await expect(row.locator('td:nth-child(4)')).not.toContainText('$')
  }
  await expect(table.locator('tfoot')).not.toContainText('$')
  await expect(estimate('B41.5')).not.toContainText('+$0.35')
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true)
  expect(await table.evaluate(el=>el.scrollWidth<=document.documentElement.clientWidth+1)).toBe(true)
  await page.clock.setFixedTime(new Date(Date.parse(retrieved)+91000))
  await expect(page.getByRole('region',{name:'Weather position estimate'})).toHaveCount(0)
  await expect(page.getByRole('region',{name:'Current bets'})).not.toContainText('+$1.20')
  await expect(table).not.toContainText(/75\.9%|\$/)
  expect(posts).toEqual([])
  expect(owner.requests.filter(r=>r.method!=='GET')).toEqual([])
})

test('My Bets sums unrounded weather amounts, skips unrelated bets and flags a partial account', async ({page})=>{
  const {retrieved}=await board(page,{chicago:true,dayAhead:true})
  const positions=[
    holding('B43.5','NO','6.50','0.1360'),
    holding('B47.5','YES','1.70','0.0960'),
    {...holding('B45.5','YES','3.00','0.20'),ticker:'FIXTURE-OWNER-HOLDING'},
  ]
  await myBets(page,retrieved,positions)
  const table=liveTable(page)
  await expect(table.locator('tbody tr')).toHaveCount(2)
  await expect(table.locator('tbody')).toContainText('Chicago 43–44°F')
  await expect(table.locator('tbody')).toContainText('MinuteTemp history')
  await expect(table.locator('tbody td:nth-child(4)')).toContainText(['+$0.95','−$0.52'])
  // +0.954 and -0.516 sum to +0.438 before rounding.
  await expect(table.locator('tfoot')).toContainText('+$0.44')
  await myBets(page,retrieved,positions,false)
  await expect(table.locator('tbody')).toContainText('+$0.95')
  await expect(table.locator('tfoot')).not.toContainText('$')
})

test('My Bets shows the held NO forecast and after-fee result without a sell bid, until conflict or close', async ({page})=>{
  const {posts,owner,retrieved,contracts} = await board(page,{chicago:true,oneSided:true,polling:true})
  const reviews = await mockExits(page,{[chicagoEvent+'B43.5']:{yes:[[.99,12]],no:[]}})
  const estimate = await myBets(page,retrieved,[holding('B43.5','NO','1.60','0.10')])
  const region = estimate('B43.5')
  const live = page.getByRole('region',{name:'Current bets'}).getByLabel('Live position data')
  // YES is quoted 99¢/$1, leaving no NO bid. The forecast still gives NO 5% of $10, less $1.60 and $0.10 fees.
  await expect(region).toContainText('MinuteTemp')
  await expect(region.getByText('Model estimate NO',{exact:true}).locator('..').locator('dd').first()).toHaveText('5%')
  await expect(region).toContainText('YES 95%')
  await expect(region.getByText('Expected P&L after fees',{exact:true}).locator('..').locator('dd').first()).toHaveText('−$1.20')
  const table = liveTable(page)
  await expect(table.locator('tbody td:nth-child(3)')).toContainText('5%')
  await expect(table.locator('tbody td:nth-child(4)')).toContainText('−$1.20')
  await expect(table.locator('tbody')).toContainText(/No bids/i)
  await expect(table.locator('tbody td:last-child')).toContainText(/HOLD(?! or SELL)/)
  await expect(table.locator('tbody td:nth-child(5)')).not.toContainText('$')
  await expect(table.locator('tfoot td').nth(0)).toContainText('−$1.20')
  await expect(table.locator('tfoot td').nth(1)).not.toContainText('$')
  await expect(live).toContainText('No verified sell quote')
  await expect(live).not.toContainText(/Live values unavailable|Quoted sell price|Value at quoted bid|Quoted value vs paid|\b0¢/)

  contracts[3].conflict = true
  await page.clock.fastForward(16000)
  await expect(region).toHaveCount(0)
  contracts[3].conflict = false
  await page.clock.fastForward(16000)
  await expect(region).toBeVisible()
  contracts[2].status = 'closed'
  await page.clock.fastForward(16000)
  await expect(region).toHaveCount(0)
  await expect(live).toContainText('Awaiting Kalshi settlement')
  await expect(table).not.toContainText('−$1.20')
  expect(reviews).toEqual([])
  expect(posts).toEqual([])
  expect(owner.requests.filter(r=>r.method!=='GET')).toEqual([])
})

test('My Bets prices both held sides across bid levels, subtracts sale fees and refreshes depth', async ({page})=>{
  const {retrieved,posts} = await board(page,{chicago:true,polling:true})
  const no = holding('B45.5','NO','8.20','0.12'), yes = holding('B47.5','YES','1.70','0.10')
  const book = {yes:[[.14,12]],no:[[.85,4],[.84,20]]}
  const reviews = await mockExits(page,{[no.ticker]:book,[yes.ticker]:{yes:[[.13,12]],no:[[.86,12]]}})
  await myBets(page,retrieved,[no,yes])
  const table = liveTable(page), total = table.locator('tfoot td')
  const noRow = table.locator('tbody tr').filter({hasText:'45–46°F'})
  const yesRow = table.locator('tbody tr').filter({hasText:'47–48°F'})
  // NO nets 4 × 85¢ + 6 × 84¢ less $0.0357 and $0.0565 in additional fees.
  await expect(noRow.locator('td:nth-child(4)')).toContainText('−$0.47')
  await expect(noRow.locator('td:nth-child(5)')).toContainText('+$0.03')
  await expect(noRow.locator('td:last-child')).toContainText(/(?<! or )SELL/)
  await expect(noRow).toContainText('Sell NO at 84¢ or higher or buy YES at 16¢ or lower')
  await expect(yesRow).toContainText('Sell YES at 13¢ or higher or buy NO at 87¢ or lower')
  // The 13¢ YES bid beats 12.8% before fees, but nets only $1.2208 on ten contracts.
  await expect(yesRow.locator('td:nth-child(4)')).toContainText('−$0.52')
  await expect(yesRow.locator('td:nth-child(5)')).toContainText('−$0.58')
  await expect(yesRow.locator('td:last-child')).toContainText(/HOLD(?! or SELL)/)
  await expect(total.nth(0)).toContainText('−$0.99')
  await expect(total.nth(1)).toContainText('−$0.55')
  book.no = [[.85,3]]
  await page.clock.fastForward(16000)
  await expect(noRow).toContainText(/Only 3/i)
  await expect(noRow).toContainText('Partial offset · 3 contracts')
  await expect(noRow).toContainText('7 NO would remain')
  await expect(noRow.locator('td:last-child')).toContainText(/HOLD(?! or SELL)/)
  await expect(noRow.locator('td:nth-child(5)')).not.toContainText('$')
  await expect(total.nth(0)).toContainText('−$0.99')
  await expect(total.nth(1)).not.toContainText('$')
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true)
  expect(reviews).toEqual([])
  expect(posts).toEqual([])
})

test('My Bets only requests Astra exit reviews after the owner starts them', async ({page})=>{
  const {retrieved,posts} = await board(page,{chicago:true,polling:true})
  const no = holding('B45.5','NO','8.20','0.12')
  const book = {yes:[[.14,12]],no:[[.85,12]]}
  const reviews = await mockExits(page,{[no.ticker]:book})
  await myBets(page,retrieved,[no])
  await expect(liveTable(page).locator('tbody td:nth-child(5)')).toContainText('+$0.09')
  await page.clock.fastForward(16000)
  expect(reviews).toEqual([])
  await page.getByRole('button',{name:'Start Astra · 3 scans'}).click()
  await expect(liveTable(page).getByText('The net bid exceeds expected settlement value.',{exact:false})).toBeVisible()
  expect(reviews).toEqual([{positions:[{ticker:no.ticker,side:'NO',win:.785,netBid:.84107}]}])
  book.no = [[.7,12]]
  await page.clock.fastForward(16000)
  await expect(liveTable(page).locator('tbody td:last-child')).toContainText('HOLD')
  await expect(liveTable(page).locator('tbody td:last-child')).toContainText('Model')
  await expect(liveTable(page)).not.toContainText('The net bid exceeds expected settlement value.')
  await page.getByRole('button',{name:'Stop Astra'}).click()
  // Wait for the next independent depth poll before detaching the test routes.
  const refreshed = page.waitForResponse(r=>new URL(r.url()).searchParams.get('view')==='weather_exit')
  await page.clock.fastForward(100000)
  await refreshed
  await page.unrouteAll({behavior:'wait'})
  expect(reviews).toHaveLength(1)
  expect(posts).toEqual([])
})

test('My Bets links the exact bracket and explains a sale or offset without creating orders', async ({page,context})=>{
  const {retrieved,posts}=await board(page,{chicago:true})
  const no=holding('B45.5','NO','8.20','0.12')
  await mockExits(page,{[no.ticker]:{yes:[[.14,12]],no:[[.85,12]]}})
  await myBets(page,retrieved,[no])
  const row=liveTable(page).locator('tbody tr')
  const url='https://kalshi.com/markets/kxhighchi/highest-temperature-in-chicago/kxhighchi-26dec26?op_market_ticker='+no.ticker
  await expect(row.getByRole('link',{name:/Open Chicago/})).toHaveAttribute('href',url)
  await expect(page.getByRole('region',{name:'Current bets'}).getByRole('link')).toHaveAttribute('href',url)
  await row.getByText('What to do',{exact:true}).click()
  const guide=row.locator('details')
  for (const part of ['Sell NO','enter up to 10','buy YES','Never do both']) await expect(guide).toContainText(part)
  await expect(guide.getByRole('link')).toHaveAttribute('href',url)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true)
  await context.route('https://kalshi.com/**',route=>route.fulfill({body:'Fixture',contentType:'text/plain'}))
  const opened=page.waitForEvent('popup')
  await row.locator('td:nth-child(2)').click()
  const destination=await opened
  await expect(destination).toHaveURL(url)
  await destination.close()
  expect(posts).toEqual([])
})

test('My Bets keeps disputed day-ahead reviews in scan history only',async ({page})=>{
  const {retrieved,contracts}=await board(page,{chicago:true,dayAhead:true})
  Object.assign(contracts[4],{yes_bid:.41,yes_ask:.42,no_bid:.58,no_ask:.59,market_yes:.415,gap:.128-.415,conflict:true})
  const no=holding('B45.5','NO','8.20','0.12')
  const reviews = await mockExits(page,{[no.ticker]:{yes:[[.14,12]],no:[[.85,12]]}})
  await myBets(page,retrieved,[no])
  await expect(liveTable(page)).toContainText('Forecast disputed')
  await page.getByRole('button',{name:'Start Astra · 3 scans'}).click()
  await page.getByText('Astra scan history · 1 of 3').click()
  await expect(page.getByText(/What-if only · SELL/)).toBeVisible()
  expect(reviews).toEqual([{positions:[{ticker:no.ticker,side:'NO',win:.785,netBid:.84107}]}])
  await expect(liveTable(page).locator('tbody td:nth-child(4)')).not.toContainText('$')
  await expect(liveTable(page).locator('tbody td:last-child')).not.toContainText('SELL')
  await expect(liveTable(page).locator('tfoot td').first()).not.toContainText('$')
  await page.getByRole('button',{name:'Stop Astra'}).click()
})

test('My Bets labels a day-ahead estimate with MinuteTemp history and excludes today’s station high', async ({page})=>{
  const {posts,owner,retrieved} = await board(page,{chicago:true,dayAhead:true})
  const estimate = await myBets(page,retrieved,[holding('B43.5','NO','6.50','0.14')])
  const region = estimate('B43.5')
  for (const text of ['Day-ahead','MinuteTemp','NO','75.9%','Expected P&L after fees','+$0.95'])
    await expect(region).toContainText(text)
  await expect(region).not.toContainText(/35\.6°F|high so far/i)
  expect(posts).toEqual([])
  expect(owner.requests.filter(r=>r.method!=='GET')).toEqual([])
})

test('My Bets refreshes untracked holdings, then withdraws the estimate on a conflicting sibling', async ({page})=>{
  const {posts,owner,retrieved,contracts} = await board(page,{chicago:true,skipTracked:true,polling:true})
  const estimate = await myBets(page,retrieved,[holding('B43.5','NO','6.50','0.14'),holding('B47.5','YES','1.70','0.10')])
  const region = estimate('B43.5')
  for (const text of ['43° to 44°','Trading closes','75.9%','+$0.95']) await expect(region).toContainText(text)
  const table = liveTable(page), total = table.locator('tfoot')
  await expect(total).toContainText('Combined expected P&L')
  await expect(total).toContainText('+$0.43') // +$0.95 on NO and −$0.52 on YES
  // Shift five points to another bracket without changing the book.
  contracts[2].model_yes -= .05
  contracts[2].gap -= .05
  contracts[3].model_yes += .05
  contracts[3].gap += .05
  await page.clock.fastForward(16000)
  await expect(region).toContainText('80.9%')
  await expect(region).toContainText('+$1.45')
  await expect(table.locator('tbody tr').filter({hasText:'80.9%'})).toContainText('+$1.45')
  await expect(total).toContainText('+$0.93')
  contracts[1].conflict = true
  await page.clock.fastForward(16000)
  await expect(region).toHaveCount(0)
  await expect(page.getByRole('region',{name:'Current bets'})).toContainText('held for review')
  await expect(table).not.toContainText(/80\.9%|\$/)
  expect(posts).toEqual([])
  expect(owner.requests.filter(r=>r.method!=='GET')).toEqual([])
})

test('My Bets keeps public day-ahead forecasts distinct from MinuteTemp and suppresses stale dollar totals', async ({page})=>{
  const {posts,retrieved} = await board(page,{chicago:true,dayAhead:true,measuredHistory:false})
  const earlier = new Date(Date.parse(retrieved)-91000).toISOString()
  const estimate = await myBets(page,earlier,[holding('B43.5','NO','6.50','0.14')])
  const region = estimate('B43.5')
  for (const text of ['Day-ahead','Public forecast','75.9%','Refresh My Bets']) await expect(region).toContainText(text)
  await expect(region).not.toContainText(/MinuteTemp|0\.95/)
  await expect(liveTable(page).locator('tbody')).toContainText('75.9%')
  await expect(liveTable(page)).not.toContainText('$')
  expect(posts).toEqual([])
})

async function neutralReview(page: Page, ticker: string) {
  const contract = page.getByRole('region', { name: 'Contract review', exact: true })
  await expect(contract).toContainText(ticker)
  await expect(contract.getByRole('button', { pressed: true })).toHaveCount(0)
  const destination = new URL((await contract.getByRole('link', { name: /Kalshi/ }).getAttribute('href'))!)
  expect(destination.searchParams.get('op_market_ticker')).toBe(ticker)
  expect(destination.searchParams.has('op_order_side')).toBe(false)
}

test('a clean weather bracket leads research, stays available in Weather and opens a neutral review', async ({ page }) => {
  const { picks, posts } = await board(page)
  await expect(picks).toContainText(/Research only/i)
  const readings = picks.getByRole('region',{name:'MinuteTemp station readings'})
  await expect(readings).toContainText('1 of 4 stations reporting')
  const miami = readings.getByRole('group',{name:'Miami · KMIA'})
  for (const value of ['Dec 21','Now 75.2°F','High 75.5°F','3m 0s ago']) await expect(miami).toContainText(value)
  const gaps = picks.getByRole('region',{name:'Top MinuteTemp gaps'})
  const ranks = gaps.getByRole('listitem')
  await expect(ranks).toHaveCount(2)
  await expect(ranks.first()).toContainText('Lean NO')
  await expect(ranks.first()).toContainText('78% model chance for NO vs 70¢ ask')
  await expect(ranks.last()).toContainText('Lean YES')
  await expect(ranks.last()).toContainText('+11.5¢ net')
  await expect(ranks.last()).toContainText('MinuteTemp high so far 75.5°F')
  await expect(ranks.last()).toContainText('+10.0 pts')
  await expect(gaps).toContainText('outcomes are linked')
  const review = ranks.last().getByRole('button', { name: /Review/i })
  await expect(review).toBeVisible()
  await page.getByRole('button', { name: 'Weather', exact: true }).click()
  await expect(page.getByText('Daily high forecasts · Four cities', { exact: true })).toBeVisible()
  await expect(review).toBeVisible()
  const cards = page.getByRole('article', { name: /^Miami high / })
  await expect(cards).toHaveCount(6)
  await expect(cards.first()).toHaveAttribute('aria-label', 'Miami high 76° to 77°')
  await expect(cards.first().locator('[data-lean="NO"]')).toContainText('70¢')
  await expect(cards.nth(1).locator('[data-lean="YES"]')).toContainText('46¢')
  await expect(page.getByRole('button', { name: /Likely winners only/ })).toContainText('0')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
  await review.click()
  await neutralReview(page, middle)
  const details = page.getByRole('region', { name: 'Weather estimates', exact: true })
  for (const label of ['Lean YES', 'Why YES', '60%', '46¢', '+11.5¢']) await expect(details).toContainText(label)
  expect(posts).toEqual([])
})

test('a 41.2-point Miami conflict explains the hold and suppresses every watch candidate for that day', async ({ page }) => {
  const { picks, posts } = await board(page, { conflict: true })
  const card = page.getByRole('article', { name: 'Miami high 80° to 81°', exact: true })
  await expect(card.getByLabel('Live odds')).toContainText('41.2')
  await expect(picks.getByRole('button', { name: /Review|Watch/i })).toHaveCount(0)
  await expect(page.locator('[aria-label$="quote, model pick"]')).toHaveCount(0)
  await expect(page.locator('[data-lean]')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Likely winners only/ })).toContainText('0')
  await page.getByRole('article', { name: 'Miami high 78° to 79°' }).getByRole('button', { name: 'Review bet' }).click()
  await neutralReview(page, middle)
  const details = page.getByRole('region', { name: 'Weather estimates', exact: true })
  await expect(details).toContainText(/held|conflict|disagree/i)
  await expect(details).not.toContainText(/Why (YES|NO)|Lean (YES|NO)/i)
  expect(posts).toEqual([])
})

test('a missing tracked station still has all six contracts and expiring research gaps', async ({page})=>{
  const {picks,posts} = await board(page,{ skipTracked: true })
  const gaps = picks.getByRole('region',{name:'Top MinuteTemp gaps'})
  await expect(gaps.getByRole('listitem')).toHaveCount(2)
  await expect(picks).toContainText('6 open daily high contracts')
  await page.clock.setFixedTime(new Date(Date.parse(asOf)+91000))
  await expect(gaps).toBeHidden()
  await expect(page.locator('[data-lean]')).toHaveCount(0)
  expect(posts).toEqual([])
})

test('Chicago after midnight shows the live NO gap without an NWS baseline and switches to YES from Bet details', async ({ page }) => {
  const { picks, posts, owner } = await board(page, { chicago: true })
  const ranks = picks.getByRole('region', { name: 'Top MinuteTemp gaps' }).getByRole('listitem')
  await expect(ranks.first()).toContainText('43° to 44°')
  await expect(ranks.first()).toContainText('Lean NO')
  await expect(ranks.first()).toContainText('+5.4¢')
  await ranks.first().getByRole('button', { name: /Review/i }).click()
  await neutralReview(page, 'KXHIGHCHI-26DEC26-B43.5')
  const details = page.getByRole('region', { name: 'Weather estimates', exact: true })
  // NO = 75.9¢ less 68¢ ask, 2¢ fee allowance and 0.5¢ slippage.
  for (const label of ['Lean NO', 'Why NO', '75.9%', '68¢', '+5.4¢', '35.6°F', '43.9°F']) {
    await expect(details).toContainText(label)
  }
  await expect(details.getByRole('region', { name: 'MinuteTemp impact' })).toHaveCount(0)
  await expect(details).toContainText('public-only comparison needs complete')
  await expect(details.getByRole('region',{name:'Weather decision'})).toContainText('#1 · Top 5')
  await expect(details).not.toContainText('Validated edge')
  await details.getByRole('button',{name:'Open Astra scan controls'}).click()
  await expect(page.getByRole('button',{name:'Start auto-review'})).toBeVisible()
  expect(posts).toEqual([])
  const top = page.getByRole('region', { name: 'Top 5 in bet details', exact: true })
  await expect(top.getByRole('button', { name: /45° to 46°/ })).toHaveCount(0)
  await page.getByRole('article', { name: 'Chicago high 45° to 46°', exact: true }).getByRole('button', { name: 'Review bet', exact: true }).click()
  await neutralReview(page, 'KXHIGHCHI-26DEC26-B45.5')
  await expect(details.getByRole('region', { name: 'Weather decision' }).getByText('PASS', { exact: true })).toBeVisible()
  await expect(details).not.toContainText(/Lean YES|Why YES/)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
  expect(posts).toEqual([])
  expect(owner.requests.filter(r => r.method !== 'GET')).toEqual([])
})

test('five day-ahead highlights keep rank and date together and match the market grid', async ({page})=>{
  const {picks} = await board(page, {chicago:true, dayAhead:true, fullBoard:true})
  const rows = picks.getByRole('region', {name:'Top day-ahead gaps'}).getByRole('listitem')
  await expect(rows).toHaveCount(3)
  const cards = page.getByRole('article', {name:/^Chicago high /})
  const net = ['+6.5¢', '+4.5¢', '+7.5¢']
  for (const [i,price] of net.entries()) {
    const row = rows.nth(i)
    await expect(row).toContainText(price+' net')
    await expect(row).toContainText('Lean NO')
    await expect(cards.nth(i)).toContainText('#'+(i+1)+' · Top 5 day-ahead')
    await expect(cards.nth(i)).toContainText(price+' net after costs')
    for (const label of [row.getByText('#'+(i+1),{exact:true}),row.getByText('· Dec 26',{exact:true})]) {
      expect(await label.evaluate(el => {
        const range = document.createRange()
        range.selectNodeContents(el)
        return new Set(Array.from(range.getClientRects(), rect => rect.top)).size
      })).toBe(1)
    }
  }
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true)
})

for (const measuredHistory of [true, false]) {
  const source = measuredHistory ? 'MinuteTemp history' : 'Public forecast'
  test('Chicago before midnight ranks day-ahead gaps with ' + source + ' and keeps the order preview neutral', async ({ page }) => {
    const { picks, posts, owner } = await board(page, { chicago: true, dayAhead: true, measuredHistory })
    const strip = picks.getByRole('region',{name:'MinuteTemp station readings'})
    const today = strip.getByRole('group',{name:'Chicago · KMDW'})
    if (measuredHistory) {
      // Quotes for today's event failed. Its observation is still usable as context.
      for (const value of ['Dec 25','Now 36.5°F','High 52.0°F','2m 0s ago']) await expect(today).toContainText(value)
      await expect(picks.getByRole('button',{name:/^MinuteTemp today/})).toContainText('0 gaps')
    } else await expect(today).toContainText('No fresh reading')
    const ahead = picks.getByRole('region', { name: 'Top day-ahead gaps', exact: true })
    const ranks = ahead.getByRole('listitem')
    await expect(ranks).toHaveCount(1)
    for (const text of ['#1', '43° to 44°', 'Lean NO', '+5.4¢', source]) await expect(ranks.first()).toContainText(text)
    await expect(ahead).not.toContainText('45° to 46°')
    // 29% public YES means 71% public NO, compared with 75.9% after station corrections.
    if (measuredHistory) {
      await expect(ranks.first()).toContainText('3 models')
      await expect(ranks.first()).toContainText('+4.9 pts')
    } else await expect(ahead).not.toContainText(/MinuteTemp history|\+4\.9 pts/)
    await expect(ahead).not.toContainText(/MinuteTemp high so far|35\.6°F|Invalid Date/)
    await picks.getByRole('button', { name: /^MinuteTemp today/ }).click()
    await expect(ahead).toHaveCount(0)
    await expect(picks.getByRole('region', { name: 'Top MinuteTemp gaps' })).toHaveCount(0)
    await picks.getByRole('button', { name: /^Day-ahead/ }).click()
    await expect(ranks).toHaveCount(1)

    const cards = page.getByRole('article', { name: /^Chicago high / })
    await expect(cards).toHaveCount(6)
    await expect(cards.first()).toHaveAttribute('aria-label', 'Chicago high 43° to 44°')
    await expect(cards.first()).toContainText('#1 · Top 5 day-ahead')
    await expect(cards.first().locator('[data-lean="NO"]')).toContainText('68¢')
    const underdog = page.getByRole('article', { name: 'Chicago high 45° to 46°', exact: true })
    await expect(underdog).toContainText('PASS')
    await expect(underdog.locator('[data-lean]')).toHaveCount(0)
    const pass = page.getByRole('article', { name: 'Chicago high 47° to 48°', exact: true })
    await expect(pass).toContainText('PASS')
    await expect(pass.locator('[data-lean]')).toHaveCount(0)
    await expect(cards.locator('[data-lean]')).toHaveCount(1)
    await expect(cards.locator('a[href*="op_order_side"]')).toHaveCount(0)
    await ranks.first().getByRole('button', { name: /Review/ }).click()
    await neutralReview(page, 'KXHIGHCHI-26DEC26-B43.5')
    const details = page.getByRole('region', { name: 'Weather estimates', exact: true })
    const observation = details.getByRole('region',{name:'MinuteTemp observation'})
    if (measuredHistory) {
      for (const value of ['KMDW','2026-12-25','Now 36.5°F','High 52.0°F','2m 0s ago']) await expect(observation).toContainText(value)
      await expect(details).toContainText('Today’s high is excluded.')
      await expect(details).toContainText('Observations for 2026-12-26 start')
    } else await expect(observation).toHaveCount(0)
    await expect(details.getByRole('heading', { name: /Top 5 day-ahead gaps/ })).toBeVisible()
    const decision = details.getByRole('region', { name: 'Weather decision' })
    for (const text of ['#1', 'Lean NO', 'Why NO', '75.9%', '68¢', '+5.4¢']) await expect(decision).toContainText(text)
    await expect(details.getByRole('region', { name: 'MinuteTemp impact' })).toHaveCount(0)
    expect(posts).toEqual([])
    expect(owner.requests.filter(r => r.method !== 'GET')).toEqual([])
  })
}

test('a fresh contract price that disagrees with the shortlist withholds the Chicago detail lean', async ({ page }) => {
  const { picks, posts } = await board(page, { chicago: true, drift: true })
  await picks.getByRole('button', { name: /Review .*43° to 44°/ }).click()
  await neutralReview(page, 'KXHIGHCHI-26DEC26-B43.5')
  const details = page.getByRole('region', { name: 'Weather estimates', exact: true })
  await expect(details).toContainText(/fresh|waiting|changed|disagree/i)
  await expect(details).not.toContainText('Why NO')
  await expect(details.getByRole('row').filter({ hasText: '43° to 44°' })).not.toContainText('+5.4¢')
  expect(posts).toEqual([])
})

test('a negative net return after costs stays out of the Top 5 and explains the pass', async ({ page }) => {
  const { picks, posts } = await board(page, { chicago: true })
  const ranks = picks.getByRole('region', { name: 'Top MinuteTemp gaps' })
  await expect(ranks).toBeVisible()
  await expect(ranks).not.toContainText('47° to 48°')
  const card = page.getByRole('article', { name: 'Chicago high 47° to 48°', exact: true })
  await card.getByRole('button', { name: 'Review bet', exact: true }).click()
  await neutralReview(page, 'KXHIGHCHI-26DEC26-B47.5')
  const details = page.getByRole('region', { name: 'Weather estimates', exact: true })
  await expect(details.getByRole('region',{name:'Weather decision'}).getByText('PASS',{exact:true})).toBeVisible()
  await expect(details).toContainText(/[−-]1\.3¢/)
  expect(posts).toEqual([])
})

test('My Bets offsets non-weather losses on the same contract only and withdraws prices after close',async ({page})=>{
  const {retrieved,posts} = await board(page,{chicago:true,polling:true})
  const position = {...holding('B45.5','NO','8.20','0.12'),ticker:'KXDEMO-26DEC26-AB'}
  let closed = false
  await page.route('**/api/markets**',async route=>{
    const request = route.request()
    const params = new URL(request.url()).searchParams
    if (params.get('view') !== 'position_exit') return route.fallback()
    expect(request.method()).toBe('GET')
    expect(params.get('ticker')).toBe(position.ticker)
    if (closed) return route.fulfill({status:409,json:{error:'Market closed'}})
    return route.fulfill({json:{ticker:position.ticker, fetched_at:retrieved, close_time:'2026-12-27T05:59:00Z',
      yes:[[.50,15]], no:[[.48,4],[.42,10]], feeRate:.07}})
  })
  await myBets(page,retrieved,[position])
  const card = page.getByRole('region',{name:'Current bets'}).getByRole('article')
  await expect(card).toContainText('Sell NO at 42¢ or higher or buy YES at 58¢ or lower')
  await expect(card).toContainText('Estimated sale P&L −$')
  await expect(card).toContainText('Choose one route')
  await expect(card.getByRole('link')).toHaveAttribute('href',/op_market_ticker=KXDEMO-26DEC26-AB/)
  await expect(liveTable(page)).toHaveCount(0)
  closed=true
  await page.clock.fastForward(16000)
  await expect(card).toContainText('No sale or offset')
  await expect(card).not.toContainText('buy YES')
  expect(posts).toEqual([])
})


test('My Bets protects matched NO shares and reprices only the available slice for each plan',async ({page})=>{
  const {retrieved,posts,contracts}=await board(page,{chicago:true,polling:true})
  const a = holding('B43.5','NO','5.00','0.10'), b = {...holding('B45.5','NO','3.00','0.10'),contracts:'6.25',max_payout:'6.25'}
  const group={event:chicagoEvent.slice(0,-1),outcomes:contracts.map(c=>c.ticker)}
  const book = {group,no:[[.60,2],[.55,3],[.45,8]],yes:[[.39,9]]}
  const calls=await mockExits(page,{[a.ticker]:book,[b.ticker]:{group,no:[[.50,10]],yes:[[.49,8]]}})
  await myBets(page,retrieved,[a,b])
  const plan=page.getByRole('region',{name:'Portfolio plan',exact:true})
  await expect(plan).toContainText('SELL 3.75 NO at 55¢ or higher')
  await expect(plan).toContainText('Hold all · no fills')
  await expect(plan).toContainText('At quoted bids')
  await expect(plan).toContainText('At sell limits')
  await expect(plan).toContainText('BUY 3.75 YES at 45¢ or lower')
  await expect(plan).toContainText('HOLD 6.25 NO')
  await expect(plan).toContainText('−$1.95')
  await expect(plan).toContainText('+$8.05')
  await expect(plan).toContainText('+$0.15')
  await expect(plan).toContainText('+$6.40')
  await expect(plan.getByRole('link').first()).toHaveAttribute('href',/op_market_ticker=KXHIGHCHI-26DEC26-B43.5$/)
  await plan.getByRole('button',{name:'Model value'}).click()
  await expect(plan).toContainText('HOLD 10 NO')
  await plan.getByRole('button',{name:'Exit preview'}).click()
  await expect(plan).toContainText('SELL 10 NO at 45¢')
  await plan.getByRole('button',{name:'Reduce risk'}).click()
  book.no=[[.51,1.21]]
  await page.clock.fastForward(16000)
  await expect(plan).toContainText('SELL 1.21 NO at 51¢')
  await expect(plan).toContainText('Keep 8.79 NO')
  await expect(plan).not.toContainText('At sell limits')
  await expect(plan).not.toContainText('BUY 3.75')
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true)
  book.no=[]
  await page.clock.fastForward(16000)
  await expect(plan).toContainText('No bids')
  await expect(plan).not.toContainText('BUY 1.21')
  expect(calls).toEqual([])
  expect(posts).toEqual([])
})

test('My Bets shows only the matched trim and withdraws it after a change in account size',async ({page})=>{
  const {retrieved,contracts,posts}=await board(page,{chicago:true,polling:true})
  const a=holding('B43.5','NO','5.00','0.10')
  const b={...holding('B45.5','NO','3.00','0.10'),contracts:'6.25',max_payout:'6.25'}
  const group={event:chicagoEvent.slice(0,-1),outcomes:contracts.map(c=>c.ticker)}
  await mockExits(page,{[a.ticker]:{group,no:[[.88,4],[.82,8]],yes:[[.10,9]]},
    [b.ticker]:{group,no:[[.50,10]],yes:[[.49,8]]}})
  const at=Date.parse(retrieved)
  const signal={at,closes:at+3600000,ticker:a.ticker,side:'NO',action:'SELL',plan:'PARTIAL',
    quantity:10,contracts:10,limit:.82,avg:.844,trim:{quantity:3.75,limit:.88,avg:.88}}
  await page.route(url=>url.pathname==='/api/portfolio' && url.searchParams.get('watch')==='status',route=>route.fulfill({json:{
    enabled:true,checkedAt:retrieved,positions:2,reviews:1,publicKey:null,signals:[signal],
    alerts:[{id:2,at:retrieved,ticker:a.ticker,side:'NO',kind:'TRIM'}]}}))
  await myBets(page,retrieved,[a,b])
  const banner=page.locator('[aria-live="polite"]').filter({hasText:'Partial exit plan'})
  await expect(banner).toContainText('Sell up to 3.75 NO contracts at a limit of 88¢')
  await expect(banner).toContainText('Keep 6.25 NO contracts')
  await expect(banner).not.toContainText('Sell up to 10')
  signal.contracts=signal.quantity=11
  await page.clock.fastForward(16000)
  await expect(banner).toHaveCount(0)
  expect(posts).toEqual([])
})

test('direct alert setup works without weather holdings, with consent, failed registration cleanup and disable',async ({page})=>{
  const owner=await privateOwnerFixture(page)
  await page.addInitScript(()=>{
    const w=window as any
    w.prompts=0; w.removed=0; w.answer='denied'
    const sub={endpoint:'https://fcm.googleapis.com/fcm/send/fake',toJSON:()=>({endpoint:sub.endpoint,keys:{auth:'demo',p256dh:'demo'}}),
      unsubscribe:async()=>{ w.removed++; w.activeSub=null; return true }}
    const registration={active:true,update:async()=>{},pushManager:{
      getSubscription:async()=>w.activeSub,subscribe:async()=>{ w.activeSub=sub;return sub }}}
    Object.defineProperty(window,'PushManager',{value:class {}})
    Object.defineProperty(window,'Notification',{value:{permission:'default',requestPermission:async()=>{w.prompts++;return w.answer}}})
    Object.defineProperty(navigator,'serviceWorker',{value:{ready:Promise.resolve(registration),addEventListener:()=>{},
      register:async()=>registration,getRegistration:async()=>registration}})
  })
  const writes:string[]=[]
  await page.route(url=>url.pathname==='/api/portfolio' && url.searchParams.has('watch'),route=>{
    const r=route.request(),op=new URL(r.url()).searchParams.get('watch')!
    if(op==='status') return route.fulfill({json:{enabled:true,checkedAt:new Date().toISOString(),positions:0,reviews:0,
      publicKey:'fixture',signals:[],alerts:[]}})
    expect(r.method()).toBe('POST')
    writes.push(op)
    if(writes.length===1) return route.fulfill({status:503,json:{error:'unavailable'}})
    return route.fulfill({json:{ok:true}})
  })
  await page.goto('/?tab=portfolio&alerts=1')
  const enable=page.getByRole('button',{name:'Enable browser alerts'})
  await expect(enable).toBeVisible()
  await expect(enable).toBeInViewport()
  expect(await page.evaluate(()=>(window as any).prompts)).toBe(0)
  await enable.click()
  await expect(page.getByText(/Allow notifications for this site/)).toBeVisible()
  expect(writes).toEqual([])
  await page.evaluate(()=>{(window as any).answer='granted'})
  await enable.click()
  await expect(page.getByText(/Could not confirm your notification settings/)).toBeVisible()
  expect(await page.evaluate(()=>(window as any).removed)).toBe(1)
  await enable.click()
  await expect(page.getByText(/Alerts enabled for this browser/)).toBeVisible()
  await page.getByRole('button',{name:'Disable browser alerts'}).click()
  await expect(page.getByText(/Browser alerts disabled on this device/)).toBeVisible()
  expect(writes).toEqual(['subscribe','subscribe','unsubscribe'])
  expect(owner.requests.filter(r=>r.method==='POST')).toEqual([])
})
