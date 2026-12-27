import { expect, test, type Page } from '@playwright/test';
import { isOwnerSession, ownerSession, privateOwnerFixture } from './private-owner-fixture';

test.use({serviceWorkers:'block'});
const stamp = '2026-12-27T16:00:00.000Z';
const row = { ticker:'KXHIGHCHI-26DEC27-B43.5', side:'NO', contracts:8.1, remaining:4.25,
  sold:3.85, fees:.05, proceeds:2.16, lastLimit:.551, updatedAt:stamp, status:'OPEN', pnl:null };

async function fixture(page:Page) {
  const owner = await privateOwnerFixture(page);
  await page.clock.install({time:new Date(stamp)});
  const state = {enabled:true, checkedAt:stamp as string|null, rows:[
    row, {...row,ticker:'KXHIGHCHI-26DEC27-B45.5',status:'CLOSED',sold:8.1,remaining:0,proceeds:4.12,pnl:-.537},
    {...row,ticker:'KXHIGHLAX-26DEC26-B60.5',side:'YES',status:'SETTLED',sold:0,remaining:0,proceeds:0,pnl:1.4,lastLimit:null},
  ]};
  const track = {reads:0, posts:[] as unknown[], failed:false, release:null as null|(()=>void), delay:false};
  await page.route('**/api/portfolio**',async route => {
    const req=route.request(), watch=new URL(req.url()).searchParams.get('watch');
    if (watch==='paper' && req.method()==='GET') track.reads++;
    else if (watch==='paper-state' && req.method()==='POST') {
      const body=req.postDataJSON();
      track.posts.push(body);
      if (track.delay) await new Promise<void>(resolve=>{track.release=resolve;});
      if (!track.failed) state.enabled=body.enabled;
    } else return route.fallback();
    return route.fulfill(track.failed ? {status:503,json:{}} : {json:state});
  });
  const panel=page.getByRole('region',{name:'Paper exits',exact:true});
  return {owner,track,state,panel};
}

test('paper exit ledger shows independent net results and only changes the simulation setting',async ({page})=>{
  const {owner,track,panel}=await fixture(page);
  await page.goto('/?tab=portfolio&paper=1');
  await expect(panel).toContainText('Running');
  await expect(panel).toContainText('Reduce risk');
  await expect(panel).toContainText('at most one sale per position');
  await expect(panel).toContainText('Net proceeds $6.28');
  await expect(panel).toContainText('Final P&L +$0.86');
  const ledger=panel.getByRole('table',{name:'Paper exit history'});
  await expect(ledger).toBeHidden();
  await panel.getByText('Simulated positions (3)').click();
  const rows=ledger.locator('tbody tr');
  await expect(rows).toHaveCount(3);
  for (const text of ['OPEN','3.85 / 8.1','4.25','55.1¢','$0.05','$2.16','Pending']) await expect(rows.first()).toContainText(text);
  await expect(rows.nth(1)).toContainText('−$0.54');
  await expect(rows.nth(2)).toContainText('+$1.40');
  expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth+1)).toBe(true);
  track.delay=true;
  await panel.getByRole('button',{name:'Pause paper exits'}).click();
  await expect(panel.getByRole('button')).toBeDisabled();
  await expect.poll(()=>track.posts.length).toBe(1);
  track.delay=false;
  track.release!();
  await expect(panel.getByRole('status')).toContainText('Paused');
  await panel.getByRole('button',{name:'Resume paper exits'}).click();
  await expect(panel).toContainText('Running');
  expect(track.posts).toEqual([{enabled:false},{enabled:true}]);
  expect(owner.requests.filter(r=>r.method!=='GET')).toEqual([]);
});

test('a client cannot load the owner paper ledger by URL',async ({page})=>{
  const unexpected:string[]=[];
  await page.route('**/api/**',route=>{
    if (isOwnerSession(route)) return route.fulfill({json:{user:{...ownerSession.user,role:'client',status:'pending'}}});
    unexpected.push(route.request().url());
    return route.abort();
  });
  await page.goto('/?tab=portfolio&paper=1');
  await expect(page.getByRole('heading',{name:'Awaiting approval'})).toBeVisible();
  await expect(page.getByRole('region',{name:'Paper exits'})).toHaveCount(0);
  expect(unexpected).toEqual([]);
});

test('paper state is opt-in without weather, polls only while visible and clears stale and failed copies',async ({page})=>{
  const {owner,track,state,panel}=await fixture(page);
  await page.goto('/?tab=portfolio');
  await expect(page.getByRole('region',{name:'Current bets',exact:true})).toBeVisible();
  await expect(panel).toHaveCount(0);
  expect(track.reads).toBe(0);
  await page.goto('/?tab=portfolio&paper=1');
  await expect(panel).toContainText('Running');
  const before=track.reads;
  await page.clock.fastForward(31000);
  await expect.poll(()=>track.reads).toBeGreaterThan(before);
  const hidden=async (value:boolean)=>page.evaluate(h=>{
    Object.defineProperty(document,'hidden',{configurable:true,value:h});
    document.dispatchEvent(new Event('visibilitychange'));
  },value);
  await hidden(true);
  const reads=track.reads;
  await page.clock.fastForward(61000);
  expect(track.reads).toBe(reads);
  await hidden(false);
  await expect(panel).toContainText('Waiting for a fresh check');
  await expect(panel).not.toContainText('$6.28');
  state.checkedAt=await page.evaluate(()=>new Date().toISOString());
  await page.clock.fastForward(31000);
  await expect(panel).toContainText('$6.28');
  track.failed=true;
  await panel.getByRole('button',{name:'Pause paper exits'}).click();
  await expect(panel).toContainText('Could not confirm');
  await expect(panel).not.toContainText('$6.28');
  await page.clock.fastForward(31000);
  await expect(panel).toContainText('Paper status unavailable');
  expect(track.posts).toEqual([{enabled:false}]);
  track.failed=false;
  state.checkedAt=await page.evaluate(()=>new Date().toISOString());
  await page.clock.fastForward(31000);
  await expect(panel).toContainText('$6.28');
  await page.evaluate(()=>window.dispatchEvent(new Event('boi:identity-changed')));
  await expect(panel).not.toContainText('$6.28');
  const stopped=track.reads;
  await page.clock.fastForward(31000);
  expect(track.reads).toBe(stopped);
  expect(owner.requests.filter(r=>r.method!=='GET')).toEqual([]);
});

test('the paper link keeps pause available when the owner account read fails',async ({page})=>{
  const {panel,track}=await fixture(page);
  await page.route('**/api/portfolio',route=>route.fulfill({status:503,json:{error:'Account unavailable'}}));
  await page.goto('/?tab=portfolio&paper=1');
  await expect(panel).toContainText('Running');
  await panel.getByRole('button',{name:'Pause paper exits'}).click();
  await expect(panel).toContainText('Paused');
  expect(track.posts).toEqual([{enabled:false}]);
});
