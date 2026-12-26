import {readFile} from 'node:fs/promises'
import {expect, test, type Page} from '@playwright/test'
import {privateOwnerFixture} from './private-owner-fixture'

test.use({serviceWorkers:'block'})
const asOf = '2026-12-20T19:00:00.000Z'
const codes: Record<string,[string,string,number]> = {
  nyc:['NY','KNYC',5], chi:['CHI','KMDW',6], mia:['MIA','KMIA',5], lax:['LAX','KLAX',8],
}
function fixture(city:string, multi = true) {
  const [key,station,offset] = codes[city]
  const event = 'KXHIGH'+key+'-26DEC20'
  const close = new Date(Date.UTC(2026,11,21,offset,-1)).toISOString()
  const review = multi ? 'public_inputs_missing' : 'clear'
  const records = ['T30','B30.5','B32.5','B34.5','B36.5','T37'].map((suffix,i)=>({
    type:'decision',version:'weather-outlook-v1',review,station,asOf,close,ticker:event+'-'+suffix,
    minuteAt:asOf,reviewedAt:asOf,quoteAt:asOf,yesBid:0.14,yesAsk:0.16,
    outlookStatus:multi?'ready':'missing_forecast',outlookReview:'clear',
    probs:{minutetemp:i===1?1:0,hybrid:multi?null:i===1?0.5:0.1,astra:multi?null:i===1?0.5:0.1,
      outlook:multi?i===2?0.6:0.08:null},
    privateField:'export-only',
  }))
  return {event,station,asOf,review,records,outlook:{
    method:'multi-model-v1',review:'clear',status:multi?'ready':'missing_forecast',models:5,families:3,weighted:1,
    summary:'Public observations agree.',challenge:'Hourly peaks can be missed.',corroboration:'METAR',brackets:records.map(r=>({ticker:r.ticker,yes:r.probs.outlook})),
  }}
}
async function prepare(page:Page) {
  await privateOwnerFixture(page)
  await page.clock.setFixedTime(new Date(asOf))
  await page.goto('/')
  await page.getByText('Daily high forecasts · Four cities').click()
  await expect(page.getByText(/Up to four paid Astra API requests/)).toBeVisible()
  return page.getByRole('button',{name:'Scan four cities with Astra'})
}

test('owner scan limits concurrency, verifies both forecast methods and expires headlines', async ({page})=>{
  const run = await prepare(page)
  const calls:string[] = []
  let pending=0, max=0
  await page.route('**/api/markets?view=matched*', async route=>{
    const req = route.request()
    expect(req.method()).toBe('POST')
    expect(req.postData()).toBeNull()
    const params = new URL(req.url()).searchParams
    const city=params.get('city')!
    expect([...params]).toEqual([['view','matched'],['city',city],['mode','outlook']])
    calls.push(city)
    max=Math.max(max,++pending)
    await new Promise(resolve=>setTimeout(resolve,80))
    const data = fixture(city,city!=='chi')
    if(city==='chi') {
      const earlier = new Date(Date.parse(asOf)-10000).toISOString()
      data.asOf=earlier
      for(const row of data.records) Object.assign(row,{asOf:earlier,minuteAt:earlier,reviewedAt:earlier,quoteAt:earlier})
    }
    if(city==='mia') data.outlook.families=2
    if(city==='lax') data.records[0].probs.outlook=0.8
    pending--
    await route.fulfill({json:data})
  })
  await expect(run).toBeVisible()
  expect(calls).toEqual([])
  await run.click()
  await expect(page.getByText('Finished · 4 of 4 snapshots')).toBeVisible()
  expect(max).toBe(2)
  expect(calls.sort()).toEqual(['chi','lax','mia','nyc'])
  const ny = page.locator('summary').filter({hasText:'New York (Central Park)'})
  await expect(ny).toContainText('32–33°F · 60% multi-model')
  await expect(page.locator('summary').filter({hasText:'Chicago (Midway)'})).toContainText('30–31°F · 50% hybrid')
  await expect(page.locator('summary').filter({hasText:'Miami'})).not.toContainText('%')
  await expect(page.locator('summary').filter({hasText:'Los Angeles'})).not.toContainText('%')
  await ny.click()
  const table = page.getByRole('table',{name:'Daily high · YES by bracket'})
  await expect(table.getByRole('row')).toHaveCount(7)
  await expect(table.getByRole('row').nth(3).getByRole('cell').first()).toHaveText('60%+45')
  await expect(page.getByText(/Public observations agree/).first()).toBeVisible()
  await expect(page.getByText(/Hourly peaks can be missed/).first()).toBeVisible()
  await expect(page.getByText(/6 of 6 brackets paired with quotes/)).toBeVisible()
  await expect(page.getByText(/NWS comparison · 6 attempted · 0 complete pairs/).first()).toBeVisible()
  await expect(page.getByText(/5 models in 3 families/)).toBeVisible()
  await expect(page.getByText(/export-only/)).toHaveCount(0)
  const save = page.getByRole('button',{name:'Export private JSONL'})
  const download = page.waitForEvent('download')
  await save.click()
  expect((await download).suggestedFilename()).toMatch(/^private-outlook-KNYC-/)
  const all = page.waitForEvent('download')
  await page.getByRole('button',{name:/Export all stations/}).click()
  const file = await all
  expect(file.suggestedFilename()).toMatch(/^private-outlook-cities-/)
  const rows = (await readFile(await file.path(),'utf8')).trim().split('\n').map(line=>JSON.parse(line))
  expect(rows).toHaveLength(24)
  expect(rows.every(r=>r.version==='weather-outlook-v1')).toBe(true)
  expect(rows.slice(0,6).every(r=>r.station==='KMDW')).toBe(true)
  expect(rows.map(r=>r.asOf)).toEqual(rows.map(r=>r.asOf).sort())
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true)
  await page.clock.setFixedTime(new Date(Date.parse(asOf)+91000))
  await expect(ny).toContainText('Snapshot expired')
  await expect(save).toBeVisible()
  expect(calls).toHaveLength(4)
})

test('quota blocks more calls and cancellation discards late responses before restart',async ({page})=>{
  const run = await prepare(page)
  let release!:()=>void
  const hold = new Promise<void>(resolve=>{release=resolve})
  const calls:string[]=[]
  await page.route('**/api/markets?view=matched*', async route=>{
    const city = new URL(route.request().url()).searchParams.get('city')!
    calls.push(city)
    if(calls.length<=2) {
      await hold
      return route.fulfill({json:fixture(city)}).catch(()=>{})
    }
    if(city==='nyc') return route.fulfill({status:429,json:{code:'insufficient_quota'}})
    await new Promise(resolve=>setTimeout(resolve,150))
    const data=fixture(city)
    data.records[0].version='weather-comparison-v1'
    await route.fulfill({json:data})
  })
  await run.click()
  await expect.poll(()=>calls.length).toBe(2)
  await page.getByRole('button',{name:'Cancel scan'}).click()
  await run.click()
  await expect(page.getByText(/Astra API quota unavailable/)).toBeVisible()
  release()
  await expect(page.getByText('Finished · 0 of 4 snapshots')).toBeVisible()
  await expect(page.getByText(/Skipped after/)).toHaveCount(2)
  await expect(page.getByText(/Snapshot could not be verified/)).toBeVisible()
  await expect(page.getByText(/60% multi-model/)).toHaveCount(0)
  expect(calls.sort()).toEqual(['chi','chi','nyc','nyc'])
})

test('no headline for stale inputs, ties, conflicting evidence or inconsistent totals',async ({page})=>{
  const run = await prepare(page)
  await page.route('**/api/markets?view=matched*',async route=>{
    const city = new URL(route.request().url()).searchParams.get('city')!
    const data=fixture(city)
    if(city==='nyc') data.records.forEach(r=>{r.minuteAt='2026-12-20T17:29:00.000Z'})
    if(city==='chi') {
      for(let i=0;i<6;i++) data.outlook.brackets[i].yes=data.records[i].probs.outlook=i<=1?0.4:0.05
    }
    if(city==='mia') data.outlook.status='conflict'
    if(city==='lax') data.outlook.brackets[0].yes=data.records[0].probs.outlook=0.8
    await route.fulfill({json:data})
  })
  await run.click()
  await expect(page.getByText('Finished · 4 of 4 snapshots')).toBeVisible()
  for(const message of ['Evidence could not be verified','Tied forecast','High readings disagree','Inconsistent probabilities'])
    await expect(page.locator('summary').filter({hasText:message})).toBeVisible()
})

async function autoSession(page: Page, failure?: 'quota' | 'provider') {
  const calls: string[] = []
  await privateOwnerFixture(page)
  // Let the lazy owner view mount and render using a running clock. Advance
  // the inter-scan timer without freezing React's startup or input handlers.
  await page.clock.install({time:new Date(asOf)})
  await page.route('**/api/markets?view=matched*', async route => {
    const city = new URL(route.request().url()).searchParams.get('city')!
    calls.push(city)
    if (failure === 'quota') return route.fulfill({status:429,json:{code:'insufficient_quota'}})
    const data = fixture(city)
    if (failure === 'provider') data.outlook.review = 'provider_unavailable'
    const at = await page.evaluate(() => new Date().toISOString())
    data.asOf = at
    data.records.forEach(row => Object.assign(row,{asOf:at,minuteAt:at,reviewedAt:at,quoteAt:at}))
    await route.fulfill({json:data})
  })
  await page.goto('/')
  const panel = page.getByText('Daily high forecasts · Four cities', {exact:true})
  await panel.click()
  await expect(page.getByText(/up to 12 paid Astra requests/)).toBeVisible()
  expect(calls).toHaveLength(0)
  await page.getByRole('button',{name:'Start auto-review'}).click()
  return {calls, panel}
}

test('owner starts at most three automatic sweeps with a 90-second wait between scans', async ({page}) => {
  const {calls} = await autoSession(page)
  for (const round of [1,2]) {
    await expect(page.getByText('Auto-review · '+round+' of 3 complete · Waiting 90 seconds')).toBeVisible()
    await page.clock.fastForward(85000)
    expect(calls).toHaveLength(4 * round)
    await page.clock.fastForward(5001)
  }
  await expect(page.getByText('Auto-review complete · 3 scans')).toBeVisible()
  await page.clock.fastForward(180000)
  expect(calls).toHaveLength(12)
  for (const offset of [0,4,8]) expect(calls.slice(offset,offset+4).sort()).toEqual(['chi','lax','mia','nyc'])
})

test('stopping, collapsing or hiding the weather panel cancels pending auto-reviews', async ({page}) => {
  const {calls, panel} = await autoSession(page)
  const start = page.getByRole('button',{name:'Start auto-review'})
  const waiting = page.getByText(/Waiting 90 seconds/)
  for (const reason of ['stop','collapse','tab','filter']) {
    if (reason !== 'stop') await start.click()
    await expect(waiting).toBeVisible()
    const sent = calls.length
    if (reason === 'stop') await page.getByRole('button',{name:'Stop auto-review'}).click()
    if (reason === 'collapse') {
      await panel.click()
      await expect(waiting).toBeHidden()
      await panel.click()
    }
    if (reason === 'tab') await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', {configurable:true, value:'hidden'})
      document.dispatchEvent(new Event('visibilitychange'))
      Reflect.deleteProperty(document,'visibilityState')
    })
    if (reason === 'filter') {
      const filter = page.getByRole('button',{name:/Likely winners only/})
      await filter.click()
      await expect(panel).toBeHidden()
      await filter.click()
    }
    await expect(start).toBeVisible()
    await page.clock.fastForward(90001)
    expect(calls).toHaveLength(sent)
  }
})

for (const failure of ['quota','provider'] as const) {
  test('an automatic sweep stops on a '+failure+' error without retrying', async ({page}) => {
    const {calls} = await autoSession(page,failure)
    await expect(page.getByText('Auto-review stopped after an error.')).toBeVisible()
    await page.clock.fastForward(180000)
    expect(calls.sort()).toEqual(['chi','nyc'])
  })
}

test('clear Astra stations rank up to five net gaps with YES and NO reasons and expire together',async ({page})=>{
  const run=await prepare(page)
  await page.route('**/api/markets?view=matched*', async route=>{
    const city = new URL(route.request().url()).searchParams.get('city')!
    const data = fixture(city,city!=='chi')
    // Keep the 60% bracket inside the sharp-conflict limit. Chicago uses the NWS hybrid.
    if(city!=='lax') Object.assign(data.records[2],{yesBid:.39,yesAsk:.40})
    if(city==='chi') Object.assign(data.records[1],{yesBid:.31,yesAsk:.32})
    await route.fulfill({json:data})
  })
  await run.click()
  await expect(page.getByText('Finished · 4 of 4 snapshots')).toBeVisible()
  const board = page.getByRole('region',{name:'Astra-reviewed gaps'})
  const rows = board.getByRole('listitem')
  await expect(rows).toHaveCount(5)
  await expect(rows.first()).toContainText('Chicago')
  await expect(rows.first()).toContainText('Lean NO')
  await expect(rows.first()).toContainText('+26.5¢ net')
  await expect(rows.first()).toContainText('NWS hybrid')
  await expect(rows.nth(1)).toContainText('Lean YES')
  await expect(rows.nth(1)).toContainText('+17.5¢ net')
  await expect(board).not.toContainText('Los Angeles')
  await expect(board).toContainText('If the MinuteTemp high holds')
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true)
  await page.clock.setFixedTime(new Date(Date.parse(asOf)+91000))
  await expect(board).toBeHidden()
})

test('Bet details uses the matching Astra snapshot and drops it when the owner stops the scan', async ({page}) => {
  await privateOwnerFixture(page)
  await page.clock.setFixedTime(new Date(asOf))
  await page.route('https://weatheredge.bridgebox.ai/**', route => route.abort())
  const calls: string[] = []
  const scan = fixture('chi')
  scan.records.forEach((row,i) => Object.assign(row, i === 2 ? {yesBid:.39,yesAsk:.40} : {yesBid:.11,yesAsk:.13}))
  // The live model and Astra-reviewed forecast deliberately differ on the
  // same 32–33°F contract. A relabeled live number cannot pass this test.
  const contracts = scan.records.map(({ticker,close,yesBid,yesAsk},i) => {
    const low = 28 + 2*i
    const label = i === 0 ? '29° or below' : i === 5 ? '38° or above' : low+'° to '+(low+1)+'°'
    const model_yes = i === 2 ? .55 : .09, market_yes = (yesBid+yesAsk)/2
    return {ticker,label,status:'active',close_time:close,model_yes,market_yes,gap:model_yes-market_yes,
      strike_type:i === 0 ? 'less' : i === 5 ? 'greater' : 'between',
      floor_strike:i === 0 ? null : i === 5 ? 37 : low, cap_strike:i === 0 ? 30 : i === 5 ? null : low+1,
      yes_bid:yesBid,yes_ask:yesAsk,no_bid:Number((1-yesAsk).toFixed(4)),no_ask:Number((1-yesBid).toFixed(4)),
      conflict:false,pick:null}
  })
  const markets = contracts.map(c => ({...c,event_ticker:scan.event,category:'Weather',title:'Chicago high '+c.label,
    yes_sub_title:c.label,fetched_at:asOf,is_stale:false,open_time:'2026-12-19T15:00:00.000Z',
    rules_primary:'Daily high at Chicago Midway (KMDW) for Dec 20, 2026.',
    yes_bid:c.yes_bid.toFixed(4),yes_ask:c.yes_ask.toFixed(4),no_bid:c.no_bid.toFixed(4),no_ask:c.no_ask.toFixed(4)}))
  await page.route('**/api/markets**', route => {
    const request = route.request(), params = new URL(request.url()).searchParams
    const view = params.get('view'), ticker = params.get('ticker')
    if (request.method() === 'POST') {
      if (view === 'matched' && params.get('mode') === 'outlook') {
        const city = params.get('city')!
        calls.push(city)
        return route.fulfill({json:city === 'chi' ? scan : fixture(city)})
      }
      if (view !== 'weatheredge') calls.push('unexpected '+view)
      return route.fulfill({status:403,json:{}})
    }
    if (!view) return route.fulfill({json:{markets}})
    if (view === 'contract') return route.fulfill({json:{contract:markets.find(m=>m.ticker===ticker),retrieved:asOf}})
    if (view !== 'weather_odds' || ticker !== scan.event) return route.fulfill({status:503,json:{}})
    return route.fulfill({json:{
      event:scan.event,city:{key:'chi',name:'Chicago (Midway)',station:scan.station},contracts,
      climate_day:{date:'2026-12-20',start:'2026-12-20T06:00:00Z',end:'2026-12-21T06:00:00Z'},
      retrieved:asOf,quotes_fetched_at:asOf,terms_verified:true,validation:{status:'research_only'},
      minute_board:{high_f:30.5,markets},sources:{minutetemp:true,kalshi:true,open_meteo:true},
      model:{over:false,readings:'minuteTemp',hours_left:11,current:{source:'minuteTemp',f:30,time:asOf},
        running_high:{lo:29.4,hi:31.6,point:30.5},forecast:{mu:32.5,sigma:1.5,spread:1,models:5}},
    }})
  })
  await page.goto('/')
  await page.getByText('Daily high forecasts · Four cities',{exact:true}).click()
  expect(calls).toEqual([])
  await page.getByRole('button',{name:'Start auto-review'}).click()
  await expect(page.getByText(/Waiting 90 seconds/)).toBeVisible()
  const card = page.getByRole('article',{name:markets[2].title,exact:true})
  await card.getByRole('button',{name:'Review bet'}).click()
  const estimates = page.getByRole('region',{name:'Weather estimates'})
  const review = estimates.getByRole('region',{name:'Astra review for this contract'})
  await expect(review).toContainText('Astra-reviewed')
  await expect(review).toContainText('YES')
  await expect(review).toContainText('60%')
  await expect(review).toContainText('+17.5¢')
  await page.getByRole('button',{name:'Stop auto-review'}).click()
  await expect(review).toHaveCount(0)
  await expect(estimates).toContainText('55%')
  expect(calls.sort()).toEqual(['chi','lax','mia','nyc'])
})
