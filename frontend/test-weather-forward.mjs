import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {CITIES} from './src/weatherOdds.ts';
import {schedule} from './scripts/weather-history.mjs';
import {captureWeather, settleWeather, weatherSnapshot, weatherSettlement} from './scripts/weather-forward.mjs';

// Public KXHIGHNY-26DEC16 example from the frozen study. Only the relevant
// archived forecast interval, cutoff candle and contract terms are needed.
const plan = schedule('2026-12-16', CITIES.nyc);
const {settledAt, high, highSettledAt, outcome, ...expected} =
  JSON.parse(readFileSync(new URL('./scripts/sample/model-inputs.json',import.meta.url))).weather
    .find(row=>row.ticker==='KXHIGHNY-26DEC16-B57.5');
const final = {settledAt,high,highSettledAt,outcome};
const prior = {
  temperature_2m_gfs_global:[59.2,59.4,59.5,59.5,59.1,59.7,59.7,59.4,59,59,59.3,59,58.5,58.6,57.8,56,53.8,53.3,52.3,52.5,52.9,51.7,51.2,50.4,47.1,45.5,43.3,40.3,42.4,43.1,42.9,42.6,41.2,39.4,38.3,38.1,38.4,38.3,38.2,38.1,37.9],
  temperature_2m_ecmwf_ifs025:[59.8,60.5,61.4,62.1,62.4,62.4,62.4,62.4,62,61.5,60.6,59.6,58.7,58.7,58.8,58.1,55.6,52.1,49.2,47.6,46.6,45.7,44.7,43.7,43,42.6,42.4,42.3,42.6,42.9,42.8,41.8,40.4,39.3,39,38.9,38.7,38.1,37.4,36.7,36.2],
  temperature_2m_icon_global:[60,59.9,59.9,60,59.9,59.5,60,60.7,60.5,60,59.5,59,58.5,58.1,57.7,57.4,57,57,56.3,55.4,54.1,51.8,51.2,50.3,49.6,45.4,43.3,41.6,40.3,41.5,43.1,41.8,40,38.4,37.6,37.6,37.8,37.8,37.8,37.6,37.3],
};
const newer = {
  temperature_2m_gfs_global:[59.8,58.8,58.5,58.9,59.2,58.9,57.9,57.9,57.2,56.5,55.2,52.8,51.9,53.1,53,52.7,51.5,50.6,48.6,45.5,43.4,39.9,39.9,42,42.9,42.2,40.9,39.3,38.1,38.1,38.3,38.1,38.1,38,37.8],
  temperature_2m_ecmwf_ifs025:[63.2,62.4,61.4,60.3,59.4,58.6,57.8,57,56.4,55.8,55.2,54.6,53.5,51.4,48.7,46.5,45.4,45,44.4,43.3,42.2,41.4,41.3,41.7,41.7,40.9,39.9,39.1,38.7,38.3,38,37.5,37,36.4,35.8],
  temperature_2m_icon_global:[59.3,61,61.4,60.7,59.7,59,58.4,57.7,57.5,57.3,56.8,56.8,56.3,55.7,54.4,51.8,50.3,49.6,47.8,44.5,43,41.5,41.3,42.9,43.2,41.4,40.3,39,38,38.1,38.4,38.6,38.6,38.4,38.1],
};

function forecast(hour,temps) {
  const start=Date.UTC(2026,11,15,hour);
  const time=temps.temperature_2m_gfs_global.map((_,i)=>new Date(start+i*3600000).toISOString().slice(0,16));
  return {
    latitude:40.826553,longitude:-73.94531,utc_offset_seconds:0,
    hourly:{time,...structuredClone(temps)},
    hourly_units:Object.fromEntries(Object.keys(temps).map(k=>[k,'°F'])),
  };
}
function fixture() {
  const markets=['T57','B57.5','B59.5','B61.5','B63.5','T64'].map((key,i)=>({
    ticker:plan.event+'-'+key, event_ticker:plan.event, market_type:'binary',
    rules_primary:'(CLINYC) ... according to The Weather Company,',
    open_time:'2026-12-15T15:00:00Z', close_time:expected.close,
    strike_type:i===0?'less':i===5?'greater':'between',
    floor_strike:[null,57,59,61,63,64][i], cap_strike:[57,58,60,62,64,null][i],
  }));
  const candles={
    adjusted_end_ts:plan.now/1000, market_tickers:markets.map(m=>m.ticker),
    market_candlesticks:[[.15,.16],[.81,.85],[0,.02],[0,.01],[0,.01],[0,.01]].map(([bid,ask])=>[{
      end_period_ts:plan.now/1000, yes_bid:{close_dollars:bid.toFixed(4)}, yes_ask:{close_dollars:ask.toFixed(4)},
    }]),
  };
  return [{markets},candles,forecast(12,prior),forecast(18,newer)];
}
function finalized() {
  const [listing]=fixture();
  for (const m of listing.markets) Object.assign(m,{
    status:'finalized', settlement_ts:settledAt, expiration_value:high.toFixed(2),
    result:m.ticker===expected.ticker?'yes':'no',
  });
  return listing;
}

test('capture is identical to the frozen inputs and never reads a label or final price',()=>{
  const inputs=fixture();
  for(const m of inputs[0].markets) {
    for(const k of ['status','result','settlement_ts','expiration_value','yes_bid_dollars','yes_ask_dollars','last_price_dollars'])
      Object.defineProperty(m,k,{get(){throw Error('Forbidden field '+k)}});
  }
  assert.deepEqual(weatherSnapshot(plan,...inputs),expected);
});

test('exact quotes, provider, complete forecasts, location and both vintages are required',()=>{
  for (const corrupt of [
    ([,c])=>{for(const bars of c.market_candlesticks) bars[0].end_period_ts-=3600},
    ([l])=>{l.markets[0].rules_primary='Different settlement source'},
    ([l])=>{l.markets.splice(1,1)},
    ([,,p])=>{p.hourly.temperature_2m_gfs_global.pop()},
    ([,,,n])=>{n.latitude=33},
    ([,,,n])=>{n.hourly_units.temperature_2m_icon_global='°C'},
    ([,,,n])=>{n.hourly.time[0]=plan.run},
  ]) {
    const inputs=fixture(); corrupt(inputs);
    assert.throws(()=>weatherSnapshot(plan,...inputs));
  }
});

test('settlement waits for all brackets and validates exact highs, timestamps and labels',()=>{
  const now=Date.parse(highSettledAt)+60000;
  const listing=finalized();
  assert.deepEqual(weatherSettlement(expected,listing,now),final);
  listing.markets[0].status='closed';
  assert.equal(weatherSettlement(expected,listing,now),null);
  for(const change of [{result:'yes'},{settlement_ts:expected.asOf},{expiration_value:'57° to 58°'}]){
    const altered=finalized();
    Object.assign(altered.markets[0],change);
    assert.throws(()=>weatherSettlement(expected,altered,now));
  }
});

test('capture and settlement are separate read-only requests to public endpoints',async t=>{
  const data=fixture();
  const urls=[...plan.sources,plan.sources[2].replace('T12:00','T18:00')];
  const calls=[];
  t.mock.method(Date,'now',()=>plan.now);
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    calls.push(url);
    assert.equal(opts.method??'GET','GET');
    assert.equal(opts.headers,undefined);
    return Response.json(data[urls.indexOf(url)]);
  });
  await assert.rejects(captureWeather('2026-12-17','nyc'),/cutoff/);
  await assert.rejects(captureWeather('2026-02-30','nyc'),/date/);
  await assert.rejects(captureWeather('2026-12-16','den'),/city/);
  assert.deepEqual(await captureWeather('2026-12-16','nyc'),expected);
  assert.equal(await settleWeather(expected),null);
  assert.deepEqual(calls,urls);
  Date.now.mock.mockImplementation(()=>Date.parse(highSettledAt)+60000);
  data[0]=finalized();
  assert.deepEqual(await settleWeather(expected),final);
  assert.deepEqual(calls.slice(4),[urls[0]]);
});
