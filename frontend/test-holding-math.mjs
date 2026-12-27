import test from 'node:test';import assert from 'node:assert/strict';
import {holdingLive, heldSettlement} from './src/holdingMath.ts';
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,`${a} != ${b}`);
test('YES holding: sell value, change, profit if win and model expectation',()=>{
  const r=holdingLive({side:'Yes',contracts:149.26,cost:33.1975,payout:149.26,yesBid:0.11,yesAsk:0.13,noBid:0.87,noAsk:0.89,modelYes:0.4,marketYes:0.12});
  near(r.sellPrice,0.11);near(r.worthNow,0.11*149.26);near(r.changeIfSold,0.11*149.26-33.1975);
  near(r.profitIfWin,149.26-33.1975);near(r.ourChance,0.4);near(r.kalshiChance,0.12);near(r.expected,0.4*149.26-33.1975);
});
test('NO holding flips chances and falls back to 1 − YES ask for the sell price',()=>{
  const r=holdingLive({side:'No',contracts:10,cost:6,payout:10,yesBid:null,yesAsk:0.3,noBid:null,noAsk:null,modelYes:0.25,marketYes:0.3});
  near(r.sellPrice,0.7);near(r.ourChance,0.75);near(r.kalshiChance,0.7);near(r.avgPaid,0.6);
});
test('missing data never becomes zero',()=>{
  const r=holdingLive({side:null,contracts:null,cost:null,payout:null,yesBid:null,yesAsk:null,noBid:null,noAsk:null,modelYes:null,marketYes:null});
  for(const v of Object.values(r))assert.equal(v,null);
});

const verifiedAt = '2026-12-26T20:00:00Z';
const now = Date.parse(verifiedAt);
const position = { side:'No', contracts:10, payout:10, cost:6.5, costExcludesFees:true,
  fees:.14, realizedPnl:.25, verifiedAt };

test('whole-market settlement nets prior trades and actual fees once, including fractional contracts', () => {
  const no = heldSettlement(position,.241,now);
  near(no.chance,.759);
  near(no.expected,1.2);
  near(no.win,3.61);
  near(no.loss,-6.39);
  const yes = heldSettlement({...position,side:'Yes',contracts:2.5,payout:2.5,cost:1.3125,
    realizedPnl:-.2112,fees:.0144},.6,now);
  near(yes.chance,.6);
  near(yes.expected,-.0381);
  near(yes.expected,yes.chance*yes.win+(1-yes.chance)*yes.loss);
});

test('genuine zeros and probability boundaries survive, absent sides and invalid forecasts do not', () => {
  const flat = {...position, fees:0, realizedPnl:0};
  near(heldSettlement(flat,.35,now).expected,0);
  near(heldSettlement(flat,1,now).expected,-6.5);
  near(heldSettlement(flat,0,now).expected,3.5);
  for (const p of [undefined,null,-.02,1.2,NaN,Infinity,'0.4'])
    assert.equal(heldSettlement(flat,p,now),null);
  for (const side of [null,'Unknown']) assert.equal(heldSettlement({...flat,side},.3,now),null);
});

test('missing, ambiguous or stale money leaves the probability intact without fabricating net outcomes', () => {
  for (const change of [{fees:null},{fees:-.15},{fees:NaN},{realizedPnl:null},{costExcludesFees:false},
    {costExcludesFees:undefined},{cost:-1},{cost:11},{cost:null},{contracts:0},{contracts:null},{payout:11},
    {verifiedAt:null},{verifiedAt:new Date(now-90000).toISOString()},{verifiedAt:new Date(now+5001).toISOString()}]) {
    const s = heldSettlement({...position,...change},.241,now);
    near(s.chance,.759);
    assert.deepEqual([s.expected,s.win,s.loss],[null,null,null]);
    assert.ok(s.reason);
  }
});
