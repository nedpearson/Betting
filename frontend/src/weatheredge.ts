// Public integration boundary only. No licensed or proprietary data.
export function isWeatherTicker(ticker: unknown): boolean {
  return typeof ticker === 'string' && /^KX(HIGH|LOW|RAIN|SNOW|WEATHER|TEMP|HURRICANE|HEAT|FREEZE)/i.test(ticker);
}
export function isUncertifiedWeather(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const x = value as Record<string, unknown>;
  return isWeatherTicker(x.ticker) || isWeatherTicker(x.series_ticker)
    || (typeof x.model === 'string' && /weather|meteorolog/i.test(x.model))
    || (typeof x.category === 'string' && /weather|climate/i.test(x.category));
}
