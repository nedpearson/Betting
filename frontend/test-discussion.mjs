import test from 'node:test';import assert from 'node:assert/strict';import {triage,comparisonCandidates} from './api/_discussion.ts';
test('comment triage deduplicates, rejects future dates and never assigns probability weight',()=>{const now=Date.parse('2026-12-14T05:00:00Z');const createdAt='2026-12-14T04:00:00Z';const a=triage([{id:'1',body:'Check this source https://example.com/forecast',createdAt},{id:'2',body:'CHECK THIS SOURCE https://example.com/forecast',createdAt},{id:'3',body:'Guaranteed win',createdAt},{id:'4',body:'future',createdAt:'2027-01-01T00:00:00Z'}],now);assert.equal(a.comments.length,2);assert.equal(a.excluded,2);assert.ok(a.comments.every(x=>x.probability_weight===0));assert.equal(a.comments[0].classification,'CHECKABLE_LEAD');assert.ok(a.comments[1].flags.some(x=>x.includes('certainty')))});

test('public comparison candidates exclude closed, duplicate and invalid events',()=>{
 const e={slug:'example-open',title:'Open example',active:true,closed:false,endDate:'2026-12-15T12:00:00Z'};
 assert.deepEqual(comparisonCandidates({events:[e,e,{...e,slug:'closed',closed:true},{...e,slug:'../bad'}]}),[{slug:e.slug,title:e.title,end_date:e.endDate}]);
});
