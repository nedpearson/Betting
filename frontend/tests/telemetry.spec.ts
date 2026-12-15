import { test, expect } from '@playwright/test';
test.use({serviceWorkers:'block'});
test('telemetry never invents worker activity or calibrated outcomes; stale source visible',async({page,isMobile})=>{
  const old=new Date(Date.now()-3600000).toISOString();
  await page.route('**/api/**',async route=>{
    const url=new URL(route.request().url());
    const path=url.pathname;
    if(route.request().method()!=='GET')return route.fulfill({status:403,json:{error:'Fixture blocks writes'}});
    if(path==='/api/auth'){
      const resource=url.searchParams.get('resource');
      if(resource==='watchlist')return route.fulfill({json:{tickers:[]}});
      if(resource==='kalshi')return route.fulfill({json:{connected:false,status:'not_linked'}});
      return route.fulfill({json:{authenticated:true,user:{id:'fixture-owner',email:'owner@fixture.invalid',role:'owner'}}});
    }
    const feeds=[{name:'weather_test',description:'Fixture aged observation',state:'CONNECTED',transport:'rest',age_sec:0,stale_after_sec:60,last_source_ts:old,last_update_utc:new Date().toISOString(),latency_ms_p50:null,reliability:null,messages_total:1,errors_total:0,last_error:null,licensing_note:'Fixture only',settlement_grade:false}];
    const data:Record<string,unknown>={
      '/api/agents':{agents:[{name:'Agent-06-WeatherIntelligence',role:'Fixture worker',status:'WORKER_NOT_CONFIGURED',last_active_utc:null,decisions_count:null,errors_count:null,recent_logs:[]}]},
      '/api/health':{feeds},'/api/calibration':{resolved_count:null,status:'EVIDENCE_UNAVAILABLE'},
      '/api/best_trade':{available:false,status:'NO QUALIFIED TRADE AVAILABLE'},'/api/opportunities':{opportunities:[]},'/api/markets':{markets:[]},
      '/api/portfolio':null,'/api/kill_switch':{is_halted:true},'/api/settings/kalshi':{connected:false}
    };
    if(path==='/api/stream')return route.fulfill({contentType:'text/event-stream',body:': fixture\n\n'});
    return route.fulfill({json:data[path]??{}});
  });
  await page.goto('/');
  async function tab(mobile:string,desktop:string){
    if(isMobile){await page.locator('nav').getByRole('button',{name:'More',exact:true}).click();await page.getByText(mobile,{exact:true}).click();}
    else await page.getByRole('button',{name:desktop,exact:true}).click();
  }
  await tab('AI Agents Command Center','AI Agents');
  await expect(page.getByText('WORKER_NOT_CONFIGURED',{exact:true})).toBeVisible();
  await expect(page.getByText(/Persistent worker activity is not verified/)).toBeVisible();
  await tab('Data Feeds & Connectivity','Data Feeds');
  const registry=page.getByRole('region',{name:'External feed registry'});
  await expect(registry.getByText('Fixture aged observation')).toBeVisible();
  await expect(registry.getByText('STALE',{exact:true})).toBeVisible();
  await expect(registry.getByText('Not certified as settlement source.',{exact:false})).toBeVisible();
  await tab('Model Accuracy & Brier Score','Model Accuracy');
  await expect(page.getByText('Independent model certification not established.')).toBeVisible();
  await expect(page.getByRole('region',{name:'Model calibration'}).getByText('Unavailable',{exact:true})).toHaveCount(4);
});
