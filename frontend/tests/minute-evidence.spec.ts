import {test, expect} from '@playwright/test'
import {privateOwnerFixture} from './private-owner-fixture'
import {openMoreSection} from './navigation'

test.use({serviceWorkers:'block'})
test('private high warning, model errors and disconnect respect the selected station',async({page,isMobile})=>{
  await privateOwnerFixture(page)
  const retrieved='2026-11-30T19:01:00Z',day='2026-11-30'
  await page.clock.setFixedTime(new Date(retrieved))
  let checks=0
  await page.route('**/api/markets?**',async route=>{
    const p=new URL(route.request().url()).searchParams
    const key=p.get('city'),station=key==='nyc'?'KNYC':'KMDW'
    if(p.get('view')==='station') return route.fulfill({json:{city:{key,station},forecast:[],contracts:[],errors:[],retrieved}})
    if(p.get('view')!=='weatheredge') return route.fallback()
    if(p.get('action')==='ticket') return route.fulfill({status:503,json:{}})
    if(p.get('action')==='audit'){
      checks++
      return route.fulfill({json:{station,status:'RETROSPECTIVE_NOT_CERTIFIED',noaa_station:'USW00094728',
        start:'2026-11-01',end:day,independent_observation_days:14,
        models:[{model:'icon_global',mae_f:1.04,matched_days:11,provider_days:30,conflicting_rows:2,bias_f:-0.1}]}})
    }
    return route.fulfill({json:{station,state:'personal_research',errors:[],retrieved,models:[],
      observation:{time:retrieved,day,high_f:key==='nyc'?54.7:54},scores:[{model:'DWD ICON',days:30,high_mae:1.7}],
      reports:[{date:day,type:'cli',issued:retrieved,max_f:54}]}})
  })
  await page.goto('/')
  await openMoreSection(page,isMobile,'Weather research')
  const panel=page.getByRole('region',{name:'minuteTemp weather intelligence'})
  const run=panel.getByRole('button',{name:'Run 30-day accuracy audit'})
  await expect(panel.getByText(/High needs review · KNYC/)).toBeVisible()
  await expect(panel.getByText(/rounds to 55°F. CLI shows 54°F/)).toBeVisible()
  expect(checks).toBe(0)
  await run.click()
  const table=panel.getByRole('table',{name:'MinuteTemp and NOAA high errors'})
  await expect(table.getByRole('cell')).toHaveText(['1.70°F30 days','1.04°F11 daysBias -0.10°F'])
  await expect(table.getByRole('rowheader')).toContainText('19 unmatched · 2 conflicts')
  await panel.getByRole('button',{name:'Disconnect personal feed'}).click()
  await expect(run).toHaveCount(0)
  await expect(table).toHaveCount(0)
  await panel.getByRole('button',{name:'Connect personal feed'}).click()
  await expect(panel.getByText(/High needs review · KNYC/)).toBeVisible()
  await page.getByRole('combobox',{name:'City',exact:true}).selectOption('chi')
  await expect(panel.getByText(/Rounded highs agree · KMDW/)).toBeVisible()
  await expect(table).toHaveCount(0)
  expect(checks).toBe(1)
})
