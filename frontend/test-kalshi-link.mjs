import test from 'node:test';import assert from 'node:assert/strict';
import {register} from 'node:module';
// The app imports './x' without an extension (Vite resolves it); mirror that for Node.
register('data:text/javascript,'+encodeURIComponent(`export async function resolve(s,c,n){try{return await n(s,c)}catch(e){if(s.startsWith('.')&&!/\\.[a-z]+$/.test(s))return n(s+'.ts',c);throw e}}`));
const {kalshiSeriesUrl,weatherLocationLabel}=await import('./src/marketPresentation.ts');
test('Kalshi link opens the event with the exact bracket selected',()=>{
  assert.equal(kalshiSeriesUrl('KXHIGHNY-26DEC16-B57.5'),'https://kalshi.com/markets/kxhighny/kxhighny-26dec16?op_market_ticker=KXHIGHNY-26DEC16-B57.5');
  assert.equal(kalshiSeriesUrl('KXHIGHMIA-26DEC16-T74'),'https://kalshi.com/markets/kxhighmia/kxhighmia-26dec16?op_market_ticker=KXHIGHMIA-26DEC16-T74');
  assert.equal(kalshiSeriesUrl('FIXTURE-RESEARCH'),'https://kalshi.com/markets/fixture/fixture-research');
  assert.equal(kalshiSeriesUrl('bad ticker'),null);
});
test('weather bets name the city and the station they settle on',()=>{
  assert.equal(weatherLocationLabel('KXHIGHNY-26DEC16-B57.5'),'New York (Central Park) · KNYC station');
  assert.equal(weatherLocationLabel('KXHIGHMIA-26DEC16-B71.5'),'Miami · KMIA station');
  assert.equal(weatherLocationLabel('FIXTURE-OWNER-HOLDING'),null);
});
