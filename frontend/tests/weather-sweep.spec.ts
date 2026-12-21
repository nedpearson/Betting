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
