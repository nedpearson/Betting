import { isOwnerSession, ownerSession } from './private-owner-fixture';
import {openMoreSection} from './navigation';
import { expect, test } from '@playwright/test';
import { seedPrivateWatchlist } from './private-owner-fixture';

test.use({ serviceWorkers: 'block' });

const success = {
  prompt: 'research-v2',
  model: 'gpt-6.3-astra', probability_weight: 0, verified: false,
  review: {
    summary: 'Check the station match.', flag: 'sensitive', reason: 'measured_instability', challenge: 'Timing is unclear.',
    checks: ['Check the issuing office.'], sources: [1], limitations: 'No independent verification.',
  },
};

for (const privateWeather of [true, false]) {
test(`Astra uses public inputs only and rejects changes to odds (private weather ${privateWeather ? 'on' : 'off'})`, async ({ page }) => {
  const calls: any[] = [];
  const now = '2026-12-11T18:00:00Z';
  await page.clock.setFixedTime(new Date(now));
  const ticker = 'KXHIGHNY-26DEC12-B40';
  const market = {
    ticker, title: 'NY high', status: 'active', category: 'Weather', yes_bid: '0.22', yes_ask: '0.28',
    no_bid: '0.72', no_ask: '0.78', is_stale: false, fetched_at: now,
    close_time: '2026-12-13T04:59:00Z', rules_primary: 'Use Central Park.', privateNote: 'never forward',
  };
  await seedPrivateWatchlist(page);
  await page.route('https://weatheredge.bridgebox.ai/**', route => route.abort());
  await page.route('**/api/**', route => {
    if (isOwnerSession(route)) return route.fulfill({json:ownerSession});
    const request = route.request();
    const url = new URL(request.url());
    const view = url.searchParams.get('view');
    if (view === 'astra') {
      expect(request.method()).toBe('POST');
      calls.push(request.postDataJSON());
      if (calls.length === 2) return route.fulfill({ json: { ...success, probability_weight: 1 } });
      if (calls.length === 3) return route.fulfill({ status: 502, json: { code: 'model_not_found' } });
      return route.fulfill({ json: success });
    }
    if (view === 'weatheredge') return route.fulfill({ status: 503, json: {} });
    expect(request.method()).toBe('GET');
    if (view === 'contract') return route.fulfill({ json: { contract: market, retrieved: now } });
    if (view === 'weather_odds') return route.fulfill({ json: {
      retrieved: now, quotes_fetched_at: now, event: 'KXHIGHNY-26DEC12',
      validation: { status: 'research_only', reason: 'Unvalidated research fixture.' },
      city: { key: 'nyc', station: 'KNYC', name: 'NYC' }, sources: { minutetemp: privateWeather },
      climate_day: { date: '2026-12-12', start: '2026-12-12T05:00:00Z', end: '2026-12-13T05:00:00Z' },
      model: { over: false, hours_left: 24, warnings: ['never forward'], forecast: { mu: 42, sigma: 1.4, spread: 2, models: 3 } },
      contracts: [{ ticker, label: 'High', status: 'active', close_time: market.close_time,
        model_yes: 0.879, market_yes: 0.25, gap: 0.629,
        yes_bid: 0.22, yes_ask: 0.28, no_bid: 0.72, no_ask: 0.78, conflict: true, pick: null }],
    } });
    if (view === 'station') return route.fulfill({ json: {
      city: { key: 'nyc', station: 'KNYC' }, retrieved: now, discussion: { issued: now, text: 'NWS guidance' },
      observation: { temperature_f: 39, time: now }, privateNote: 'never forward',
    } });
    const fixtures: Record<string, unknown> = {
      '/api/markets': { markets: [market] }, '/api/opportunities': { opportunities: [] },
      '/api/portfolio': null, '/api/health': { feeds: [] }, '/api/agents': { agents: [] },
      '/api/settings/kalshi': { connected: false }, '/api/calibration': null,
      '/api/best_trade': { available: false }, '/api/kill_switch': { is_halted: true },
    };
    return route.fulfill({ json: fixtures[url.pathname] ?? {} });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Review bet' }).click();
  const desk = page.getByRole('region', { name: 'Contract research desk' });
  const astra = desk.getByRole('region', { name: 'Astra · Contract risks' });
  await astra.getByText(/Review inputs/).click();
  await expect(astra.getByText(/NWS guidance/)).toBeVisible();
  await expect(desk.getByText('never forward')).toHaveCount(1);
  expect(calls).toHaveLength(0);
  await astra.getByRole('button', { name: 'Review with Astra' }).click();
  await expect(astra.getByText(success.review.summary)).toBeVisible();
  await expect(astra.getByText('Sensitive to measured conditions')).toBeVisible();
  expect(calls[0]).toMatchObject({ domain: 'weather', baseline: privateWeather ? null : 0.879, yesBid: 0.22, yesAsk: 0.28 });
  expect(JSON.stringify(calls[0])).not.toContain('never forward');
  expect(calls[0].evidence.join(' ').includes('Forecast peak 42.0°F')).toBe(!privateWeather);
  await astra.getByRole('button', { name: 'Review again' }).click();
  await expect(astra.getByRole('alert')).toHaveText(/Review withheld/);
  await expect(astra.getByText(success.review.summary)).toHaveCount(0);
  await astra.getByRole('button', { name: 'Review with Astra' }).click();
  await expect(astra.getByRole('alert')).toHaveText(/cannot access Astra/);
  await desk.getByText('More research', { exact: true }).click();
  await desk.getByRole('textbox', { name: /Paste public/ }).fill('News agency reports an incoming cold front.');
  await desk.getByRole('button', { name: 'Review distinct excerpts' }).click();
  const discussion = desk.getByRole('region', { name: 'Astra · News and discussion' });
  await discussion.getByRole('button', { name: 'Review with Astra' }).click();
  await expect(discussion.getByText(success.review.summary)).toBeVisible();
  expect(calls[3].evidence).toEqual(['Market · NY high', 'Imported public excerpt · News agency reports an incoming cold front.']);
  expect(calls).toHaveLength(4);
});
}

test('the historical review sends numeric aggregates only and separates missing results',async ({page,isMobile})=>{
  const calls: any[] = [];
  await seedPrivateWatchlist(page);
  await page.route('**/api/**',route=>{
    if (isOwnerSession(route)) return route.fulfill({json:ownerSession});
    const request = route.request();
    if(request.method()==='POST'){
      calls.push(request.postDataJSON());
      return route.fulfill({json:success});
    }
    return route.fulfill({json:{agents:[],markets:[],opportunities:[],feeds:[],is_halted:true,connected:false}});
  });
  await page.goto('/');
  await openMoreSection(page,isMobile,'Model accuracy');
  const current = {n:2,brier:0.28,logLoss:0.8};
  const group = {current,marketMid:current,currentPaper:{trades:1,wins:0,net:-0.17},reviewed:0,comparison:null};
  const file = (data: unknown) => ({name:'local.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
  const picker = page.getByLabel('Backtest report');
  await picker.setInputFiles(file({}));
  await expect(page.getByText(/Choose a valid research-v1/)).toBeVisible();
  await picker.setInputFiles(file({model:success.model,prompt:'research-v1',scores:{all:group},records:['never send']}));
  await expect(page.getByText(/No Astra comparison available/)).toBeVisible();
  expect(calls).toHaveLength(0);
  await page.getByRole('region',{name:'Astra · Review historical errors'}).getByRole('button',{name:'Review with Astra'}).click();
  await expect(page.getByText(success.review.summary)).toBeVisible();
  expect(calls).toHaveLength(1);
  expect(calls[0].domain).toBe('calibration');
  expect(JSON.stringify(calls[0])).not.toContain('never send');
  const paper = {trades:0,wins:0,net:0};
  const matched = {...group,reviewed:2,comparison:{...group,flags:{clear:0,gap:0,conflict:1,sensitive:1},
    alwaysHalfMarket:current,astraHalfMarketWhenFlagged:current,astraSkipFlaggedPaper:paper}};
  await picker.setInputFiles(file({model:success.model,prompt:'research-v2',scores:{all:matched}}));
  await expect(page.getByText(/Usable 0.*Sensitive 1/)).toBeVisible();
  await expect(page.getByText(/No trades taken/)).toBeVisible();
});
