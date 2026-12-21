import test from 'node:test'
import assert from 'node:assert/strict'
import { choose, fit, minuteIndex, predict, spotFeature, study } from './scripts/quarter-spot.mjs'

const split=Date.parse('2026-12-14T00:00:00Z')/1000, day=86400
const iso=t=>new Date(1000*t).toISOString()
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,a+' vs '+b)
const quote=(bid,ask)=>({yesBid:bid,yesAsk:ask,mid:(bid+ask)/2})
const book=quote(.49,.51)
const row=(open,patch={})=>({open,book,z:1,asset:'BTC',outcome:1,available:iso(open+901),...patch})

test('spot move starts at the close ending at open, lags a full minute and needs 60 complete returns',()=>{
  const bars=Array.from({length:64},(_,i)=>{
    const close=100*Math.exp(.001*i)
    return [split+(i-52)*60,close,close,close,close,1]
  })
  const feature=rows=>spotFeature(minuteIndex(rows),split)
  near(feature(bars),9/Math.sqrt(5+1/3))
  // Index 60 ends at open + 9m. Index 61 begins then and is unavailable.
  bars[61][4]=999999
  assert.equal(feature(bars),feature(bars.slice(0,61)))
  assert.equal(feature(bars.filter((_,i)=>i!==60)),null)
  assert.equal(feature(bars.slice(1)),null)
  assert.throws(()=>minuteIndex([...bars,bars[1]]),/Duplicate/)
  const flat=bars.map(r=>[...r.slice(0,4),100,1])
  assert.equal(feature(flat),null)
  bars[51][5]=0
  assert.equal(feature(bars),null)
})

test('offset and ridge on summed losses preserve midpoint for a balanced sample',()=>{
  const rows=Array.from({length:100},(_,i)=>row(split,{outcome:i%2,z:0}))
  assert.deepEqual(fit(rows,true),[0,0,0])
  near(predict(quote(.18,.22),1,[0,0,0]),.2)
  const [a,b]=fit(rows.slice(1),false)
  near(99*predict(book,0,[a,b])-50+10*a,0)
  assert.equal(b,0)
})

test('full cost threshold and spread gate allow both sides and abstention',()=>{
  assert.equal(choose(book,.565),'yes')
  assert.equal(choose(book,.435),'no')
  for(const p of [.56499,.43501,.5,NaN,1.01])assert.equal(choose(book,p),null)
  assert.equal(choose(quote(.48,.51),.8),'yes')
  assert.equal(choose(quote(.4799,.51),.8),null)
})

test('split excludes labels at the cutoff, changes to later data cannot change fits or entries',()=>{
  const train=Array.from({length:60},(_,i)=>row(split-day+i*900))
  const late=row(split-900,{available:iso(split)})
  const test=[row(split,{later:quote(.19,.20)}),row(split+day,{outcome:0,asset:'ETH'})]
  const a=study([...train,late,...test],split)
  const b=study([...train,...test.map(r=>({...r,outcome:1-r.outcome,expiration_value:1000,later:quote(.8,.81)}))],split)
  assert.deepEqual(a.fit,b.fit)
  assert.equal(a.coverage.train.lateLabel,1)
  assert.equal(a.coverage.train.matched,60)
  assert.equal(a.coverage.test.matched,2)
  assert.equal(a.all.n,2)
  assert.equal(a.all.market.net,null)
  assert.equal(a.byAsset.SOL.spot.brier,null)
  const s=a.all.spot
  assert.equal(s.yes,2)
  assert.equal(s.yes,b.all.spot.yes)
  near(s.cost,1.07)
  near(s.net,-.07)
  near(s.withoutBestDay,-.535)
  assert.equal(s.delayed.missing,1)
  near(s.delayed.net,.775)
  assert.equal(a.byDay['2026-12-14'].spot.wins,1)
  assert.equal(a.byDay['2026-12-15'].spot.wins,0)
  assert.equal(a.all.spot.eligibleBooks,2)
  assert.equal(a.all.spot.positiveEdges,2)
  assert.ok(a.all.spot.maxEdge>.03)
  assert.ok(s.omitDayDelta.brier[0]<0 && s.omitDayDelta.brier[1]>0)
  assert.equal(a.byDay['2026-12-14'].spot.omitDayDelta.logLoss,null)
})

test('coverage distinguishes book, spot and label gaps and keeps wide quotes for paired scoring',()=>{
  const train=[row(split-day),row(split-day+900,{outcome:0})]
  const test=[row(split,{book:null}),row(split+900,{z:null}),row(split+1800,{book:quote(.8,.9)})]
  const a=study([...train,...test],split)
  assert.deepEqual(a.coverage.test,{expected:2688,finalized:3,missingBook:1,missingSpot:1,lateLabel:0,matched:1})
  assert.equal(a.all.spot.eligibleBooks,0)
  assert.equal(a.all.spot.maxEdge,null)
  near(a.all.spot.brier,.0225)
  assert.throws(()=>study([...train,row(split+7*day)],split),/outside study/)
})

test('NO pays one minus the bid and delay reprices the locked side, even after a reversal',()=>{
  const train=Array.from({length:60},(_,i)=>row(split-day+i*900,{outcome:0}))
  const test=row(split,{outcome:0,later:quote(.09,.1)})
  const s=study([...train,test],split).all.spot
  assert.equal(s.no,1)
  near(s.net,.465)
  near(s.delayed.net,.075)
})
