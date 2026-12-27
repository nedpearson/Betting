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

test('exit instructions match the held side, show quantity and separate cash from profit',()=>{
  const exit = {proceeds:6.35,pnl:-1.79};
  const sell = draw(exit,'SELL');
  for (const piece of ['Feb 29, 2028','-3–-2°F','Sell NO','12.37','$6.35','buy YES','Never do both'])
    assert.ok(sell.includes(piece),piece);
  assert.doesNotMatch(sell,/1\.79|op_order_side|op_side|<form|<button/);
  const hold = draw(exit,'HOLD',fixture('KXHIGHCHI-28FEB29-B12.5','Yes'));
  assert.match(hold,/No order is needed/);
  assert.match(hold,/Sell YES/);
  assert.match(hold,/buy NO/);
});

test('no fill, partial depth, open orders and missing evidence have distinct guidance',()=>{
  const empty = draw({available:0});
  assert.match(empty,/Buying YES cannot bypass/);
  assert.doesNotMatch(empty,/enter up to|Alternatively/);
  const partial = draw({available:2.34});
  assert.match(partial,/cover only 2\.34 contracts/);
  assert.doesNotMatch(partial,/net for a full sale/);
  assert.match(draw({reason:'Check open order'},null),/Check existing orders/);
  assert.doesNotMatch(draw({proceeds:5},null),/Sell NO|buy YES|enter up to/);
});
