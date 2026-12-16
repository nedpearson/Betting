import test from 'node:test';import assert from 'node:assert/strict';
import {parseVoiceCommand} from './src/voice/commands.ts';
const p=parseVoiceCommand;
test('navigation phrases map to tabs, with natural filler',()=>{
  assert.deepEqual(p('My bets'),{type:'navigate',tab:'portfolio',label:'My bets'});
  assert.equal(p('go to saved').tab,'watchlist');
  assert.equal(p('Hey, can you show me the weather research?').tab,'domains');
  assert.equal(p('take me to find bets').tab,'decision');
  assert.equal(p('open data status').tab,'feeds');
});
test('search and weather-by-city',()=>{
  assert.deepEqual(p('weather in Chicago'),{type:'search',query:'chicago',category:'Weather'});
  assert.deepEqual(p('search for bitcoin'),{type:'search',query:'bitcoin'});
  assert.deepEqual(p('bets on new york'),{type:'search',query:'new york'});
  assert.deepEqual(p('show weather bets'),{type:'category',category:'Weather'});
});
test('utility commands',()=>{
  assert.equal(p('refresh').type,'refresh');assert.equal(p('Refresh prices.').type,'refresh');
  assert.equal(p('clear search').type,'clear');assert.equal(p('what can I say').type,'help');
  assert.equal(p('my balance').type,'account');
});
test('voice never trades',()=>{
  for(const s of ['buy yes on chicago','place a bet','sell my position','bet $20 on Miami','put 5 dollars on yes','cancel order','execute trade'])
    assert.equal(p(s).type,'blocked',s);
});
test('unknown speech is reported, not guessed',()=>{assert.equal(p('banana pancakes').type,'unknown');assert.equal(p('').type,'unknown')});
