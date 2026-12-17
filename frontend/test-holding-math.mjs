import test from 'node:test';import assert from 'node:assert/strict';
import {holdingLive} from './src/holdingMath.ts';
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
