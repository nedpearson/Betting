import {readFile} from 'node:fs/promises'
import {expect, test} from '@playwright/test'
import {openMoreSection} from './navigation'
import {privateOwnerFixture} from './private-owner-fixture'

test.use({serviceWorkers:'block'})
test('weather study needs a click, preserves private JSONL and clears stale results', async ({page,isMobile}) => {
  await privateOwnerFixture(page)
  const event = 'KXHIGHNY-26DEC21'
  const record = {type:'decision', ticker:event+'-T30', yesBid:0.36, yesAsk:0.38, privateField:'only-in-export',
    probs:{minutetemp:0,astra:0.42,hybrid:0.6}}
  const records = [record,
    {...record,ticker:event+'-B30.5',yesBid:0.47,yesAsk:0.49,probs:{minutetemp:1,astra:0.58,hybrid:0.4}},
    ...['B32.5','B34.5','B36.5','T37'].map((suffix, i) => ({
      ...record,ticker:event+'-'+suffix,yesBid:i ? 0.01 : null,yesAsk:i ? 0.03 : null,
      probs:{minutetemp:0,astra:0,hybrid:0},
    })),
  ]
  const calls: string[] = []
  await page.route('**/api/markets?**', async route => {
    const req = route.request()
    const params = new URL(req.url()).searchParams
    const key = params.get('city') || '', view = params.get('view')
    const station = key === 'nyc' ? 'KNYC' : 'KMDW'
    const asOf = new Date().toISOString()
    if (view === 'station') return route.fulfill({json:{
      city:{key,station},forecast:[],contracts:[],errors:[],retrieved:asOf,
    }})
    if (view === 'weatheredge') return route.fulfill({json:{
      station,state:'personal_research',errors:[],models:[],observation:{high_f:52},retrieved:asOf,
    }})
    if (view !== 'matched') return route.fallback()
    expect(req.method()).toBe('POST')
    expect(req.postData()).toBeNull()
    expect([...params.keys()]).toEqual(['view','city'])
    calls.push(key)
    if (calls.length === 2) return route.fulfill({status:429,json:{code:'insufficient_quota'}})
    if (calls.length === 3) return route.fulfill({json:{event,station,asOf,review:'public_inputs_missing',
      records:records.map(r => ({...r,probs:{minutetemp:r.probs.minutetemp,astra:null,hybrid:null}}))}})
    if (calls.length === 5) return route.fulfill({json:{event,station,asOf,review:'clear',
      records:[{...record,ticker:event+'-private-accidental-data'}]}})
    return route.fulfill({json:{event,station,asOf,review:'clear',records}})
  })
  await page.goto('/')
  await openMoreSection(page,isMobile,'Weather research')
  const panel = page.getByRole('region',{name:'minuteTemp weather intelligence'})
  const summary = panel.getByText(/Compare weather forecasts/)
  await summary.click()
  await expect(panel.getByText(/API charges may apply/)).toBeVisible()
  expect(calls).toHaveLength(0)
  const run = panel.getByRole('button',{name:'Compare with Astra'})
  const save = panel.getByRole('button',{name:'Export private JSONL'})
  const table = panel.getByRole('table',{name:'Daily high · YES by bracket'})
  await expect(table).toHaveCount(0)
  await run.click()
  await expect(panel.getByText(/6 attempted · 5 complete pairs/)).toBeVisible()
  await expect(panel.getByText(/Fixed snapshot at/)).toContainText('Run again to refresh')
  await expect(panel.getByText(/Kalshi midpoint \(1\)/)).toBeVisible()
  await expect(table.getByRole('row')).toHaveCount(7)
  await expect(table.getByRole('rowheader')).toContainText(['<30°F','30–31°F','32–33°F','34–35°F','36–37°F','>37°F'])
  const cells = (i:number) => table.getByRole('row').nth(i).getByRole('cell')
  await expect(cells(1)).toHaveText(['0%-37','42%+5','60%+23','37%'])
  await expect(cells(2)).toHaveText(['100%+52','58%+10','40%-8','48%'])
  await expect(cells(3)).toHaveText(['0%','0%','0%','—'])
  await expect(table.getByRole('link')).toHaveCount(0)
  await expect(table.getByRole('button')).toHaveCount(0)
  await expect(panel.getByText(/only-in-export/)).toHaveCount(0)
  expect(await table.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  const download = page.waitForEvent('download')
  await save.click()
  const file = await download
  expect(file.suggestedFilename()).toMatch(/^private-KNYC-.*\.jsonl$/)
  expect(await readFile(await file.path(),'utf8')).toBe(records.map(row=>JSON.stringify(row)+'\n').join(''))
  expect(calls).toEqual(['nyc'])
  await run.click()
  await expect(panel.getByRole('alert')).toContainText('quota')
  await expect(save).toHaveCount(0)
  await expect(table).toHaveCount(0)
  await run.click()
  await expect(save).toBeVisible()
  await expect(panel.getByText(/6 attempted · 0 complete pairs/)).toBeVisible()
  await expect(cells(1)).toHaveText(['0%-37','—','—','37%'])
  await page.getByRole('combobox',{name:'City',exact:true}).selectOption('chi')
  await summary.click()
  await expect(save).toHaveCount(0)
  await expect(table).toHaveCount(0)
  await run.click()
  await expect(panel.getByRole('alert')).toContainText('Export withheld')
  await expect(save).toHaveCount(0)
  await page.getByRole('combobox',{name:'City',exact:true}).selectOption('nyc')
  await summary.click()
  await run.click()
  await expect(panel.getByRole('alert')).toContainText('Export withheld')
  await expect(panel).not.toContainText('private-accidental-data')
  await expect(table).toHaveCount(0)
  await run.click()
  await expect(table).toBeVisible()
  await panel.getByRole('button',{name:'Disconnect personal feed'}).click()
  await expect(summary).toHaveCount(0)
  await expect(table).toHaveCount(0)
  await expect(save).toHaveCount(0)
  expect(calls).toEqual(['nyc','nyc','nyc','chi','nyc','nyc'])
})
