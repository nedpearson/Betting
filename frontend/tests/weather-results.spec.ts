import { test, expect } from '@playwright/test';
import { privateOwnerFixture } from './private-owner-fixture';

test.use({serviceWorkers:'block'});

test('settled city-days explain why a high win rate can still lose after fees',async ({page})=>{
  const owner=await privateOwnerFixture(page);
  const report={
    positions:9,positive:4,negative:1,flat:1,first:'2026-12-01',last:'2026-12-06',
    checkedAt:'2026-12-07T16:00:00Z',realizedMicros:1_000_000,feesMicros:3_000_000,netMicros:-2_000_000,
    payoffs:{gains:8_000_000,losses:10_000_000,best:4_000_000,worst:10_000_000,feeFlips:1},
  };
  let checks=0;
  await page.route('**/api/portfolio?results=weather-payoffs',route=>{
    expect(route.request().method()).toBe('GET');
    ++checks;
    return route.fulfill({json:checks===1 ? report : checks===2 ? {
      ...report,positions:4,negative:0,flat:0,realizedMicros:11_000_000,netMicros:8_000_000,
      payoffs:{...report.payoffs,losses:0,worst:0,feeFlips:0},
    } : {...report,netMicros:1}});
  });
  await page.goto('/?tab=portfolio');
  const card=page.getByRole('region',{name:'Settled weather results'});
  await expect(card).toBeVisible();
  expect(checks).toBe(0);
  await card.getByRole('button',{name:'Check my results'}).click();
  for(const value of ['80.0%','83.3%','$2.00','-$10.00','-$6.00','Fees erased the gain on 1 city-day.'])
    await expect(card).toContainText(value);
  expect(await card.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBeTruthy();
  await card.getByRole('button',{name:'Refresh results'}).click();
  await expect(card).toContainText('Break-even needs both wins and losses.');
  await expect(card).not.toContainText('83.3%');
  await card.getByRole('button',{name:'Refresh results'}).click();
  await expect(card.getByRole('alert')).toBeVisible();
  await expect(card).not.toContainText('100.0%');
  expect(owner.requests.filter(r=>r.path==='/api/orders')).toEqual([]);
});
