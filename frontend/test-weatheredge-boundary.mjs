import test from 'node:test';
import assert from 'node:assert/strict';
import { isWeatherTicker, isUncertifiedWeather } from './src/weatheredge.ts';
test('weather boundary rejects legacy weather recommendations', () => {
  for (const item of [{ticker:'KXHIGHCHI-26DEC14'}, {series_ticker:'kxlowmia'}, {model:'weather_ensemble_kde_v1'}, {category:'Climate and Weather'}]) assert.equal(isUncertifiedWeather(item), true);
  assert.equal(isUncertifiedWeather({ticker:'KXBTC-26DEC14', model:'crypto_diffusion_v1'}), false);
  assert.equal(isWeatherTicker(null), false);
});
