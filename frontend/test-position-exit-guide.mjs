import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { renderToStaticMarkup } from 'react-dom/server';

const result = await build({ entryPoints:['src/components/PositionExitGuide.tsx'], bundle:true, write:false,
  jsx:'automatic', platform:'node', format:'esm' });
const { holdingMarketUrl, PositionExitGuide } = await import('data:text/javascript;base64,' +
  Buffer.from(result.outputFiles[0].text).toString('base64'));
const fixture = (ticker='KXHIGHDEN-28FEB29-B-2.5', side='No') => ({ bet:{ ticker, side, contracts:12.37 } });
const draw = (exit, action='HOLD', holding=fixture()) =>
  renderToStaticMarkup(PositionExitGuide({holding,exit,action}));

test('weather position opens only the exact public contract for every supported city',()=>{
  for (const [code,slug] of Object.entries({NY:'nyc',CHI:'chicago',LAX:'los-angeles',DEN:'denver',MIA:'miami',AUS:'austin'})) {
    const event = 'KXHIGH'+code+'-28FEB29';
    for (const outcome of ['B-2.5','T48','B51.5']) {
      const ticker = event+'-'+outcome;
      const holding = {...fixture(ticker),market:{ticker,event_ticker:event}};
      const path = 'https://kalshi.com/markets/kxhigh'+code.toLowerCase()+'/highest-temperature-in-'+slug+'/'+event.toLowerCase();
      assert.equal(holdingMarketUrl(holding),path+'?op_market_ticker='+ticker);
    }
  }
});

test('reject invalid calendar days, unsupported contracts, URL injection and mismatched metadata',()=>{
  for (const ticker of ['KXHIGHNY-27FEB29-B61.5','KXHIGHUNK-27DEC20-T71','KXHIGHDEN-27MAR10','KXHIGHMIA-27MAR20-T78?op_side=BUY'])
    assert.equal(holdingMarketUrl(fixture(ticker)),null);
  for (const patch of [{market:{event_ticker:'KXHIGHDEN-28FEB28'}},{row:{ticker:'OTHER'}},{odds:{data:{event:'OTHER'}}}])
    assert.equal(holdingMarketUrl({...fixture(),...patch}),null);
});

test('research positions retain the exact contract link and held quantity without trade instructions',()=>{
  const exit = {proceeds:6.35,pnl:-1.79};
  for(const action of ['SELL','HOLD',null]) {
    const html = draw(exit,action);
    for (const piece of ['Feb 29, 2028','-3–-2°F','12.37 NO held','Contract details','Research only'])
      assert.ok(html.includes(piece),piece);
    assert.doesNotMatch(html,/Sell NO|buy YES|leave your|What to do|1\.79|op_order_side|op_side|<form|<button/i);
  }
});

test('a status string alone never opens an execution guide, including partial bids and disputed forecasts',()=>{
  const h = {...fixture(),weather:true,odds:{data:{validation:{status:'validated'},terms_verified:true,
    partition:'clear'}},snapshot:{modelAvailable:true},settlement:{expected:3}};
  for(const exit of [{available:0},{available:2.34},{proceeds:6}]) {
    const html=renderToStaticMarkup(PositionExitGuide({holding:h,exit,action:'SELL',disputed:true}));
    assert.match(html,/Research only/);
    assert.doesNotMatch(html,/enter up to|Alternatively|SELL|buy YES|Sell NO/);
  }
  assert.match(draw({reason:'Check open order'},null,{...h,resting:true}),/Open orders/);
  assert.match(draw({reason:'Trading closed'},null,{...h,closed:true}),/Trading has closed/);
});
