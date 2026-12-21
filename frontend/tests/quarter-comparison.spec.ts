import { expect, test } from '@playwright/test';
import { privateOwnerFixture } from './private-owner-fixture';

test.use({ serviceWorkers:'block' });

test('quick reviews compare the favorite with matched history and send only public evidence on request', async ({page}) => {
  await privateOwnerFixture(page);
  const fetched_at = '2026-12-21T01:55:00Z';
  await page.clock.setFixedTime(new Date(fetched_at));
  const book = (series:string, bid:number, ask:number) => {
    const event_ticker = series+'-26DEC202100';
    return {series, fetched_at, market:{
      ticker:event_ticker+'-00', event_ticker, title:series+' next window', status:'active',
      floor_strike:100, strike_type:'greater_or_equal', rules_primary:'Fixture rules',
      open_time:'2026-12-21T01:45:00Z', close_time:'2026-12-21T02:00:00Z', quote_source:'orderbook_fp',
      yes_bid:bid.toFixed(4), yes_ask:ask.toFixed(4), no_bid:(1-ask).toFixed(4), no_ask:(1-bid).toFixed(4),
      yes_bid_size:'100', yes_ask_size:'100', privateNote:'never-forward-this',
    }};
  };
  const snapshots = [book('KXBTC15M', .64, .65), book('KXETH15M', .49, .51)];
  await page.route('**/api/markets?view=quarter&series=featured', route => route.fulfill({json:{fetched_at,snapshots}}));
  const requests: {evidence: string[]}[] = [];
  await page.route('**/api/markets?view=astra', route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({status:503,json:{code:'unconfigured'}});
  });
  await page.goto('/');
  const review = page.getByRole('region',{name:'15-minute review',exact:true});
  const history = review.getByRole('region',{name:'Favorite price and history'});
  const open = (asset:string) => page.getByRole('region',{name:asset+' 15-minute market'})
    .getByRole('button',{name:'Review',exact:true}).click();
  const btc = page.getByRole('region',{name:'BTC 15-minute market'});
  await expect(btc).toContainText('Break-even 67.5%');
  await expect(btc).toContainText('Past wins 64.09% (181)');
  await open('BTC');
  await expect(history).toContainText('BTC · YES favorite');
  for (const value of ['64.5%','65¢','67.5%','5 min left','60% to <70%','paper net','3.4 percentage points below','No historical depth'])
    await expect(history).toContainText(value);
  await expect(history).toContainText(/\d+\/[1-9]\d* wins/);
  expect(await history.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await expect(review.getByRole('button',{pressed:true})).toHaveCount(0);
  expect(requests).toHaveLength(0);
  await review.getByRole('button',{name:'Review with Astra'}).click();
  await expect(review.getByRole('alert')).toContainText('unavailable');
  expect(requests[0].evidence.at(-1)).toMatch(/break-even 67\.5%.*wins.*paper net.*No historical depth/);
  await open('ETH');
  await expect(history).toContainText('Neither side has a bid above 50¢');
  await expect(history).not.toContainText('paper net');
  await review.getByRole('button',{name:'Review with Astra'}).click();
  await expect(review.getByRole('alert')).toContainText('unavailable');
  expect(requests).toHaveLength(2);
  expect(requests[1].evidence.at(-1)).toContain('No historical comparison');
  expect(JSON.stringify(requests)).not.toMatch(/never-forward-this|owner-fixture|available_cash/);
});
