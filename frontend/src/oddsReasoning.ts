// Plain-English reasons behind a live weather estimate and pick. Information only.
const f0 = (x: number) => `${Math.round(x)}°F`;
const pct = (p: number) => `${Math.round(p * 100)}%`;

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

export function reasonsFor(ticker: string, data: any): string[] {
  const m = data?.model; if (!m) return [];
  const row = data.contracts?.find((c: any) => c.ticker === ticker);
  const out: string[] = [];
  const rh = m.running_high, fc = m.forecast;
  const start = Date.parse(data.climate_day?.start ?? '');
  const started = Number.isFinite(start) ? Date.now() >= start : !!rh || !!m.current;
  if (m.over) out.push('The climate day is over; the final number comes from the official report.');
  else if (!started) out.push(`This day hasn't started yet. ${fc ? `${fc.models} forecast models, corrected for their past errors at ${data.city?.station}, put the high near ${f0(fc.mu)} (give or take ${fc.sigma.toFixed(1)}°).` : ''}`.trim());
  else if (!rh) out.push(`No station readings for today are available right now, so this uses forecasts only${fc ? ` (peak near ${f0(fc.mu)} in the ${m.hours_left.toFixed(1)} h left)` : ''}. Treat it with extra caution.`);
  else if (fc) {
    if (fc.mu + fc.sigma < rh.lo) out.push(`It's cooling off: the rest of the day should peak near ${f0(fc.mu)}, below today's high, so the high is most likely already set.`);
    else if (fc.mu > rh.hi) out.push(`It can still warm up: models expect up to about ${f0(fc.mu)} in the ${m.hours_left.toFixed(1)} h left, above today's high so far.`);
    else out.push(`The rest of the day should peak near ${f0(fc.mu)}, about the same as today's high so far.`);
  }
  const best = (data.contracts || []).reduce((a: any, c: any) => (typeof c.model_yes === 'number' && (!a || c.model_yes > a.model_yes) ? c : a), null);
  if (best) out.push(`Most likely final high by our estimate: ${best.label} (${pct(best.model_yes)})${best.conflict ? ', but Kalshi strongly disagrees' : ''}.`);
  if (row && typeof row.model_yes === 'number') {
    if (row.conflict) out.push(!started
      ? `Kalshi says ${pct(row.market_yes)} here, far from our ${pct(row.model_yes)}. A day out, forecasts can be a few degrees off and traders may know something the models miss, so no pick.`
      : `Kalshi says ${pct(row.market_yes)} here, far from our ${pct(row.model_yes)}. Late in the day or this close to settled, the market likely sees a reading we don't, so no pick.`);
    else if (row.pick === 'YES') out.push(`Kalshi charges ${Math.round(row.yes_ask * 100)}¢ for YES but we put it at ${pct(row.model_yes)}, so YES looks underpriced.`);
    else if (row.pick === 'NO') out.push(`Kalshi prices YES at ${pct(row.market_yes)}, higher than our ${pct(row.model_yes)}, so NO looks underpriced.`);
    else if (row.market_yes >= 0.9 || row.market_yes <= 0.1) out.push('The market is already 90%+ sure here, so no pick against it.');
    else out.push(`Kalshi's ${pct(row.market_yes)} is close to our ${pct(row.model_yes)}; no edge after fees.`);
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
