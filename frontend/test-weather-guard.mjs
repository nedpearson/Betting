import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guardWeatherSnapshot, weatherApproved } from './src/weatherGuard.ts';

const now = Date.parse('2026-12-29T12:00:00Z');
const fixture = {
  validation: {status:'validated', version:'candidate', study:'self-reported'},
  terms_verified:true, partition:'clear', city:{station:'KMIA'},
  climate_day:{start:'2026-12-29T05:00Z', end:'2026-12-30T05:00Z'},
  quotes_fetched_at:new Date(now-5000).toISOString(), model:{over:false,readings:'minuteTemp'},
  contracts:[{pick:'NO',model_yes:.10},{pick:'YES',holdReason:'Station conflict'}]
};

test('unapproved API flags cannot promote a weather position or erase a conflict',()=>{
  for(const data of [fixture,{...fixture,model:{over:false},climate_day:{start:'2026-12-30T05:00Z',end:'2026-12-31T05:00Z'}}]){
    assert.equal(weatherApproved(data,now),false);
    const view = guardWeatherSnapshot(data,now);
    assert.equal(view.validation.status,'unapproved');
    assert.deepEqual(view.contracts.map(c=>c.pick),[null,null]);
    assert.equal(view.contracts[0].model_yes,.10);
    assert.equal(view.contracts[1].holdReason,'Station conflict');
    assert.equal(data.contracts[0].pick,'NO');
  }
});

test('screened paper estimates stay available without approval',()=>{
  const data={...fixture,validation:{status:'research_only'},contracts:[{pick:null,heldModelYes:.42}]};
  assert.equal(guardWeatherSnapshot(data,now),data);
  assert.equal(weatherApproved(data,now),false);
  assert.equal(weatherApproved(null,now),false);
});
