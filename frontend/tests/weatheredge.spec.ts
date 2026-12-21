import { isOwnerSession, ownerSession } from './private-owner-fixture';
import {test,expect} from '@playwright/test';
import {openMoreSection} from './navigation';
import {seedPrivateWatchlist} from './private-owner-fixture';
test.use({serviceWorkers:'block'});
test('market homepage, source evidence, depth modes and paginated discovery',async({page,isMobile})=>{
  await seedPrivateWatchlist(page);
  await page.route('**/api/**',async route=>{
    if (isOwnerSession(route)) return route.fulfill({json:ownerSession});
    const url=new URL(route.request().url());
    if(route.request().method()!=='GET' && !(url.pathname==='/api/markets'&&url.searchParams.get('view')==='weatheredge'&&url.searchParams.get('action')==='ticket'))throw Error('Unexpected write request');
    if(url.pathname==='/api/auth')throw Error('Private owner UI must not request member authentication.');
    const now=new Date().toISOString(),view=url.searchParams.get('view');
    if(url.pathname==='/api/markets'&&view==='weatheredge'){
      const station=url.searchParams.get('city')==='chi'?'KMDW':'KNYC';
      const action=url.searchParams.get('action');
      if(action==='ticket')return route.fulfill({status:502,json:{error:'Fixture stream unavailable'}});
      if(action==='audit')return route.fulfill({json:{station,status:'RETROSPECTIVE_NOT_CERTIFIED',independent_observation_days:10,noaa_station:'FIXTURE',start:'2026-12-01',end:'2026-12-10',models:[{model:'Fixture audit',matched_days:10,provider_days:10,mae_f:1.2,bias_f:0,conflicting_rows:0}]}});
      return route.fulfill({json:{station,state:'personal_research',retrieved:now,errors:[],observation:{temperature_f:52,time:now,day:'2026-12-14',high_f:55,low_f:45},models:[{id:'Fixture forecast model',sample_low_f:45,sample_high_f:55,points:12,fetched:now}],scores:[],events:[],reports:[]}});
    }
    if(url.pathname==='/api/markets'&&view==='station'){
      const key=url.searchParams.get('city');
      return route.fulfill({json:{city:{key,station:key==='chi'?'KMDW':'KNYC'},observation:{time:now,temperature_f:50,original_c:10,quality:'V'},forecast:[{time:now,temperature_f:52}],forecast_updated:now,retrieved:now,errors:[],contracts:[{ticker:'FIXTURE',title:'Fixture temperature contract',yes_bid:'0.21',yes_ask:null,no_ask:'0.79',rules_primary:'Fixture settlement rule',status:'active'}]}});
    }
    if(url.pathname==='/api/markets'&&view==='contract')return route.fulfill({json:{contract:{ticker:url.searchParams.get('ticker'),title:'Fixture overview market',status:'active',yes_bid:'0.40',yes_ask:'0.44',no_ask:'0.60',rules_primary:'Fixture detail rule'},retrieved:now}});
    if(url.pathname==='/api/markets'&&view==='discussion_search')return route.fulfill({json:{events:[{slug:'fixture-public',title:'Fixture public comparison',end_date:'2026-12-15T12:00:00Z'}]}});
    if(url.pathname==='/api/markets'&&view==='discussion')return route.fulfill({json:{event:{title:'Fixture public comparison',description:'Fixture only'},comments:[],excluded:0,retrieved:now}});
    if(url.pathname==='/api/markets'&&view==='catalog'){
      const more=url.searchParams.get('cursor')==='page2';
      return route.fulfill({json:{events:[{event_ticker:more?'KXSECOND-TEST':'KXFIRST-TEST',series_ticker:'KXFIRST',title:more?'Second fixture':'First fixture',category:more?'Science and Technology':'Climate and Weather'}],cursor:more?'':'page2',retrieved:now}});
    }
    if(url.pathname==='/api/markets'&&view==='contracts')return route.fulfill({json:{contracts:[{ticker:'FIXTURE-2',title:'Fixture event contract',status:'active',yes_bid:'0.2',yes_ask:null,rules_primary:'Fixture contract rule'}],cursor:'',retrieved:now}});
    const data:Record<string,unknown>={
      '/api/best_trade':{available:false,status:'NO QUALIFIED TRADE AVAILABLE'},'/api/opportunities':{opportunities:[]},'/api/markets':{markets:[{ticker:'FIXTURE-MARKET',title:'Fixture overview market',category:'Climate and Weather',status:'active',yes_bid:'0.40',yes_ask:'0.44',is_stale:false}]},
      '/api/agents':{agents:[]},'/api/portfolio':null,'/api/health':{feeds:[]},'/api/calibration':null,'/api/kill_switch':{is_halted:true},'/api/settings/kalshi':{connected:false}
    };
    if(url.pathname==='/api/stream')return route.fulfill({contentType:'text/event-stream',body:': fixture\n\n'});
    return route.fulfill({json:data[url.pathname]??{}});
  });
  await page.route('https://weatheredge.bridgebox.ai/**',route=>route.abort());
  await page.goto('/');
  const overview=page.getByRole('region',{name:'Find bets',exact:true});
  await expect(overview.getByText('Fixture overview market',{exact:true})).toBeVisible();
  await expect(overview.getByText('42.0%',{exact:true})).toHaveCount(0);
  await overview.getByRole('button',{name:'Review bet',exact:true}).click();
  const desk=overview.getByRole('region',{name:'Contract research desk'});
  await expect(desk.getByRole('region',{name:'Contract review'})).toBeVisible();
  await desk.getByText('More research',{exact:true}).click();
  await desk.getByRole('button',{name:'Search public discussions'}).click();
  await desk.getByRole('button',{name:/Fixture public comparison/}).click();
  await expect(desk.getByText('No eligible comments returned.')).toBeVisible();
  await desk.getByRole('button',{name:'Close review'}).click();
  await openMoreSection(page,isMobile,'Weather research');
  const home=page.getByRole('region',{name:'BridgeBox Weather Terminal'});
  await expect(home).toBeVisible();
  await expect(home.getByText('50.0 °F',{exact:true})).toBeVisible();
  await home.getByRole('combobox',{name:'City',exact:true}).selectOption('chi');
  await expect(home.getByText('KMDW',{exact:true})).toBeVisible();
  const privatePanel=home.getByRole('region',{name:'minuteTemp weather intelligence'});
  await expect(privatePanel.getByText('Fixture forecast model',{exact:true})).toBeVisible();
  await privatePanel.getByRole('button',{name:'Run 30-day accuracy audit'}).click();
  await privatePanel.getByText(/All audit records/).click();
  await expect(privatePanel.getByText(/Fixture audit/)).toBeVisible();
  await expect(privatePanel.getByText('Retrospective only. This check cannot certify a betting probability.',{exact:true})).toBeVisible();
  await expect(home.locator('a[href*=weatheredge]')).toHaveCount(0);
  await home.getByRole('combobox',{name:'Research depth',exact:true}).selectOption('Advanced');
  await expect(home.getByText(/Original measurement: 10/)).toBeVisible();
  await home.getByText('Fixture temperature contract',{exact:false}).click();
  await expect(home.getByText('Fixture settlement rule')).toBeVisible();
  await expect(home.getByText('YES ask',{exact:true}).locator('..')).toContainText('Unavailable');
  const review=home.getByRole('region',{name:'Contract review'});
  await expect(review.getByText(/Nothing is picked or recommended/)).toBeVisible();
  await expect(review.getByRole('button',{name:/Review YES/})).toBeDisabled();
  await expect(review.getByText(/Nobody is selling this side right now/)).toBeVisible();
  await review.getByRole('button',{name:/Review NO/}).click();
  await expect(review.getByRole('button',{name:/Your pick: NO/})).toHaveAttribute('aria-pressed','true');
  await review.getByLabel('Example contract quantity').fill('2');
  await expect(review.locator('[aria-label="Illustrative payout calculation"]')).toContainText('1.58');
  await expect(review.getByText(/No order is created here/)).toBeVisible();
  await expect(home.locator('iframe')).toHaveCount(0);
  await openMoreSection(page,isMobile,'Browse all markets');
  const discover=page.getByRole('region',{name:'BridgeBox Discover'});
  await discover.getByRole('button',{name:'Load exchange event catalog'}).click();
  await expect(discover.getByText('First fixture',{exact:true})).toBeVisible();
  await discover.getByRole('button',{name:'Load next event page'}).click();
  await expect(discover.getByText('Second fixture',{exact:true})).toBeVisible();
  await discover.getByRole('combobox',{name:'Category',exact:true}).selectOption('Science and Technology');
  await expect(discover.getByText('First fixture',{exact:true})).toHaveCount(0);
  await discover.getByText('Second fixture',{exact:true}).click();
  await discover.getByText('Fixture event contract',{exact:false}).click();
  await expect(discover.getByText('Fixture contract rule')).toBeVisible();
});
