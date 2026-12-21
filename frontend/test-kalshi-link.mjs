import test from 'node:test';import assert from 'node:assert/strict';
import {register} from 'node:module';
// The app imports './x' without an extension (Vite resolves it); mirror that for Node.
register('data:text/javascript,'+encodeURIComponent(`export async function resolve(s,c,n){try{return await n(s,c)}catch(e){if(s.startsWith('.')&&!/\\.[a-z]+$/.test(s))return n(s+'.ts',c);throw e}}`));
const {kalshiSeriesUrl,kalshiEventUrl,weatherLocationLabel}=await import('./src/marketPresentation.ts');
test('Kalshi link opens the event with the exact bracket selected',()=>{
  assert.equal(kalshiSeriesUrl('KXHIGHNY-26DEC16-B57.5'),'https://kalshi.com/markets/kxhighny/kxhighny-26dec16?op_market_ticker=KXHIGHNY-26DEC16-B57.5');
  assert.equal(kalshiSeriesUrl('KXHIGHMIA-26DEC16-T74'),'https://kalshi.com/markets/kxhighmia/kxhighmia-26dec16?op_market_ticker=KXHIGHMIA-26DEC16-T74');
  assert.equal(kalshiEventUrl,kalshiSeriesUrl);
});
test('featured 15-minute links match Kalshi event paths and preserve the full contract and side',()=>{
  for (const [series,slug] of [['KXBTC15M','btc-15-min'],['KXETH15M','eth-15-min'],
    ['KXSOL15M','sol-15-min'],['KXXRP15M','xrp-15-min']]) {
    const eventTicker=series+'-26DEC202045',ticker=eventTicker+'-45';
    const expected='https://kalshi.com/markets/'+series.toLowerCase()+'/'+slug+'/'+eventTicker.toLowerCase()+'?op_market_ticker='+ticker;
    assert.equal(kalshiEventUrl(ticker,{eventTicker}),expected);
    assert.equal(kalshiEventUrl(ticker,{eventTicker,side:'NO'}),expected+'&op_order_side=no');
    assert.equal(kalshiEventUrl(ticker,{eventTicker:series+'-26DEC202030'}),null);
  }
  for (const series of ['KXBTC','KXGOLD15M']) {
    const eventTicker=series+'-26DEC202045';
    assert.equal(new URL(kalshiEventUrl(eventTicker+'-45',{eventTicker})).pathname,
      '/markets/'+series.toLowerCase()+'/'+eventTicker.toLowerCase());
  }
});
test('Miami screenshot contract keeps its city, date, 73–74 bracket and NO side',()=>{
  const url=new URL(kalshiEventUrl('KXHIGHMIA-26DEC19-B73.5',{eventTicker:'KXHIGHMIA-26DEC19',side:'NO'}));
  assert.equal(url.origin,'https://kalshi.com');
  assert.equal(url.pathname,'/markets/kxhighmia/kxhighmia-26dec19');
  assert.equal(url.searchParams.get('op_market_ticker'),'KXHIGHMIA-26DEC19-B73.5');
  assert.equal(url.searchParams.get('op_order_side'),'no');
  assert.equal(url.searchParams.size,2);
});
test('neighboring brackets, days and cities never collapse to the same contract',()=>{
  const tickers=['KXHIGHMIA-26DEC19-B73.5','KXHIGHMIA-26DEC19-B71.5','KXHIGHMIA-26DEC18-B73.5','KXHIGHLAX-26DEC19-B73.5'];
  const urls=tickers.map(ticker=>kalshiSeriesUrl(ticker,{side:'no'}));
  assert.equal(new Set(urls).size,tickers.length);
  for(let i=0;i<tickers.length;i++)assert.equal(new URL(urls[i]).searchParams.get('op_market_ticker'),tickers[i]);
});
test('YES and NO select different sides of the same full contract',()=>{
  const ticker='KXHIGHMIA-26DEC19-B73.5';
  for(const side of ['YES','yes','NO','no']){
    const url=new URL(kalshiSeriesUrl(ticker,{side}));
    assert.equal(url.searchParams.get('op_market_ticker'),ticker);
    assert.equal(url.searchParams.get('op_order_side'),side.toLowerCase());
  }
  for(const side of [undefined,null])assert.equal(new URL(kalshiSeriesUrl(ticker,{side})).searchParams.has('op_order_side'),false);
});
test('authoritative event metadata preserves a multi-segment event',()=>{
  const ticker='FIXTURE-26DEC19-GAME-TEAM',eventTicker='FIXTURE-26DEC19-GAME';
  const url=new URL(kalshiSeriesUrl(ticker,{eventTicker,side:'yes'}));
  assert.equal(url.pathname,'/markets/fixture/fixture-26dec19-game');
  assert.equal(url.searchParams.get('op_market_ticker'),ticker);
  assert.equal(url.searchParams.get('op_order_side'),'yes');
});
test('mismatched or malformed supplied event identity fails closed',()=>{
  const ticker='KXHIGHMIA-26DEC19-B73.5';
  for(const eventTicker of ['KXHIGHMIA-26DEC18','KXHIGHLAX-26DEC19',ticker,'KXHIGHMIA-26DEC1','','KXHIGHMIA--26DEC19','KXHIGHMIA-26DEC19?x=1']){
    assert.equal(kalshiSeriesUrl(ticker,{eventTicker,side:'no'}),null,eventTicker);
  }
});
test('ambiguous and invalid identifiers have no broad event or series fallback',()=>{
  for(const ticker of ['FIXTURE','FIXTURE-RESEARCH','FIXTURE-26DEC19-GAME-TEAM','bad ticker','KXHIGHMIA--B73.5','KXHIGHMIA-26DEC19-','KXHIGHMIA-26DEC19-../OTHER','KXHIGHMIA-26DEC19-B73.5?op_market_ticker=OTHER','KXHIGHMIA-26DEC19-B73.5#OTHER',null,undefined]){
    assert.equal(kalshiSeriesUrl(ticker),null,String(ticker));
  }
  assert.equal(kalshiSeriesUrl('KXHIGHMIA-26DEC19-B73.5',{side:'sell'}),null);
  assert.equal(kalshiSeriesUrl('KXHIGHMIA-26DEC19-B73.5',{side:'BUY_NO'}),null);
});
test('weather bets name the city and the station they settle on',()=>{
  assert.equal(weatherLocationLabel('KXHIGHNY-26DEC16-B57.5'),'New York (Central Park) · KNYC station');
  assert.equal(weatherLocationLabel('KXHIGHMIA-26DEC16-B71.5'),'Miami · KMIA station');
  assert.equal(weatherLocationLabel('FIXTURE-OWNER-HOLDING'),null);
});
