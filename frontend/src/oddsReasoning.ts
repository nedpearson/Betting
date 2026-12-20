// Plain-English reasons behind a live weather estimate and pick. Information only.
const f0 = (x: number) => `${Math.round(x)}°F`;
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });
const probability = (x: unknown): x is number => typeof x === 'number' && x >= 0 && x <= 1;
export const pct = (p: unknown) => probability(p)
  ? p > 0 && p < .001 ? '<0.1%' : p < 1 && p > .999 ? '>99.9%' : percent.format(p)
  : '—';
export const points = (x: number | null) => x === null ? '—'
  : (x >= 0 ? '+' : '−') + Math.abs(x * 100).toFixed(1) + ' pts';

// The weather feed is YES-based. Rotate both probabilities to the actual
// pick for presentation only. Quotes and fees are already side-specific.
type WeatherRow = ReturnType<typeof import('./weatherOdds').priceWeatherContract>;
export function weatherView(row: WeatherRow) {
  const pick = !row.conflict && probability(row.model_yes) && (row.pick === 'YES' || row.pick === 'NO')
    ? row.pick : null;
  const side = pick ?? 'YES';
  const orient = (p: number | null) => !probability(p) ? null : side === 'NO' ? 1 - p : p;
  const chance = orient(row.model_yes), market = orient(row.market_yes);
  const gap = chance === null || market === null || !Number.isFinite(row.gap)
    ? null : side === 'NO' ? -row.gap! : row.gap;
  const ask = side === 'NO' ? row.no_ask : row.yes_ask;
  const edge = side === 'NO' ? row.edge?.no : row.edge?.yes;
  return { pick, side, chance, market, gap, ask: probability(ask) ? ask : null, edge };
}

export function liveTemps(data: any): { now: string | null; nowAge: number | null; high: string | null } {
  const m = data?.model, rh = m?.running_high, cur = m?.current;
  const nowAge = cur ? Date.now() - Date.parse(cur.time) : null;
  const now = cur && Number.isFinite(cur.f) ? `${cur.f.toFixed(1)}°F` : null;
  let high: string | null = null;
  if (rh && Number.isFinite(rh.lo) && Number.isFinite(rh.hi)) {
    const lo = Math.round(rh.lo), hi = Math.round(rh.hi);
    high = rh.report != null && hi <= rh.report ? `${rh.report}°F (official report)` : lo === hi ? `${lo}°F` : `${lo}–${hi}°F`;
  }
  return { now, nowAge, high };
}

export function forecastAdjustmentSummary(model: any): string {
  const models = model?.models;
  if (!Array.isArray(models) || !models.length || models.length !== model?.forecast?.models)
    return 'unverified correction history';
  const measured = models.filter(m => m?.biasSource === 'measured').length;
  const defaults = models.filter(m => m?.biasSource === 'default').length;
  if (measured + defaults !== models.length) return 'incomplete correction history';
  if (!measured) return 'default adjustments; no measured station error corrections';
  if (!defaults) return `measured station error corrections for all ${measured} models`;
  return `measured station error corrections for ${measured} of ${models.length} models and default adjustments for ${defaults}`;
}

export function reasonsFor(ticker: string, data: any): string[] {
  const m = data?.model; if (!m) return [];
  const row = data.contracts?.find((c: any) => c.ticker === ticker);
  const out: string[] = [];
  const rh = m.running_high, fc = m.forecast;
  const start = Date.parse(data.climate_day?.start ?? '');
  const started = Number.isFinite(start) ? Date.now() >= start : !!rh || !!m.current;
  if (m.over) out.push('The climate day is over; the final number comes from the official report.');
  else if (!started) out.push(`This day hasn't started yet. ${fc ? `${fc.models} forecast model${fc.models === 1 ? '' : 's'} put the high near ${f0(fc.mu)} (model uncertainty ${fc.sigma.toFixed(1)}°F). Correction inputs: ${forecastAdjustmentSummary(m)}.` : ''}`.trim());
  else if (!rh) out.push(`No station readings for today are available right now, so this uses forecasts only${fc ? ` (peak near ${f0(fc.mu)} in the ${m.hours_left.toFixed(1)} h left)` : ''}. Treat it with extra caution.`);
  else if (fc) {
    if (fc.mu + fc.sigma < rh.lo) out.push(`It's cooling off: the rest of the day should peak near ${f0(fc.mu)}, below today's high, so the high is most likely already set.`);
    else if (fc.mu > rh.hi) out.push(`It can still warm up: models expect up to about ${f0(fc.mu)} in the ${m.hours_left.toFixed(1)} h left, above today's high so far.`);
    else out.push(`The rest of the day should peak near ${f0(fc.mu)}, about the same as today's high so far.`);
  }
  const best = (data.contracts || []).reduce((a: any, c: any) => (typeof c.model_yes === 'number' && (!a || c.model_yes > a.model_yes) ? c : a), null);
  const view = row && weatherView(row);
  if (row?.holdReason) return out;
  if (best && !view?.pick) out.push(`The most likely high is ${best.label} (${pct(best.model_yes)} for YES)${best.conflict ? ', but Kalshi strongly disagrees' : ''}.`);
  if (view?.pick) {
    const { pick, chance, ask } = view;
    const { floor_strike: low, cap_strike: high } = row;
    if (row.strike_type === 'between' && Number.isFinite(low) && Number.isFinite(high)) {
      out.push(pick === 'NO' ? `NO wins if the official high is below ${low}°F or above ${high}°F.`
        : `YES wins if the official high is ${low}°F through ${high}°F, inclusive.`);
    } else {
      out.push(`${pick} wins if the official high is ${pick === 'NO' ? 'outside' : 'in'} the “${row.label}” bracket.`);
    }
    if (ask !== null) out.push(`We estimate a ${pct(chance)} chance that ${pick} wins. Kalshi’s asking price is ${Number((ask * 100).toFixed(2))}¢ for ${pick} before fees.`);
    if (chance < 0.5) out.push('This pick is more likely to lose than win. Its low price is why the model sees value.');
  } else if (row && probability(row.model_yes) && probability(row.market_yes)) {
    if (row.conflict) out.push(!started
      ? `Kalshi says ${pct(row.market_yes)} here, far from our ${pct(row.model_yes)}. A day out, forecasts can be a few degrees off and traders may know something the models miss, so no pick.`
      : `Kalshi says ${pct(row.market_yes)} here, far from our ${pct(row.model_yes)}. Late in the day or this close to settled, the market likely sees a reading we don't, so no pick.`);
    else if (row.market_yes >= 0.9 || row.market_yes <= 0.1) out.push('The market is already 90%+ sure here, so no pick against it.');
    else out.push(`Kalshi estimates ${pct(row.market_yes)} for YES and our model estimates ${pct(row.model_yes)}. No clear edge after fees.`);
  }
  return out;
}

/** Where the temperature readings come from, for the card footer. */
export function readingsLabel(data: any): string {
  const r = data?.model?.readings, cur = data?.model?.current?.source;
  const fc = data?.model?.forecast ? `forecast: ${data.model.forecast.models} models` : '';
  const rd = r === 'minuteTemp' || (!r && cur === 'minuteTemp') ? 'readings: minuteTemp'
    : r === 'NWS' || cur === 'NWS' ? (data?.sources?.minutetemp ? 'readings: NWS (minuteTemp is behind or has no high yet)' : 'readings: NWS (minuteTemp unavailable here)')
    : data?.sources?.minutetemp ? 'minuteTemp connected' : '';
  return [rd, fc].filter(Boolean).join(' · ');
}
