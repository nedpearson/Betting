import test from 'node:test';
import assert from 'node:assert/strict';
import { positionOffset } from './src/positionOffset.ts';

const now = Date.parse('2026-12-26T15:59:00Z');
const at = delta => new Date(now + delta).toISOString();
const holding = {ticker:'KXHIGHCHI-26DEC26-B44.5',side:'No',contracts:12.37,payout:12.37,
  cost:5.6,realizedPnl:.2,fees:.105,costExcludesFees:true,verifiedAt:at(0)};
const book = {ticker:holding.ticker,yes:[[.33,4]],no:[[.64,2.29],[.62,3.23],[.59,12],[.51,80]],
  close_time:at(60000),fetched_at:at(-1000),feeRate:.07};

test('a full NO sale consumes three bid levels, using the marginal bid for the YES cap',()=>{
  const quote = positionOffset({...holding,closeTime:new Date(book.close_time)},book,now);
  assert.equal(quote.type,'offer');
  assert.equal(quote.side,'NO');
  assert.equal(quote.opposite,'YES');
  assert.equal(quote.quantity,12.37);
  assert.equal(quote.remaining,0);
  assert.equal(quote.sellLimit,.59);
  assert.equal(quote.buyLimit,.41);
  assert.ok(Math.abs(quote.avgSell - 7.5097 / 12.37) < 1e-12);
  assert.equal(quote.avgBuy + quote.avgSell,1);
  assert.equal(quote.fee,.2062);
  assert.equal(quote.proceeds,7.3035);
  assert.equal(quote.pnl,1.7985);
  assert.equal(quote.at,now-1000);
});

test('YES on a non-weather ticker uses only YES bids, down to exact hundredths and subcent ticks',()=>{
  const ticker='OTHER-26DEC26-T5';
  const h={...holding,ticker,side:'Yes',contracts:.3,payout:.3,cost:.12};
  const b={...book,ticker,yes:[[.7251,.1],[.7134,.2],[.3,10]],no:[]};
  const quote=positionOffset(h,b,now);
  assert.equal(quote.side,'YES');
  assert.equal(quote.opposite,'NO');
  assert.equal(quote.quantity,.3);
  assert.equal(quote.remaining,0);
  assert.equal(quote.sellLimit,.7134);
  assert.equal(quote.buyLimit,.2866);
  assert.ok(Math.abs(quote.avgBuy-.2827) < 1e-12);
});

test('a partial book quotes the available slice only, with no whole-position P&L',()=>{
  const quote=positionOffset(holding,{...book,no:[[.65,.1],[.6,.2]],feeRate:0},now);
  assert.equal(quote.type,'offer');
  assert.equal(quote.quantity,.3);
  assert.equal(quote.remaining,12.07);
  assert.equal(quote.buyLimit,.4);
  assert.equal(quote.sellLimit,.6);
  assert.equal(quote.proceeds,.185);
  assert.equal(quote.fee,0);
  assert.equal(quote.pnl,null);
  assert.equal(positionOffset(holding,{...book,no:[[.65,.1]],feeRate:null},now).type,'blocked');
});

test('never suggest buying the opposite side when the held side has no usable bid',()=>{
  for (const [b,reason] of [[undefined,'Checking bids…'],[null,'Bids unavailable'],
    [{...book,no:[]},'No bids'],[{...book,ticker:'WRONG'},'Bids unavailable']]) {
    assert.deepEqual(positionOffset(holding,b,now),{type:'blocked',reason});
  }
  assert.deepEqual(positionOffset(holding,book,now,true),{type:'blocked',reason:'Trading closed'});
  assert.deepEqual(positionOffset(holding,book,now,false,true),{type:'blocked',reason:'Check open order'});
});

test('block stale or mismatched quotes, crossed books, and missing position verification',()=>{
  for (const patch of [{fetched_at:at(-25000)},{fetched_at:at(5001)},{fetched_at:at(0).slice(0,-1)},
    {close_time:at(0)},{close_time:'invalid'},{yes:[[.36,2]]},{yes:[[.37,2]]},
    {no:[[.6,.123]]},{no:[[.6,3],[.7,5]]},{feeRate:null}])
    assert.equal(positionOffset(holding,{...book,...patch},now).type,'blocked',JSON.stringify(patch));
  for (const patch of [{side:null},{contracts:12.371,payout:12.371},{verifiedAt:at(-90000)},
    {fees:null},{cost:null},{closeTime:new Date(at(60001))},{close_time:at(61000)}])
    assert.equal(positionOffset({...holding,...patch},book,now).type,'blocked',JSON.stringify(patch));
});
