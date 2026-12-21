// Import only new decision exports. Keep the study and all outputs private.
// node scripts/matched-results.mjs import DOWNLOAD_DIR NEW.jsonl [PRIOR.jsonl]
// node scripts/matched-results.mjs settle NEW.jsonl RESOLVED.jsonl
import {readFile, readdir, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {cityForTicker, climateDay} from '../src/weatherOdds.ts'
import {digest, eventPlan, iso, ladder, resolution} from './live-evidence.mjs'
import {OUTLOOK_VERSION,studyModels,validateStudy} from './matched-study.mjs'
import {MODEL, PROMPT_VERSION} from '../api/_astra.mjs'

const check = (ok, why) => { if (!ok) throw Error(why) }
const event = r=>r.ticker.split('-').slice(0,2).join('-')
const time = r=>Date.parse(r.asOf ?? r.recordedAt)

// Validate the full set before requesting any public listing. Never trust a file
// to choose a host, path or arbitrary query. Only the known city and date leave.
function events(records, now) {
  validateStudy(records,now)
  const decisions = Object.groupBy(records.filter(r=>r.type==='decision'),event)
  const results = Object.groupBy(records.filter(r=>r.type==='result'),event)
  return Object.entries(decisions).map(([id,rows])=>{
    const {ticker,asOf,rulesHash} = rows[0]
    const city = cityForTicker(ticker)
    const day = climateDay(ticker,city)
    const plan = eventPlan(city.key,day.start)
    check(id === plan.event && day.start <= Date.parse(asOf) && Date.parse(asOf) < day.end-60000,
      'Decision outside climate day')
    check(rows.length === 6 && /^[0-9a-f]{64}$/.test(rulesHash) &&
      rows.every(r=>r.rulesHash===rulesHash && r.asOf===asOf), 'Incomplete ladder, mixed snapshots or changed rules')
    const [first] = rows
    const outlook = first.version === OUTLOOK_VERSION
    const shared = ['review','reviewedAt','minuteAt','publicInputHash']
    if (outlook) shared.push('outlookReview','outlookStatus')
    check((outlook || first.version==='weather-comparison-v1') && rows.every(r=>r.station===city.station &&
      r.version===first.version &&
      r.model===MODEL && r.prompt===PROMPT_VERSION && shared.every(k=>r[k]===first[k])),
      'Different station, source snapshots or model versions')
    const {probs,review,reviewedAt,minuteAt,publicInputHash} = first
    const publicReview = /^[0-9a-f]{64}$/.test(publicInputHash) && Date.parse(asOf)-Date.parse(reviewedAt)<90000
    check((probs.astra === null || (review === 'clear' && publicReview)) &&
      (!outlook || probs.outlook === null || publicReview) &&
      (probs.minutetemp !== null) === (minuteAt !== null) &&
      (probs.hybrid === null || (probs.astra !== null && probs.minutetemp !== null)), 'Inconsistent model attribution')
    const strikes = new Set(rows.map(r=>r.ticker.slice(id.length+1)))
    const low = Math.min(...[...strikes].filter(s=>s[0]==='T').map(s=>Number(s.slice(1))))
    check(Number.isSafeInteger(low) && ['T'+low,'T'+(low+7),...[0,2,4,6].map(i=>'B'+(low+i+0.5))]
      .every(s=>strikes.has(s)), 'Invalid bracket coverage')
    for (const key of studyModels(first.version)) {
      const values = rows.map(r=>r.probs[key])
      check(values.every(p=>p===null) || (!values.includes(null) && Math.abs(values.reduce((s,p)=>s+p,0)-1) < 1e-6), 'Invalid event probability mass')
    }
    const labels = results[id]
    if (labels) {
      const {high,settledAt,recordedAt} = labels[0]
      const suffix = high<low ? 'T'+low : high>low+7 ? 'T'+(low+7) : 'B'+(low+2*Math.floor((high-low)/2)+0.5)
      check(labels.length===6 && Number.isSafeInteger(high) && Date.parse(settledAt)>=day.end &&
        labels.every(r=>r.high===high && r.recordedAt===recordedAt && r.settledAt===settledAt &&
          r.outcome===Number(r.ticker===id+'-'+suffix)), 'Incomplete or inconsistent results')
    }
    return {plan,rows,rulesHash,done:!!labels}
  })
}

async function read(file) {
  const text = await readFile(file,'utf8')
  check(text.endsWith('\n'), 'Incomplete study file')
  try { return text.trimEnd().split('\n').map(line=>JSON.parse(line)) }
  catch { throw Error('Malformed study JSON') }
}

export async function importDecisions(folder, prior, now=Date.now()) {
  const records = prior ? await read(prior) : []
  if (prior) events(records,now)
  const files = (await readdir(folder,{withFileTypes:true})).filter(e=>e.name.endsWith('.jsonl'))
  check(files.length, 'No JSONL exports found')
  for (const entry of files) {
    check(entry.isFile(), 'Expected a regular export file')
    const rows = await read(join(folder,entry.name))
    // One legacy event or one outlook sweep. A partial ladder cannot borrow
    // its missing contracts from a different download.
    check([6,12,18,24].includes(rows.length) &&
      rows.every(r=>r.type==='decision' && (rows.length===6 || r.version===OUTLOOK_VERSION)) &&
      Object.values(Object.groupBy(rows,r=>r.station)).every(group=>
        group.length===6 && group.every(r=>event(r)===event(group[0]))),
      'Expected a six-bracket export or an outlook sweep of up to four distinct stations')
    records.push(...rows)
  }
  records.sort((a,b)=>time(a)-time(b))
  events(records,now)
  return records
}

export async function finalize(records) {
  const combined = [...records]
  for (const {plan,rows,rulesHash,done} of events(records,Date.now())) {
    if (done || Date.now() < plan.day.end) continue
    const url = 'https://external-api.kalshi.com/trade-api/v2/markets?event_ticker='+encodeURIComponent(plan.event)+'&limit=100'
    const res = await fetch(url,{credentials:'omit',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)})
    check(res.ok, 'Public settlement listing unavailable')
    const listing = await res.json()
    const at = Date.now()
    const contracts = ladder(plan,listing)
    check(digest(contracts)===rulesHash && rows.every(r=>contracts.some(c=>c.ticker===r.ticker)),
      'Settlement terms differ from capture')
    // resolution derives its event ID from a UTC date. A late local decision may
    // fall on the next UTC date. Use the verified climate-day anchor for lookup.
    // The original decision was already checked to precede the close and every result.
    const outcome = resolution({city:plan.city.key,event:plan.event,contracts,asOf:iso(plan.day.start)},listing,at)
    if (!outcome) continue
    for (const {ticker,close,version} of rows) combined.push({type:'result',ticker,close,rulesHash,
      ...(version === OUTLOOK_VERSION && {version}),
      settledAt:outcome.settledAt,recordedAt:iso(at),high:outcome.high,outcome:Number(ticker===outcome.winner)})
  }
  events(combined,Date.now())
  return combined
}

export async function saveStudy(records, output) {
  const groups = events(records,Date.now())
  await writeFile(output,records.map(row=>JSON.stringify(row)+'\n').join(''),{mode:0o600,flag:'wx'})
  return {events:groups.length,finalized:groups.filter(g=>g.done).length}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode,source,output,prior,...extra] = process.argv.slice(2)
  check((mode==='import' || (mode==='settle' && !prior)) && source && output && !extra.length,
    'Use import DOWNLOAD_DIR NEW.jsonl [PRIOR.jsonl] or settle INPUT.jsonl NEW.jsonl')
  const records = mode==='import' ? await importDecisions(source,prior) : await finalize(await read(source))
  console.log(JSON.stringify(await saveStudy(records,output)))
}
