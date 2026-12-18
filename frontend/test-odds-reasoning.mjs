import test from 'node:test'; import assert from 'node:assert/strict';
import {reasonsFor} from './src/oddsReasoning.ts';
const base={city:{station:'KMIA'},contracts:[]};
test('outage vs future',()=>{
 const out=reasonsFor('A',{...base,climate_day:{start:new Date(Date.now()-3600e3).toISOString()},model:{over:false,hours_left:5,running_high:null,current:null,forecast:{mu:75,sigma:1,models:12}}});
 assert.match(out[0],/No station readings/);
 const fut=reasonsFor('A',{...base,climate_day:{start:new Date(Date.now()+3600e3).toISOString()},model:{over:false,hours_left:24,running_high:null,current:null,forecast:{mu:75,sigma:1,models:12}}});
 assert.match(fut[0],/hasn't started/);
});

import { pct, weatherView } from './src/oddsReasoning.ts';
import { priceWeatherContract } from './src/weatherOdds.ts';

const quotes = { ticker: 'A', yes_bid: '0.49', yes_ask: '0.50', no_ask: '0.51', no_bid: '0.50' };
test('display a NO value pick with the NO market probability, gap, ask and fee', () => {
  const row = Object.freeze(priceWeatherContract(quotes, 0.28));
  const v = weatherView(row);
  assert.equal(v.pick, 'NO');
  assert.equal(pct(v.chance), '72%');
  assert.equal(pct(v.market), '50.5%');
  assert.equal(v.gap, -row.gap);
  assert.equal(v.ask, 0.51);
  assert.equal(v.edge, row.edge.no);
  assert.equal(row.model_yes, 0.28);
});

test('YES, no pick and incomplete rows never invent a NO pick or a price', () => {
  const yes = priceWeatherContract(quotes, 0.8);
  assert.equal(weatherView(yes).pick, 'YES');
  assert.equal(weatherView(yes).chance, 0.8);
  assert.equal(weatherView(yes).market, 0.495);
  const neutral = weatherView(priceWeatherContract(quotes, 0.50));
  assert.equal(neutral.pick, null);
  assert.equal(neutral.side, 'YES');
  assert.equal(weatherView({ ...yes, conflict: true }).pick, null);
  const noQuote = weatherView({ ...yes, pick: 'NO', market_yes: null, no_ask: null });
  assert.equal(noQuote.market, null);
  assert.equal(noQuote.gap, null);
  assert.equal(noQuote.ask, null);
  assert.equal(weatherView({ ...yes, model_yes: null }).pick, null);
  assert.equal(pct(null), '—');
  assert.equal(pct(0.99999), '>99.9%');
  assert.equal(pct(0.00001), '<0.1%');
});
