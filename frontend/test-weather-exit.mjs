import test from 'node:test';
import assert from 'node:assert/strict';
import { priceExit, compareExit } from './src/weatherExit.ts';
import { heldSettlement } from './src/holdingMath.ts';

const now = Date.parse('2026-06-22T14:00:00Z');
const at = ms => new Date(now + ms).toISOString();
const h = {ticker:'KXHIGHCHI-26JUN22-B77.5',side:'No',contracts:12.37,payout:12.37,
  cost:5.60,realizedPnl:.2,fees:.105,costExcludesFees:true,verifiedAt:at(0)};
const book = {ticker:h.ticker,yes:[[.33,4]],no:[[.64,2.29],[.62,3.23],[.59,12]],
  close_time:at(60000),fetched_at:at(0),feeRate:.07};
const hold = heldSettlement(h,.3,now);

test('fractional NO exit sweeps bids, carries rounding and charges both historical and exit fees once',()=>{
  const sale = priceExit(h,book,now);
  // Gross 1.4656 + 2.0026 + 4.0415. Fees in microdollars 36934 + 53270 + 115992.
  assert.equal(sale.proceeds,7.3035);
  assert.equal(sale.fee,.2062);
  assert.equal(sale.pnl,1.7985);
  assert.equal(compareExit(h,sale,hold).action,'HOLD');
  assert.equal(compareExit(h,sale,heldSettlement(h,.55,now)).action,'SELL');
  assert.deepEqual(compareExit(h,sale,hold).input,{ticker:h.ticker,side:'NO',win:.7,netBid:73035/123700});
});

test('selling YES can reduce a loss, and a higher raw bid can still trail settlement after fees',()=>{
  const bet = {...h,side:'Yes',contracts:4,payout:4,cost:3.5,realizedPnl:0,fees:.04};
  const sale = priceExit(bet,book,now);
  assert.equal(sale.pnl,-2.282);
  assert.equal(compareExit(bet,sale,heldSettlement(bet,.1,now)).action,'SELL');
  assert.equal(compareExit(bet,sale,heldSettlement(bet,.32,now)).action,'HOLD');
  assert.equal(compareExit(bet,sale,heldSettlement(bet,.3145,now)).action,'HOLD');
  assert.equal(compareExit(bet,sale,null),null);
});

test('only fresh short depth permits a liquidity HOLD without a sale result',()=>{
  for (const available of [0,12.36]) {
    const sale = priceExit(h,{...book,no:available ? [[.6,available]] : []},now);
    assert.equal(sale.pnl,null);
    assert.equal(sale.available,available);
    const choice = compareExit(h,sale,hold);
    assert.equal(choice.action,'HOLD');
    assert.equal(choice.input.netBid,null);
    assert.equal(choice.advantage,null);
  }
});

test('the bid P&L and liquidity comparison require the same verified close as the holding',()=>{
  const position = {...h,closeTime:new Date(book.close_time),close_time:'2026-06-22T09:01:00-05:00'};
  assert.equal(priceExit(position,book,now).pnl,1.7985);
  for (const depth of [book,{...book,no:[[.64,1]]},{...book,no:[]}]) {
    for (const patch of [{closeTime:new Date(at(60001))},{closeTime:new Date(NaN)},
      {close_time:at(60001)},{close_time:at(60000).slice(0,-1)}]) {
      const sale=priceExit({...position,...patch},depth,now);
      assert.deepEqual(sale,{pnl:null,reason:'Check closing time'});
      assert.equal(compareExit(position,sale,hold),null);
    }
    for (const patch of [{fetched_at:at(0).slice(0,-1)}, {close_time:at(60000).slice(0,-1)}]) {
      const sale=priceExit(h,{...depth,...patch},now);
      assert.equal(sale.pnl,null);
      assert.equal(compareExit(h,sale,hold),null);
    }
  }
});

test('stale, locked, malformed or mismatched books and unverifiable account data cannot suggest a sale',()=>{
  for (const bad of [{ticker:'other'}, {close_time:at(0)}, {fetched_at:at(-25000)}, {fetched_at:at(6000)},
    {feeRate:null},{feeRate:-1},{yes:[[.36,20]]},{no:[[.63,20],[.64,7]]},{no:[[.64,0]]},
    {no:[[.64,12.369]]},{no:[[.64,10],[.64,6]]},{no:[[NaN,15]]},{no:null}]) {
    const sale = priceExit(h,{...book,...bad},now);
    assert.equal(sale.pnl,null);
    assert.equal(compareExit(h,sale,hold),null);
  }
  for (const bad of [{verifiedAt:at(-90000)},{costExcludesFees:false},{side:null},{fees:null},{payout:13},{realizedPnl:null}])
    assert.equal(priceExit({...h,...bad},book,now).pnl,null);
  assert.equal(priceExit(h,book,now,true).pnl,null);
  assert.equal(priceExit(h,book,now,false,true).pnl,null);
});

test('a sub-millionth difference per contract can matter across the whole holding',()=>{
  const bet = {...h,side:'Yes',contracts:50000,payout:50000,cost:25000,realizedPnl:0,fees:0};
  const sale = priceExit(bet,{...book,yes:[[.50,50000]],no:[]},now);
  const hold = heldSettlement(bet,.4824996,now);
  const result = compareExit(bet,sale,hold);
  assert.equal(sale.pnl,-875);
  assert.equal(hold.expected.toFixed(2),'-875.02');
  assert.equal(result.action,'SELL');
  assert.equal(result.advantage.toFixed(2),'0.02');
  assert.equal(result.input.win,.4824996);
  assert.equal(result.input.netBid,.4825);
  assert.equal(compareExit(bet,sale,heldSettlement(bet,.4825004,now)).action,'HOLD');
});
