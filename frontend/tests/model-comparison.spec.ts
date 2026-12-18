import { expect, test } from '@playwright/test';
import report from '../src/modelComparison.json' with { type: 'json' };
import { openMoreSection } from './navigation';
import { privateOwnerFixture } from './private-owner-fixture';

test.use({ serviceWorkers: 'block' });

test('historical comparison keeps samples separate, applies slippage and stays read-only', async ({ page, isMobile }) => {
  const state = await privateOwnerFixture(page);
  await page.route('https://raw.githubusercontent.com/nedpearson/Betting/research-results/forward/summary.json', route => route.abort());
  await page.goto('/');
  await openMoreSection(page, isMobile, 'Model accuracy');
  const view = page.getByRole('region', { name: 'Historical model comparison' });
  const { prior, fresh } = report.cohorts;
  await expect(view.getByRole('button', { name: 'Additional · ' + fresh.all.n })).toHaveAttribute('aria-pressed', 'true');
  await expect(view.getByRole('row')).toHaveCount(6);
  await expect(view.getByText('Simulated trades')).toBeVisible();
  await expect(view.getByRole('rowheader')).toHaveText([
    'Previous model', 'New model', 'New + market', 'Previous + market', 'Market midpoint',
  ]);
  const score = (name: string) => view.getByRole('row').filter({ has: page.getByRole('rowheader', { name, exact: true }) });
  const market = score('Market midpoint');
  await expect(market).toContainText(fresh.all.market.brier.toFixed(4));
  await expect(market.getByRole('cell').nth(3)).toContainText('—');
  await expect(view.getByText(fresh.all.n + ' matched contracts', { exact: true })).toBeVisible();

  const select = view.getByRole('combobox', { name: 'Backtest market' });
  const slippage = view.getByRole('checkbox', { name: /slippage/ });
  const oneContract = view.getByRole('checkbox', { name: 'One contract per trade' });
  const usd = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
  await select.selectOption('btc');
  const previous = score('Previous model');
  const originalSize = fresh.btc.prior.paper!;
  const fixedSize = fresh.btc.prior.oneContract!;
  await expect(oneContract).not.toBeChecked();
  await expect(slippage).not.toBeChecked();
  await expect(view.getByText(/250 contracts at 2¢/)).toBeVisible();
  await expect(previous).toContainText(usd(originalSize.net));
  await oneContract.check();
  await expect(previous).toContainText(usd(fixedSize.net));
  await slippage.check();
  await expect(oneContract).toBeChecked();
  await expect(slippage).toBeChecked();
  await expect(previous).toContainText(usd(fixedSize.netWithHalfCentSlippage));
  await expect(previous).toContainText(fixedSize.wins + ' / ' + fixedSize.trades);
  await expect(market.getByRole('cell').nth(3)).toContainText('—');
  await oneContract.uncheck();
  await expect(previous).toContainText(usd(originalSize.netWithHalfCentSlippage));
  await slippage.uncheck();
  await expect(previous).toContainText(usd(originalSize.net));
  const btc = fresh.btc.blend;
  const blend = score('New + market');
  await expect(blend).toContainText((100 * btc.accuracy).toFixed(1) + '%');
  await expect(blend).toContainText(btc.brier.toFixed(4));
  await expect(blend).toContainText(btc.paper!.wins + ' / ' + btc.paper!.trades);
  await expect(blend).toContainText(usd(btc.paper!.net));
  await slippage.check();
  await expect(blend).toContainText(usd(btc.paper!.netWithHalfCentSlippage));
  await expect(blend).toContainText(btc.brier.toFixed(4));

  await view.getByRole('button', { name: 'Original · 94' }).click();
  await expect(view.getByText(prior.btc.n + ' matched contracts', { exact: true })).toBeVisible();
  await select.selectOption('weather');
  await expect(view.getByText(prior.weather.n + ' matched contracts', { exact: true })).toBeVisible();
  await expect(score('Previous + market')).toContainText(prior.weather.priorBlend.brier.toFixed(4));
  await expect(score('Previous model')).toContainText(usd(prior.weather.prior.paper!.netWithHalfCentSlippage));
  await expect(score('New model')).toContainText(prior.weather.raw.brier.toFixed(4));
  await expect(slippage).toBeChecked();
  await expect(score('Rolling adjustment')).toContainText(usd(prior.weather.rolling.paper.netWithHalfCentSlippage));
  await expect(score('Previous with later run')).toContainText(prior.weather.sameRunPrior.brier.toFixed(4));
  await view.getByRole('button', { name: 'Bitcoin week · ' + report.week.n }).click();
  await expect(select).toBeDisabled();
  await expect(select).toHaveValue('btc');
  await expect(score('New model')).toContainText(report.week.raw.brier.toFixed(4));
  await expect(score('Rolling adjustment')).toHaveCount(0);
  expect(await view.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(state.requests.filter(r => r.method !== 'GET')).toEqual([]);
});
