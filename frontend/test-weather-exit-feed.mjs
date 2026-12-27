import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({entryPoints:['api/_weather_exit.ts'], bundle:true, platform:'node', format:'esm', write:false});
const {weatherExit} = await import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64'));
const origin = 'https://external-api.kalshi.com/trade-api/v2';
const event = 'KXHIGHCHI-26DEC20', ticker = event + '-B43.5';
const market = {ticker, event_ticker:event, market_type:'binary', status:'active', notional_value_dollars:'1.0000',
  open_time:'2026-12-19T15:00:00Z', close_time:'2026-12-21T05:59:00Z', strike_type:'between', floor_strike:43, cap_strike:44};
const book = {yes_dollars:[['0.1800','20.00'],['0.4100','3.01']], no_dollars:[['0.5250','10.00'],['0.5300','2.17']]};
let clock = Date.parse('2026-12-20T18:00:00Z');

function setup(t) {
  const s = {now:clock+=600_000, calls:[], book, markets:[market], event:{}, series:{ticker:'KXHIGHCHI',fee_type:'quadratic',fee_multiplier:1}};
  t.mock.method(Date, 'now', () => s.now);
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    s.calls.push({url, init});
    const headers = {date:new Date(s.now).toUTCString()};
    if (url === origin+'/series/KXHIGHCHI') return Response.json({series:s.series}, {headers,status:s.seriesStatus??200});
    if (url === origin+'/events/'+event+'?with_nested_markets=true')
      return Response.json({event:{event_ticker:event,series_ticker:'KXHIGHCHI',markets:s.markets,...s.event}}, {headers});
    if (url === origin+'/markets/'+s.ticker+'/orderbook?depth=0')
      return Response.json({orderbook_fp:s.book,ticker:s.responseTicker}, {headers:{...headers,...s.headers},status:s.bookStatus??200});
    throw Error('Unexpected request');
  });
  s.request = async (id=ticker, method='GET') => {
    s.ticker = id;
    const res = {headers:{}, setHeader(k,v){this.headers[k]=v}, status(code){this.code=code;return this}, json(body){this.body=body}};
    await weatherExit({query:{ticker:id},method},res);
    assert.equal(res.headers['Cache-Control'],'private, no-store');
    return res;
  };
  return s;
}

test('full depth is best-first on each held side, with fractional sizes and no NO inversion', async t => {
  const s = setup(t);
  const [a,b] = await Promise.all([s.request(),s.request()]);
  assert.deepEqual(a.body, {ticker, close_time:market.close_time, fetched_at:new Date(s.now).toISOString(),
    yes:[[.41,3.01],[.18,20]], no:[[.53,2.17],[.525,10]], feeRate:.07});
  assert.deepEqual(a.body,b.body);
  assert.equal(s.calls.length,3);
  for (const {init} of s.calls) {
    assert.equal(init.credentials,'omit');
    assert.equal(init.headers,undefined);
    assert.equal(init.redirect,'error');
    assert.equal(init.cache,'no-store');
  }
  s.book = {...book,no_dollars:[]};
  assert.deepEqual((await s.request()).body.no,[]);
  assert.equal(s.calls.length,5);
  s.book = {yes_dollars:[],no_dollars:[]};
  s.markets = [{...market, ticker:event+'-T43', strike_type:'less', floor_strike:null, cap_strike:43}];
  assert.deepEqual((await s.request(event+'-T43')).body.yes,[]);
});

function dailyHigh() {
  return [
    ['T41','less',null,41,'less than 41'],
    ['B41.5','between',41,42,'between 41-42'],
    ['B43.5','between',43,44,'between 43-44'],
    ['B45.5','between',45,46,'between 45-46'],
    ['B47.5','between',47,48,'between 47-48'],
    ['T48','greater',48,null,'greater than 48'],
  ].map(([id,strike_type,floor_strike,cap_strike,phrase]) => ({
    ...market, ticker:event+'-'+id, strike_type, floor_strike, cap_strike,
    rules_primary:'If the maximum temperature recorded at Chicago (CLIMDW) for Dec 20, 2026, is '+
      phrase+'° fahrenheit according to The Weather Company, then the market resolves to Yes.',
  }));
}

test('grouping verifies the entire exclusive settlement ladder without additional requests', async t => {
  const s = setup(t);
  const rows = dailyHigh();
  s.markets = [...rows].reverse();
  s.event = {mutually_exclusive:true};
  const group = {event, outcomes:rows.map(m => m.ticker)};
  assert.deepEqual((await s.request()).body.group,group);
  assert.equal(s.calls.length,3);
  assert.deepEqual((await s.request(rows[0].ticker)).body.group,group);
});

test('uncertain sibling terms suppress hedge credit while preserving the verified held book', async t => {
  const s = setup(t);
  const rows = dailyHigh();
  async function standalone() {
    const response = await s.request();
    assert.equal(response.code,200);
    assert.equal(response.body.ticker,ticker);
    assert.equal('group' in response.body,false);
  }
  s.markets = rows;
  for (const mutually_exclusive of [null,false,1,'true']) {
    s.event = {mutually_exclusive};
    await standalone();
  }
  s.event = {mutually_exclusive:true};
  for (const patch of [{status:'inactive'},{open_time:'2026-12-21T04:00:00Z'}, {result:'no'},
    {settlement_ts:market.open_time}, {close_time:market.open_time}, {market_type:'scalar'},
    {notional_value_dollars:'0.99'}, {notional_value_dollars:null}, {series_ticker:'KXHIGHNY'},
    {event_ticker:'OTHER'}, {rules_primary:rows[0].rules_primary.replace('CLIMDW','CLINYC')},
    {cap_strike:42,ticker:event+'-T42',rules_primary:rows[0].rules_primary.replace('41°','42°')},
    {cap_strike:40,ticker:event+'-T40',rules_primary:rows[0].rules_primary.replace('41°','40°')}]) {
    s.markets = [{...rows[0],...patch}, ...rows.slice(1)];
    await standalone();
  }
  for (const markets of [rows.slice(1),[...rows,rows[0]],[rows[1],...rows.slice(1)]]) {
    s.markets = markets;
    await standalone();
  }
});

test('event overrides take precedence, unknown fees never fall back to a default', async t => {
  const s = setup(t);
  s.seriesStatus = 429;
  assert.equal((await s.request()).body.feeRate,null);
  s.seriesStatus = 200;
  for (const patch of [{ticker:'OTHER'},{fee_type:'flat'},{fee_multiplier:null},{fee_multiplier:-1}]) {
    s.series = {ticker:'KXHIGHCHI',fee_type:'quadratic',fee_multiplier:1,...patch};
    assert.equal((await s.request()).body.feeRate,null);
  }
  s.series.fee_multiplier = .5;
  assert.equal((await s.request()).body.feeRate,.035);
  s.event = {fee_type_override:'quadratic_with_maker_fees', fee_multiplier_override:2};
  assert.equal((await s.request()).body.feeRate,.14);
  delete s.event.fee_type_override;
  assert.equal((await s.request()).body.feeRate,null);
  s.event = {};
  s.now += 61_000;
  s.seriesStatus = 503;
  assert.equal((await s.request()).body.feeRate,null);
});

test('current or malformed weather waivers block fee estimates while preserving bids and group terms', async t => {
  const s = setup(t);
  s.event = {mutually_exclusive:true};
  for (const [expiry, rate] of [[s.now+1000, null], ['bad date', null], [s.now, .07], [s.now-1, .07]]) {
    s.markets = dailyHigh().map(row => row.ticker === ticker ? { ...row,
      fee_waiver_expiration_time: typeof expiry === 'number' ? new Date(expiry).toISOString() : expiry,
    } : row);
    const response = await s.request();
    assert.equal(response.code, 200);
    assert.equal(response.body.group.event, event);
    assert.equal(response.body.feeRate, rate);
    assert.equal(response.body.no.length, 2);
  }
});

test('only valid supported daily highs are read; closed, ambiguous and mismatched contracts fail closed', async t => {
  const s = setup(t);
  for (const id of [ticker+'?x',ticker+'/other',ticker.replace('CHI','BOS'),event,event+'-B43',ticker.replace('DEC20','FEB30'),[ticker]])
    assert.equal((await s.request(id)).code,400);
  assert.equal((await s.request(ticker,'POST')).code,405);
  assert.equal((await s.request(ticker.replace('DEC20','DEC19'))).code,409);
  assert.equal(s.calls.length,0);
  for (const patch of [{ticker:'OTHER'},{event_ticker:'OTHER'},{status:'inactive'},{result:'yes'},{floor_strike:45},
                       {close_time:'2026-12-22T05:59:00Z'},{open_time:market.close_time},{notional_value_dollars:'2.0'}]) {
    s.markets = [{...market,...patch}];
    assert.equal((await s.request()).code,502);
  }
  s.markets = [market,market];
  assert.equal((await s.request()).code,502);
});

test('reject missing, malformed, duplicate, locked, crossed, stale and wrong books', async t => {
  const s = setup(t);
  for (const rows of [undefined,null,[['0.5900','1']],[['0.6100','1']],[['0.5',1]],[['0.50','0']],
                      [['0.5','1'],['0.5000','3']],[['0.0000','30']],[['0.50000','1']],[['0.40','3.111']]]) {
    s.book = {...book,no_dollars:rows};
    assert.equal((await s.request()).code,502);
  }
  s.book = book;
  for (const headers of [{age:'2'},{date:''},{date:new Date(s.now-6000).toUTCString()},{date:new Date(s.now+3000).toUTCString()}]) {
    s.headers = headers;
    assert.equal((await s.request()).code,502);
  }
  s.headers = {};
  s.responseTicker = 'OTHER';
  assert.equal((await s.request()).code,502);
  s.responseTicker = ticker;
  s.bookStatus = 429;
  assert.equal((await s.request()).code,502);
});
