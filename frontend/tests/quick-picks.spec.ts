import { test, expect } from '@playwright/test';
import { privateOwnerFixture } from './private-owner-fixture';
test.use({ serviceWorkers:'block' });

test('15-minute owner highlights open first, explain favorites and clear on rollover, failures and pause', async ({page})=>{
  const state = await privateOwnerFixture(page);
  const start = Date.parse('2026-12-20T19:00:00Z');
  await page.clock.setFixedTime(start+310000);
  let epoch = 0, fail = false;
  const book = (series:string,bid:number,ask:number,size:number) => {
    const event_ticker = series+'-TEST'+epoch;
    const fetched_at = new Date(start+310000+900000*epoch).toISOString();
    return {series,fetched_at,market:{ticker:event_ticker+'-15',event_ticker,
      title:series+' next window', status:'active', floor_strike:100+epoch, strike_type:'greater_or_equal',
      rules_primary:'Fixture rules', open_time:new Date(start+900000*epoch).toISOString(),
      close_time:new Date(start+900000*(epoch+1)).toISOString(), quote_source:'orderbook_fp',
      yes_bid:bid.toFixed(4),yes_ask:ask.toFixed(4),no_bid:(1-ask).toFixed(4),no_ask:(1-bid).toFixed(4),
      yes_bid_size:String(size),yes_ask_size:String(size)}};
  };
  await page.route('**/api/markets?view=quarter&series=featured', route=>{
    expect(route.request().method()).toBe('GET');
    const a=book('KXBTC15M',.45,.46,100), b=book('KXETH15M',.6,.62,200);
    return fail ? route.fulfill({status:502,json:{}}) : route.fulfill({json:{fetched_at:a.fetched_at,snapshots:[a,b]}});
  });
  await page.goto('/');
  const board = page.getByRole('region',{name:'15-minute highlights'});
  await expect(board).toBeVisible();
  const btc = board.getByRole('region',{name:'BTC 15-minute market'});
  await expect(btc).toContainText('NO 54.5%');
  await expect(btc).toContainText('55¢');
  await expect(btc.getByLabel('Watch highlight')).toBeVisible();
  const firstUrl='https://kalshi.com/markets/kxbtc15m/btc-15-min/kxbtc15m-test0?op_market_ticker=KXBTC15M-TEST0-15';
  await expect(btc.getByRole('link')).toHaveAttribute('href',firstUrl);
  await expect(board).not.toContainText('Validated pick');
  await expect(board.getByText(/Waiting for an open/)).toHaveCount(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  await btc.getByRole('button',{name:'Review'}).click();
  const panel=board.getByRole('region',{name:'15-minute review', exact:true});
  await expect(panel).toContainText('KXBTC15M-TEST0-15');
  await expect(panel).toContainText('Review with Astra');
  await expect(panel.getByRole('button',{pressed:true})).toHaveCount(0);
  await panel.getByRole('button',{name:/Review YES/}).click();
  await expect(panel.getByRole('link')).toHaveAttribute('href',firstUrl+'&op_order_side=yes');
  epoch=1;
  await page.clock.setFixedTime(start+1210000);
  await expect(panel).toHaveCount(0);
  await expect(btc.getByRole('link')).toHaveAttribute('href',firstUrl.replace('test0','test1').replace('TEST0','TEST1'));
  await expect(btc).toContainText('$101');
  fail=true;
  await expect(board).toContainText('Feed unavailable');
  await expect(board.getByRole('link')).toHaveCount(0);
  await board.getByRole('button',{name:'Pause'}).click();
  await expect(board).toContainText('updates paused');
  expect(state.requests.filter(r=>r.method!=='GET')).toEqual([]);
});

test('shared risk requires four simultaneous favorites and cost warnings cover both sides', async ({page}) => {
  const state = await privateOwnerFixture(page);
  const fetched_at = '2026-12-21T01:55:00Z';
  await page.clock.setFixedTime(new Date(fetched_at));
  const book = (series:string, bid:number, ask:number) => {
    const event_ticker = series + '-TEST';
    return {series, fetched_at, market:{
      ticker:event_ticker+'-00', event_ticker, title:series+' fixture', status:'active', floor_strike:100,
      strike_type:'greater_or_equal', rules_primary:'Fixture rules', quote_source:'orderbook_fp',
      open_time:'2026-12-21T01:45:00Z', close_time:'2026-12-21T02:00:00Z',
      yes_bid:bid.toFixed(4), yes_ask:ask.toFixed(4), no_bid:(1-ask).toFixed(4), no_ask:(1-bid).toFixed(4),
      yes_bid_size:'10', yes_ask_size:'10',
    }};
  };
  const snapshots = [book('KXBTC15M',.64,.65), book('KXETH15M',.33,.35),
    book('KXSOL15M',.98,.99), book('KXXRP15M',.015,.025)];
  await page.route('**/api/markets?view=quarter&series=featured', route => {
    expect(route.request().method()).toBe('GET');
    return route.fulfill({json:{fetched_at,snapshots}});
  });
  await page.goto('/');
  const board = page.getByRole('region',{name:'15-minute highlights'});
  const shared = board.getByRole('complementary',{name:'Shared market risk'});
  await expect(shared).toContainText('60 of 2,527 windows (2.37%)');
  await expect(shared).toContainText('Independent losses would imply 0.10%');
  await shared.getByText('How losses were counted').click();
  await expect(shared.getByText(/1,346 picked/)).toBeVisible();
  await expect(board.getByText(/No profit even on a win/)).toHaveCount(2);
  for (const asset of ['SOL','XRP']) {
    const card = board.getByRole('region',{name:asset+' 15-minute market'});
    await expect(card).toContainText('No profit even on a win');
    await expect(card).not.toContainText('Past wins');
  }
  expect(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1)).toBe(true);

  // All four books remain fresh with valid favorites, but one closes a minute later.
  snapshots[3].market.open_time='2026-12-21T01:46:00Z';
  snapshots[3].market.close_time='2026-12-21T02:01:00Z';
  await expect(shared).toHaveCount(0);
  await expect(board.getByText('Market favorite')).toHaveCount(4);
  snapshots[3] = book('KXXRP15M',.49,.51);
  await expect(board).toContainText('No clear side');
  await expect(shared).toHaveCount(0);
  expect(state.requests.filter(r=>r.method!=='GET')).toEqual([]);
});
