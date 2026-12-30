import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const code = await build({entryPoints:['api/_weather_exit.ts'], bundle:true, platform:'node', format:'esm', write:false});
const {positionExit} = await import('data:text/javascript;base64,' + Buffer.from(code.outputFiles[0].text).toString('base64'));
const root = 'https://external-api.kalshi.com/trade-api/v2';
const series = 'KXTEST', event = series+'-28FEB01', ticker = event+'-ABC-1.5';
const market = {ticker, event_ticker:event, market_type:'binary', notional_value_dollars:'1.0000',
  status:'active', open_time:'2028-01-01T00:00:00Z', close_time:'2028-02-01T18:35:45.125-05:00'};
let clock = Date.parse('2028-02-01T12:00:00Z');

function setup(t) {
  const s = {now:clock+=120000, calls:[], market:{...market}, nested:{...market},
    parent:{event_ticker:event,series_ticker:series}, series:{ticker:series,fee_type:'quadratic',fee_multiplier:1},
    book:{yes_dollars:[['0.2830','10.45'],['0.3300','2.50']],no_dollars:[['0.6200','1.23']]},
    headers:{},depth:{}};
  t.mock.method(Date, 'now', () => s.now);
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    s.calls.push({url, options});
    const reply = (payload, extra={}) => Response.json(payload, {headers:{date:new Date(s.now).toUTCString(), ...extra}});
    if (url===root+'/markets/'+ticker) return reply({market:s.market});
    if (url===root+'/events/'+event+'?with_nested_markets=true')
      return reply({event:{markets:[{ticker:event+'-OTHER'},s.nested], ...s.parent}});
    if (url===root+'/series/'+series) return reply({series:s.series});
    if (url===root+'/markets/'+ticker+'/orderbook?depth=0') {
      s.now += s.delay ?? 0;
      return reply({orderbook_fp:s.book,...s.depth},s.headers);
    }
    throw Error('Unexpected request');
  });
  s.request = async (id=ticker, method='GET') => {
    const res = {setHeader(k,v){assert.equal(k,'Cache-Control');assert.equal(v,'private, no-store')},
      status(code){this.code=code;return this}, json(body){this.body=body}};
    await positionExit({method,query:{ticker:id},headers:{cookie:'private',authorization:'never-forward'}},res);
    return res;
  };
  return s;
}

test('price only the requested binary market, with fresh bids in held-side dollars and the full closing timestamp',async t=>{
  const s=setup(t);
  const [a,b]=await Promise.all([s.request(),s.request()]);
  assert.equal(a.code,200);
  assert.deepEqual(a.body,{ticker,open_time:market.open_time,close_time:market.close_time,fetched_at:new Date(s.now).toISOString(),
    yes:[[.33,2.50],[.283,10.45]],no:[[.62,1.23]],feeRate:.07});
  assert.deepEqual(a.body,b.body);
  assert.equal(s.calls.length,4);
  for(const {options:o} of s.calls) {
    assert.equal(o.method??'GET','GET');
    assert.equal(o.credentials,'omit');
    assert.equal(o.headers,undefined);
    assert.equal(o.redirect,'error');
    assert.equal(o.cache,'no-store');
  }
  s.book.no_dollars=[];
  assert.deepEqual((await s.request()).body.no,[]);
  assert.equal(s.calls.length,7);
});

test('reject unsafe paths and methods, keep daily-high strike and date validation',async t=>{
  const s=setup(t);
  for(const id of [null,'..','.',[ticker],ticker+'?x',ticker+'/book',ticker+'%2fbook','KXHIGHCHI-28FEB30-B41.5'])
    assert.equal((await s.request(id)).code,400);
  assert.equal((await s.request(ticker,'POST')).code,405);
  assert.equal((await s.request('KXHIGHCHI-28JAN30-B41.5')).code,409);
  assert.equal(s.calls.length,0);
});

test('reject unsupported payouts, malformed dates, mismatching market, event, series or nested terms',async t=>{
  const s=setup(t);
  for(const patch of [{ticker:'OTHER'},{market_type:'scalar'},{notional_value_dollars:'0.5'},
    {notional_value_dollars:true},{event_ticker:'../x'},{series_ticker:'OTHER'},
    {close_time:'2028-02-02'},{close_time:'2028-02-31T17:00:00Z'},{close_time:'2028-02-02T23:30:00'},
    {open_time:market.close_time},{status:'inactive'}]) {
    s.market={...market,...patch};
    assert.equal((await s.request()).code,502,JSON.stringify(patch));
  }
  s.market=market;
  for(const patch of [{event_ticker:'OTHER'},{series_ticker:'..'},{markets:[market,market]},
    {markets:[{...market,ticker:'OTHER'}]},{markets:[{...market,event_ticker:'OTHER'}]},
    {markets:[{...market,close_time:'2028-02-02T06:30:00Z'}]}]) {
    s.parent={event_ticker:event,series_ticker:series,...patch};
    assert.equal((await s.request()).code,502);
  }
  s.parent={event_ticker:event,series_ticker:series};
  s.series.ticker='OTHER';
  assert.equal((await s.request()).code,502);
});

test('closed or resolved markets never get a new quote, including closure while fetching depth',async t=>{
  const s=setup(t);
  for(const patch of [{status:'closed'},{status:'finalized'},{result:'no'},{close_time:new Date(s.now).toISOString()}]){
    s.market={...market,...patch};
    const r=await s.request();
    assert.equal(r.code,409);
    assert.deepEqual(r.body,{error:'Market closed'});
  }
  assert.equal(s.calls.length,4);
  s.market=market;
  s.now=Date.parse(market.close_time)-150;
  s.delay=300;
  assert.equal((await s.request()).code,409);
});

test('honor overrides and suppress fees for unsupported schedules or possible waivers',async t=>{
  const s=setup(t);
  s.series.fee_type='flat';
  assert.equal((await s.request()).body.feeRate,null);
  s.series.fee_type='quadratic';
  s.parent.fee_multiplier_override=.5;
  assert.equal((await s.request()).body.feeRate,null);
  s.parent.fee_type_override='quadratic_with_maker_fees';
  assert.equal((await s.request()).body.feeRate,.035);
  s.market.fee_waiver_expiration_time=market.close_time;
  assert.equal((await s.request()).body.feeRate,null);
});

test('reject wrong, crossed, stale or unavailable books, including stale parent data',async t=>{
  const s=setup(t);
  for(const depth of [{ticker:'OTHER'},{orderbook_fp:{...s.book,ticker:'OTHER'}},
    {orderbook_fp:{...s.book,no_dollars:[['0.67','2']]}},{orderbook_fp:null}]) {
    s.depth=depth;
    assert.equal((await s.request()).code,502);
  }
  s.depth={};
  s.headers={age:'5'};
  assert.equal((await s.request()).code,502);
  s.headers={};
  s.delay=5100;
  assert.equal((await s.request()).code,502);
});
