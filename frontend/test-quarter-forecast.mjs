import test from 'node:test'
import assert from 'node:assert/strict'
import snapshot from './src/quarterForecast.json' with {type:'json'}
import {fitCells,scoreFold} from './scripts/quarter-forecast.mjs'
import {forecastKey,fromCell,quarterForecast,quarterForecastStudy} from './src/quarterForecast.ts'

const day=86400, key='KXBTC15M/5/YES/6'
const near=(a,b)=>assert.ok(Number.isFinite(a) && Math.abs(a-b)<1e-9,a+' vs '+b)
const series='KXBTC15M'
const market={status:'active',strike_type:'greater_or_equal',ticker:series+'-26DEC202000-15',
  open_time:'2026-12-21T00:45:00Z',close_time:'2026-12-21T01:00:00Z',yes_bid:'0.64',yes_ask:'0.65'}
const row={series,market,seconds:300,favorite:'YES',midpoint:.645,size:2,spread:1}

test('exact integer half-tick bands are expressed on the favorite side',()=>{
  assert.equal(forecastKey(series,5,'YES',.6),key)
  assert.equal(forecastKey(series,5,'YES',.69995),key)
  assert.equal(forecastKey(series,5,'NO',.4),'KXBTC15M/5/NO/6')
  assert.equal(forecastKey(series,5,'NO',.40005),'KXBTC15M/5/NO/5')
  for(const args of [[series,15,'YES',.6],[series,0,'YES',.6],[series,5,'NO',.6],
    [series,5,'YES',.5],['KXBTC',5,'YES',.6]]) assert.equal(forecastKey(...args),null)
})

test('residual correction preserves quote variation, mirrors NO and reports conservative YES bounds',()=>{
  const cell=[100,70,20,1200000,80000]
  const y=fromCell(cell,.62,'YES'), n=fromCell(cell,.38,'NO')
  near(y.yes,.62+10/300)
  near(n.yes,1-y.yes)
  near(n.no,y.yes)
  near(n.lower,1-y.upper)
  near(y.upper-y.yes,1.96*.08)
  near(fromCell(cell,.64,'YES').yes-y.yes,.02)
  const certain=fromCell([100,100,20,1990000,0],.999,'YES')
  assert.ok(certain.lower<certain.yes && certain.upper===1 && certain.yes<1)
  for(const c of [undefined,[],[29,10,11,300000,1],[40,9,9,480000,1],[40,41,10,480000,1],
     [40,10,10,480000,-1],[40,10,10,800000,10]]) assert.equal(fromCell(c,.6,'YES'),null)
})

function sample(i) {
  const d=Math.floor(i/3),open=d*day+i%3*900
  return {series,day:d,open,settled:open+901,key,side:'YES',minute:5,mid:.6,y:d<5?1:0,ticker:series+'-'+i}
}

test('a cutoff-time settlement cannot enter its own fold and repeated same-day rows cluster together',()=>{
  const train=Array.from({length:30},(_,i)=>sample(i))
  const cutoff=10*day
  assert.deepEqual(fitCells(train,cutoff)[key],[30,15,10,360000,166667])
  assert.equal(fitCells(train.slice(1),cutoff)[key],undefined)
  const late={...sample(30),open:cutoff-900,settled:cutoff}
  const first=sample(31), next=sample(51)
  const {scores,eligible}=scoreFold([...train,late,first,next],cutoff)
  assert.equal(eligible,1)
  assert.equal(scores.length,1)
  const p=.6-3/230
  near(scores[0].brier,p**2)
  near(scores[0].marketBrier,.36)
  const revised=scoreFold([...train,{...late,y:1},{...first,y:1},{...next,y:1}],cutoff)
  near(revised.scores[0].brier,(1-p)**2)
  const mirror=train.map(r=>({...r,side:'NO',key:'mirror',mid:.4,y:1-r.y}))
  assert.deepEqual(fitCells(mirror,cutoff).mirror,fitCells(train,cutoff)[key])
})

test('client predicts only supported fresh-board rows after the archived training labels',()=>{
  const q=quarterForecast(row)
  near(q.yes,.614467889908257)
  assert.deepEqual([q.count,q.days,q.wins,q.side,q.minutes],[345,56,207,'YES',5])
  assert.equal(quarterForecast({...row,seconds:301}).minutes,6)
  const no=quarterForecast({...row,midpoint:.355,favorite:'NO',market:{...market,yes_bid:'0.35',yes_ask:'0.36'}})
  near(no.midpoint,.355)
  assert.equal(no.side,'NO')
  for(const patch of [{seconds:30},{seconds:841},{spread:4},{favorite:'NO'},{midpoint:.7},{size:0},
      {market:{...market,status:'closed'}},{market:{...market,ticker:'UNKNOWN'}},
      {market:{...market,open_time:'2026-12-21T00:00:00Z',close_time:'2026-12-21T00:15:00Z'}}])
    assert.equal(quarterForecast({...row,...patch}),null)
  assert.equal(quarterForecast(null),null)
})

test('dated snapshot counts independent contracts separately from repeated clocks and never approves trading',()=>{
  const {holdout:h}=quarterForecastStudy
  assert.equal(snapshot.promotionAllowed,false)
  assert.equal(snapshot.contracts,21248)
  assert.ok(Buffer.byteLength(JSON.stringify(snapshot))<80000)
  assert.deepEqual([h.folds.length,h.days,h.contracts,h.n],[5,35,13280,173212])
  for(const groups of [h.folds,Object.values(h.byMinute),Object.values(h.bySeries)]) {
    assert.equal(groups.reduce((s,r)=>s+r.n,0),h.n)
    for(const k of ['brier','marketBrier','logLoss','marketLogLoss'])
      near(groups.reduce((s,r)=>s+r[k]*r.n,0)/h.n,h[k])
  }
  for(const [k,cell] of Object.entries(snapshot.cells)) {
    const [name,minutes,side,band]=k.split('/')
    const p=(Number(band)+.5)/10,mid=side==='YES'?p:1-p
    assert.equal(forecastKey(name,Number(minutes),side,mid),k)
    assert.ok(fromCell(cell,mid,side))
  }
  assert.ok(h.brierDelta95[0]<0 && h.brierDelta95[1]>0 && h.logLossDelta95[0]>0)
})
