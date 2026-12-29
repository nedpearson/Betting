// Live authority is separate from the status returned by a forecast API.
// There is no approved station / model / horizon in the forward test today.
// A reviewed, version-pinned study is required to change this allowlist.
type Scope = {
  version: string; study: string; station: string; horizon: 'live' | 'ahead'; until: number;
};
const approved: readonly Scope[] = Object.freeze([]);
type Snapshot = {
  validation?: { status?: string; version?: string; study?: string };
  terms_verified?: boolean; partition?: string; city?: { station?: string };
  climate_day?: {start?:string; end?:string}; quotes_fetched_at?:string;
  model?: { readings?:string; public_high_conflict?:boolean; minute_high_conflict?:unknown; over?:boolean };
  minute_hold?:string;
};

export function weatherApproved(data?:Snapshot|null, now=Date.now()):boolean {
  if (!data || data.validation?.status !== 'validated' || data.terms_verified !== true ||
      data.partition !== 'clear' || data.model?.over !== false || data.model.public_high_conflict ||
      data.model.minute_high_conflict || data.minute_hold) return false;
  const start = Date.parse(data.climate_day?.start ?? ''), end = Date.parse(data.climate_day?.end ?? '');
  const age = now - Date.parse(data.quotes_fetched_at ?? '');
  if (!(start < end && now < end - 60000 && age >= 0 && age < 25000)) return false;
  const horizon = now < start ? 'ahead' : 'live';
  if (horizon === 'live' ? data.model.readings !== 'minuteTemp' : !!data.model.readings) return false;
  return approved.some(a => a.version === data.validation?.version && a.study === data.validation?.study &&
    a.station === data.city?.station && a.horizon === horizon && a.until > now);
}

// A generic API validation flag cannot authorize a real-money recommendation.
// Keep neutral observations visible, and leave the paper calculation untouched.
export function guardWeatherSnapshot<T extends Snapshot & {contracts: {holdReason?:string | null}[]}>(screen:T, now=Date.now()) {
  if (screen.validation?.status !== 'validated' || weatherApproved(screen, now)) return screen;
  const reason = 'No approved study for this station, model and forecast window.';
  return {
    ...screen, validation: {status:'unapproved', reason},
    contracts: screen.contracts.map(row => ({...row, pick:null, holdReason:row.holdReason || reason})),
  };
}
