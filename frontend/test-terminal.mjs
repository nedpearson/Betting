import test from 'node:test';import assert from 'node:assert/strict';
import {price,normalizeEvents,normalizeContract,stationObservation} from './api/_terminal.ts';
test('metadata categories and pagination use provider fields',()=>{const d=normalizeEvents({events:[{event_ticker:'KXABC-TEST',series_ticker:'KXABC',title:'Fixture',category:'New category'}],cursor:'opaque'});assert.equal(d.events[0].category,'New category');assert.equal(d.cursor,'opaque')});
test('missing quotes never become synthetic prices',()=>{const d=normalizeContract({ticker:'KXABC-TEST-X',event_ticker:'KXABC-TEST',yes_bid_dollars:'0.21',yes_ask_dollars:null});assert.equal(d.yes_ask,null);assert.equal(d.no_ask,null);assert.equal(d.spread,null);assert.equal(price(''),null);assert.equal(price('1.5'),null);assert.equal(normalizeContract({ticker:'X',event_ticker:'Y'},'Z'),null)});
test('observations reject future timestamps, invalid units and missing quality',()=>{const now=Date.now(),p={timestamp:new Date(now-1000).toISOString(),temperature:{unitCode:'wmoUnit:degC',value:10,qualityControl:'V'}};assert.equal(stationObservation(p,now).temperature_f,50);assert.equal(stationObservation({...p,timestamp:new Date(now+1000).toISOString()},now),null);assert.equal(stationObservation({...p,temperature:{...p.temperature,qualityControl:null}},now),null)});

import {weatherCityForTicker} from './src/researchContext.ts';
test('weather city routing never substitutes a station for unknown contracts',()=>{
 assert.equal(weatherCityForTicker('KXHIGHNY-26DEC14-T50'),'nyc');
 assert.equal(weatherCityForTicker('KXHIGHCHI-26DEC14-T50'),'chi');
 assert.equal(weatherCityForTicker('KXHIGHDEN-26DEC14-T50'),null);
 assert.equal(weatherCityForTicker('KXLOWNY-26DEC14-T50'),null);
});
