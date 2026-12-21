import { expect, test } from '@playwright/test';
import { openMoreSection } from "./navigation";
import { privateOwnerFixture } from './private-owner-fixture';

test.use({ serviceWorkers: 'block' });

test('15-minute research keeps the better market reference and passes aggregate evidence only on request', async ({ page }) => {
  await privateOwnerFixture(page);
  const fetched_at = '2026-12-21T01:55:00Z';
  await page.clock.setFixedTime(new Date(fetched_at));
  const book = (series: string, bid: number, ask: number) => {
    const event_ticker = series + '-26DEC202100';
    return { series, fetched_at, market: {
      ticker: event_ticker + '-00', event_ticker, title: series + ' next window', status: 'active',
      floor_strike: 100, strike_type: 'greater_or_equal', rules_primary: 'Fixture rules', rules_secondary: 'Fixture details',
      open_time: '2026-12-21T01:45:00Z', close_time: '2026-12-21T02:00:00Z', quote_source: 'orderbook_fp',
      yes_bid: bid.toFixed(4), yes_ask: ask.toFixed(4), no_bid: (1 - ask).toFixed(4), no_ask: (1 - bid).toFixed(4),
      yes_bid_size: '10', yes_ask_size: '10', privateNote: 'fixture-secret',
    }};
  };
  const snapshots = [book('KXBTC15M', .64, .65), book('KXETH15M', .3501, .36),
    book('KXSOL15M', .49, .51), book('KXXRP15M', .60, .65)];
  await page.route('**/api/markets?view=quarter&series=featured', route => route.fulfill({json: {fetched_at, snapshots}}));
  const requests: {evidence: string[], baseline?: number}[] = [];
  await page.route('**/api/markets?view=astra', route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({status: 503, json: {code: 'unconfigured'}});
  });
  await page.goto('/');
  const open = (asset: string) => page.getByRole('region', {name: asset + ' 15-minute market'})
    .getByRole('button', {name: 'Review', exact: true}).click();
  const review = page.getByRole('region', {name: '15-minute review', exact: true});
  const forecast = review.getByRole('region', {name: '15-minute research forecast'});
  const probabilities = forecast.getByRole('table', {name: 'Win probabilities'});
  const scores = forecast.getByRole('table', {name: 'Held-out scores'});
  await open('BTC');
  await expect(probabilities.getByRole('columnheader')).toHaveText(['Win chance', 'YES', 'NO']);
  await expect(probabilities.getByRole('cell')).toHaveText([
    '64.50%', '35.50%', '61.45%', '38.55%', '55.7–67.2%', '32.8–44.3%',
  ]);
  await expect(forecast).toContainText('345 matches on 56 days at 5 min to close');
  await expect(forecast).toContainText('The market midpoint scored better on both tests. No proven edge after costs.');
  await expect(scores).toBeHidden();
  await forecast.getByText('Method and held-out scores').click();
  await expect(forecast).toContainText('173,212 observations covered 13,280 distinct contracts over 35 days');
  await expect(scores.getByRole('cell')).toHaveText(['0.15564', '0.15551', '0.46439', '0.46380']);
  await expect(forecast).toContainText('Brier -0.00002 to 0.00027');
  await expect(review.getByRole('button', {pressed: true})).toHaveCount(0);
  expect(requests).toHaveLength(0);
  await review.getByRole('button', {name: 'Review with Astra'}).click();
  await expect(review.getByRole('alert')).toContainText('unavailable');
  expect(requests).toHaveLength(1);
  expect(requests[0].baseline).toBeUndefined();
  const evidence = requests[0].evidence.find(line => line.includes('Research forecast'));
  expect(evidence).toMatch(/Market reference YES 64\.50%.*YES 61\.45%, NO 38\.55%.*55\.7–67\.2%/);
  expect(evidence).toContain('The market midpoint scored better on both tests.');
  expect(JSON.stringify(requests)).not.toMatch(/fixture-secret|owner-fixture|available_cash|fingerprints|cells/);

  await page.setViewportSize({width: 320, height: 720});
  await open('ETH');
  await expect(probabilities.getByRole('cell')).toHaveText([
    '35.505%', '64.495%', '39.64%', '60.36%', '34.0–45.3%', '54.7–66.0%',
  ]);
  await forecast.getByText('Method and held-out scores').click();
  await expect(forecast).toContainText('NO favorites won 190 of 326 matches');
  expect(await forecast.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  for (const asset of ['SOL', 'XRP']) {
    await open(asset);
    await expect(forecast).toHaveCount(0);
    await expect(review.getByRole('button', {pressed: true})).toHaveCount(0);
  }
  await review.getByRole('button', {name: 'Review with Astra'}).click();
  await expect(review.getByRole('alert')).toContainText('unavailable');
  expect(requests).toHaveLength(2);
  expect(requests[1].evidence.join(' ')).not.toContain('Research forecast');
});

test('recurring watch limits the historical forecast to the matching series', async ({page,isMobile})=>{
  await privateOwnerFixture(page)
  const fetched_at = '2026-12-21T01:55:00Z'
  await page.clock.setFixedTime(new Date(fetched_at))
  await page.route('**/api/markets?view=quarter*', route=>{
    const series=new URL(route.request().url()).searchParams.get('series')
    if(!series)return route.fulfill({json:{fetched_at,entries:[['KXBTC15M','BTC'],['KXNEW15M','Other']]}})
    if(series==='featured')return route.fulfill({json:{fetched_at,snapshots:[]}})
    const event_ticker=series+'-26DEC202100'
    return route.fulfill({json:{series,fetched_at,market:{
      ticker:event_ticker+'-00',event_ticker,title:'Watch '+series, status:'active',
      floor_strike:100,strike_type:'greater_or_equal',rules_primary:'Contract rules',
      open_time:'2026-12-21T01:45:00Z',close_time:'2026-12-21T02:00:00Z',quote_source:'orderbook_fp',
      yes_bid:'0.64',yes_ask:'0.65',no_bid:'0.35',no_ask:'0.36',yes_bid_size:'3',yes_ask_size:'5',
    }}})
  })
  await page.goto('/')
  await openMoreSection(page,isMobile,'Browse all markets')
  const panel=page.getByRole('region',{name:'BridgeBox Discover'})
  await panel.getByRole('button',{name:/Watch recurring markets/}).click()
  const series=panel.getByLabel('15 minute series')
  await series.selectOption('KXBTC15M')
  const forecast=panel.getByRole('region',{name:'15-minute research forecast'})
  await expect(forecast).toContainText('345 matches')
  await series.selectOption('KXNEW15M')
  await expect(panel.getByText(/No supported historical forecast/)).toBeVisible()
  await expect(forecast).toHaveCount(0)
})
