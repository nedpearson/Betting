// Append-only paper research. Forecasts and final labels are distinct records.
// No network calls, account state or order routing in this module.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { readFileSync } from 'node:fs';
import { bitcoinForecast, rollingForecast, weatherError } from './model-backtest.mjs';
import { forecast, paper } from './astra-backtest.mjs';
import { supportedFill } from './forward-depth.mjs';

export const minute = 60000;
const hour = 60 * minute;
export const start = Date.parse('2026-12-18T00:55:00Z');
export const end = start + 30 * 24 * hour;
export const stop = end + 72 * hour;
export const iso = ms => new Date(ms).toISOString();
const check = (ok, why) => { if (!ok) throw Error(why); };
const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const baseline = JSON.parse(readFileSync(new URL('./sample/model-inputs.json', import.meta.url))).weather
  .sort((a,b) => Date.parse(a.asOf) - Date.parse(b.asOf)).map(r => weatherError(r));
const models = ['prior','raw','blend','priorBlend','market'];
const variants = domain => domain === 'btc' ? models : [...models, 'rolling'];

function schedule() {
  const slots = [];
  for (let at = start; at < end; at += hour) {
    slots.push({id:'btc/' + iso(at), domain:'btc', at, deadline:at + minute, close:iso(at + 5*minute)});
  }
  for (let day = 0; day < 30; day++) {
    const midnight = Date.parse(iso(start + day*24*hour).slice(0,10));
    for (const [city, offset] of Object.entries({nyc:4, mia:4, chi:5, lax:7})) {
      const at = midnight + offset * hour;
      slots.push({id:city + '/' + iso(at), domain:'weather', at, deadline:at + 15*minute,
        date:iso(at).slice(0,10), city});
    }
  }
  return slots.sort((a,b) => a.at - b.at);
}
export const slots = schedule();
const byId = new Map(slots.map(s => [s.id,s]));

function prediction(slot, row, history) {
  check(Date.parse(row.asOf) === slot.at && Date.parse(row.close) > slot.deadline,
    'Wrong forecast window');
  check(!['outcome','settledAt','high','highSettledAt'].some(k => k in row), 'Label in forecast');
  if (slot.domain === 'btc') {
    check(row.close === slot.close && row.ranges.every(r => !('outcome' in r || 'settledAt' in r)),
      'BTC settlement data or wrong hour');
  } else check(row.features.city === slot.city, 'Wrong weather station');
  const result = slot.domain === 'btc' ? bitcoinForecast(row).primary : rollingForecast(row, history);
  const {ticker,yesBid,yesAsk} = result;
  check(0 < yesBid && yesBid < yesAsk && yesAsk < 1, 'No two-sided quote on selected ticker');
  const probs = {}, sides = {};
  for (const k of variants(slot.domain)) {
    probs[k] = result.predictions[k];
    if (k !== 'market') sides[k] = result.picks[k].side;
  }
  return {ticker, yesBid, yesAsk, probs, sides};
}

function validateResult(entry, label, now) {
  const at = Date.parse(label.settledAt);
  check([0,1].includes(label.outcome) && at >= Date.parse(entry.row.close) && at <= now,
    'Invalid settlement or future result');
  if (entry.row.features.city) {
    check(Number.isInteger(label.high) && Date.parse(label.highSettledAt) >= at &&
      Date.parse(label.highSettledAt) <= now, 'Missing confirmed city high');
    const {strike_type:type, floor_strike:lo, cap_strike:hi} = entry.row.features.strike;
    const inside = type === 'greater' ? label.high > lo : type === 'less' ? label.high < hi :
      label.high >= lo && label.high <= hi;
    check(Number(inside) === label.outcome, 'Inconsistent city settlement');
  }
}

export function marketScores(rows, domain) {
  if (rows.length === 0) return null;
  return Object.fromEntries(variants(domain).map(key => {
    const {accuracy, brier, logLoss} = forecast(rows, r => r.probs[key]);
    let result = null;
    if (key !== 'market') {
      const entries = rows.filter(r => r.sides[key]).map(r => ({...r, side:r.sides[key], quantity:1}));
      const {trades,wins,net,netWithHalfCentSlippage} = paper(entries);
      const supported = entries.filter(r => supportedFill(r.depth, r.side,
        r.side === 'yes' ? r.yesAsk : Number((1-r.yesBid).toFixed(4)))).length;
      const observed = entries.filter(r => r.depth != null).length;
      result = {trades, wins, net, netWithHalfCentSlippage, supported, observed};
    }
    return [key,{accuracy,brier,logLoss,paper:result}];
  }));
}

export class Journal {
  records = [];
  entries = new Map();
  labels = new Map();
  history = [...baseline];

  constructor(records = [], now = Date.now()) {
    for (const record of records) this.accept(record, now);
  }

  evaluate(slot, row) {
    return prediction(slot, row, this.history);
  }

  accept(record, now) {
    const {digest, ...payload} = record;
    const {type, id, recordedAt, previous} = payload;
    const slot = byId.get(id);
    const time = Date.parse(recordedAt);
    const last = this.records.at(-1);
    check(slot && previous === (last?.digest ?? null) && digest === hash(payload), 'Invalid journal chain');
    check(time >= (last ? Date.parse(last.recordedAt) : start) && time <= now && time < stop,
      'Invalid record time');
    const original = this.entries.get(id);
    if (type === 'result') {
      check(original?.type === 'forecast' && !this.labels.has(id) && original.digest === record.forecast &&
        original.ticker === record.ticker, 'Missing or duplicate forecast for result');
      validateResult(original, record.label, time);
      if (slot.domain === 'weather') {
        const error = weatherError({...original.row,...record.label});
        this.history.push({...error, asOf:slot.at});
        // A delayed result can arrive out of order. Use the last 21 climate days.
        this.history.sort((a,b) => (a.asOf ?? 0) - (b.asOf ?? 0));
      }
      this.labels.set(id, record.label);
    } else {
      check(!original, 'Duplicate or previously missed slot');
      if (type === 'forecast') {
        check(time >= slot.at && time < slot.deadline, 'Late or premature forecast');
        const expected = this.evaluate(slot, record.row);
        for (const key of Object.keys(expected)) {
          check(isDeepStrictEqual(expected[key], record[key]), 'Forecast mismatch in ' + key);
        }
        if (record.depth) {
          const when = Date.parse(record.depth.observedAt);
          check(when >= slot.at && when <= time, 'Depth outside capture window');
        }
      } else {
        check(type === 'missed' && time >= slot.deadline, 'Premature missed slot');
      }
      this.entries.set(id, record);
    }
    this.records.push(record);
  }

  append(payload, now) {
    const data = {...payload, recordedAt:iso(now), previous:this.records.at(-1)?.digest ?? null};
    const record = {...data, digest:hash(data)};
    this.accept(record, now);
    return record;
  }

  lock(slot, row, computed, depth, now) {
    return this.append({type:'forecast',id:slot.id,row,...computed,depth}, now);
  }

  resolve(entry, label, now) {
    return this.append({type:'result',id:entry.id,forecast:entry.digest,ticker:entry.ticker,label},now);
  }

  report(now) {
    const summary = {version:1,start:iso(start),end:iso(end),updated:iso(now)};
    for (const domain of ['btc','weather']) {
      const all = [...this.entries.values()].filter(r => byId.get(r.id).domain === domain);
      const recorded = all.filter(r => r.type === 'forecast');
      const settled = recorded.filter(r => this.labels.has(r.id))
        .map(r => ({...r, outcome:this.labels.get(r.id).outcome}));
      summary[domain] = {recorded:recorded.length,pending:recorded.length-settled.length,
        settled:settled.length,missed:all.length-recorded.length,scores:marketScores(settled,domain)};
    }
    return summary;
  }
}
