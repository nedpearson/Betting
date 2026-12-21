import { isOwnerSession, ownerSession } from './private-owner-fixture';
import {test,expect} from '@playwright/test';
import {openMoreSection} from './navigation';
import {seedPrivateWatchlist} from './private-owner-fixture';
test.use({serviceWorkers:'block'});
test('15 minute watch clears expired quotes before rollover and hides failed requests',async({page,isMobile})=>{
  await seedPrivateWatchlist(page)
  let stage=0, close=0
  await page.route('**/api/**',async route=>{
    if(isOwnerSession(route)) return route.fulfill({json:ownerSession})
    const url=new URL(route.request().url())
    if(route.request().method()!=='GET') throw Error('Unexpected write')
    if(url.pathname==='/api/markets' && url.searchParams.get('view')==='quarter'){
      const fetched_at=new Date().toISOString()
      if(!url.searchParams.has('series')) return route.fulfill({json:{entries:[['TEST15M','Fixture']],fetched_at}})
      if(stage===2) return route.fulfill({status:502,json:{}})
      if(!close) close=Date.now()+1600
      const end=close+stage*900000, event_ticker='TEST15M-'+stage
      const market={event_ticker,ticker:event_ticker+'-00',title:'Fixture window',status:'active',
        open_time:new Date(end-900000).toISOString(),close_time:new Date(end).toISOString(),
        floor_strike:100+stage,rules_primary:'Fixture rule',yes_ask:stage?'0.32':'0.72'}
      return route.fulfill({json:{series:'TEST15M',market,fetched_at}})
    }
    const data:Record<string,unknown>={
      '/api/best_trade':{available:false,status:'NO QUALIFIED TRADE AVAILABLE'},'/api/opportunities':{opportunities:[]},'/api/markets':{markets:[{ticker:'FIXTURE-MARKET',title:'Fixture overview market',category:'Climate and Weather',status:'active',yes_bid:'0.40',yes_ask:'0.44',is_stale:false}]},
      '/api/agents':{agents:[]},'/api/portfolio':null,'/api/health':{feeds:[]},'/api/calibration':null,'/api/kill_switch':{is_halted:true},'/api/settings/kalshi':{connected:false}
    };
    if(url.pathname==='/api/stream')return route.fulfill({contentType:'text/event-stream',body:': fixture\n\n'});
    return route.fulfill({json:data[url.pathname]??{}});
  });
  await page.route('https://weatheredge.bridgebox.ai/**',route=>route.abort());
  await page.goto('/');

  await openMoreSection(page,isMobile,'Browse all markets')
  const panel=page.getByRole('region',{name:'BridgeBox Discover'})
  await panel.getByRole('button',{name:/Watch recurring markets/}).click()
  await panel.getByLabel('15 minute series').selectOption('TEST15M')
  await expect(panel.getByText(/\$0\.72/)).toBeVisible()
  await expect(panel.getByText(/Waiting for a single active/)).toBeVisible()
  await expect(panel.getByText(/\$0\.72/)).toHaveCount(0)
  stage=1
  await expect(panel.getByText(/\$0\.32/)).toBeVisible()
  await expect(panel.getByText(/Floor strike 101/)).toBeVisible()
  await expect(panel.getByText(/TEST15M-0-00/)).toHaveCount(0)
  stage=2
  await expect(panel.getByText(/Feed unavailable/)).toBeVisible()
  await expect(panel.getByText(/\$0\.32/)).toHaveCount(0)
})
