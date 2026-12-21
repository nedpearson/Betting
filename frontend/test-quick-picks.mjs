import test from 'node:test';
import assert from 'node:assert/strict';
import { featured, quarterBoard } from './src/quarterHighlights.ts';
import { featuredSeries } from './api/_terminal.ts';
const at = Date.parse('2026-12-20T21:06:00Z');
const iso = (ms = 0) => new Date(at + ms).toISOString();
const sample = (series, bid, ask, size) => ({
  series, fetched_at: iso(), market: {
    ticker: series+'-20DEC-15', event_ticker: series+'-20DEC', status:'active', rules_primary:'Test only',
    floor_strike:100, strike_type:'greater_or_equal', open_time:iso(-360000), close_time:iso(540000),
    yes_bid:String(bid), yes_ask:String(ask), no_bid:(1-ask).toFixed(4), no_ask:(1-bid).toFixed(4),
    yes_bid_size:String(size), yes_ask_size:String(size), quote_source:'orderbook_fp',
  },
});
test('highlights compare spread then smaller displayed size and keep stable card slots', t => {
  t.mock.method(Date,'now',()=>at);
  assert.deepEqual(featured, featuredSeries);
  const a = sample(featured[0], .65, .67, 200);
  const b = sample(featured[1], .32, .33, 50);
  const c = sample(featured[2], .50, .51, 20);
  const { rows,highlight } = quarterBoard({fetched_at:iso(), snapshots:[c,b,a]},at);
  assert.equal(highlight.series, featured[1]);
  assert.deepEqual(rows.map(r=>r?.favorite),['YES','NO',null,undefined]);
  assert.equal(rows[1].midpoint, .325);
  assert.equal(rows[3],null);
  assert.equal(quarterBoard({fetched_at:iso(),snapshots:[a,a,b]},at).rows[0],null);
});
test('no watch highlight on wide books or final 30s, no quotes from expired or mismatched data', t=>{
  t.mock.method(Date,'now',()=>at);
  const pick = s=>quarterBoard({fetched_at:iso(), snapshots:[s]}, at);
  const row = sample(featured[0], .47, .53, 50);
  assert.equal(pick(row).highlight,undefined);
  const valid = sample(featured[0], .32, .35, 3);
  assert.ok(pick(valid).highlight);
  const change = overrides=>({...valid,market:{...valid.market,...overrides}});
  assert.equal(pick(change({open_time:iso(-870000),close_time:iso(30000)})).highlight,undefined);
  for (const delta of [{yes_bid_size: '0.99'}, {yes_ask_size:'0'}, {status:'paused'}, {no_ask:'0.10'}, {ticker:'DIFFERENT'},
    {rules_primary:''}, {close_time:iso()}, {floor_strike:null}, {open_time:iso(-500)}, {strike_type:'less'}, {quote_source:'list'}]) {
    assert.equal(pick(change(delta)).rows[0], null);
  }
  for (const ms of [-5000,1600]) assert.equal(pick({...valid,fetched_at:iso(ms)}).rows[0],null);
});
