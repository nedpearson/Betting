// Read-only research estimate. Uses the checked QuickMarket from readQuarter.
// The same transformation is used in each historical fold and on the client.
import snapshot from './quarterForecast.json' with {type:'json'}
import type { QuickMarket } from './quarterHighlights'
import {quoteNumber} from './quoteMath.ts'

type Scores = {n:number, contracts:number, days:number, brier:number, marketBrier:number,
  logLoss:number, marketLogLoss:number, brierDelta95:number[], logLossDelta95:number[]}
type Archive = {schema:number,from:string,through:string,contracts:number,available:string,
  holdout:Scores, cells:Record<string,number[]>}
const archive = snapshot as unknown as Archive
export const quarterForecastStudy = {from:archive.from,through:archive.through,
  contracts:archive.contracts,holdout:archive.holdout}
const seriesNames=['KXBTC15M','KXETH15M','KXSOL15M','KXXRP15M']
type Side='YES'|'NO'

export function forecastKey(series:string,minutes:number,side:Side,midpoint:number) {
  const ticks=Math.round(midpoint*20000)
  const favorite=side==='YES'?ticks:20000-ticks
  if(!seriesNames.includes(series) || !Number.isInteger(minutes) || minutes<1 || minutes>14 ||
    !['YES','NO'].includes(side) || !(favorite>10000 && favorite<20000)) return null
  return [series,minutes,side,Math.floor(favorite/2000)].join('/')
}

// Compact cells store contracts, favorite wins, days, sum of expected wins
// in half-ticks, and the day-cluster standard error in parts per million.
export function fromCell(cell:number[]|undefined,midpoint:number,side:Side) {
  if(!cell || cell.length!==5 || !cell.every(Number.isSafeInteger)) return null
  const [count,wins,days,expected,se]=cell
  if(!(count>=30 && days>=10 && days<=56 && days<=count && count<=days*96 &&
       wins>=0 && wins<=count && expected>10000*count && expected<20000*count &&
       se>=0 && se<=1000000 && midpoint>0 && midpoint<1) ||
       !['YES','NO'].includes(side) || (side==='YES'?midpoint<=.5:midpoint>=.5)) return null
  const correction=(wins-expected/20000)/(count+200)
  const yes=Math.min(.9999,Math.max(.0001,midpoint+(side==='YES'?correction:-correction)))
  // Sensitivity, not an individual prediction interval. Avoid zero uncertainty
  // for all-win groups using a Jeffreys-smoothed binary rate variance floor.
  const floor=Math.sqrt((wins+.5)*(count-wins+.5)/((count+1)**2*(count+2)))
  const radius=1.96*Math.max(se/1e6,floor)
  return {yes,no:1-yes,lower:Math.max(0,yes-radius),upper:Math.min(1,yes+radius),
    midpoint,count,days,side,wins}
}

export function quarterForecast(row:QuickMarket|null|undefined) {
  if(!row || archive.schema!==1) return null
  const {market,seconds,spread,series,midpoint,favorite}=row
  if((favorite!=='YES' && favorite!=='NO') || !Number.isInteger(seconds) || seconds<=30 || seconds>840 ||
      !(row.size>=1 && spread>0 && spread<=3) || market?.status!=='active' ||
      !market.ticker?.startsWith(series+'-') || market.strike_type!=='greater_or_equal') return null
  const open=Date.parse(market.open_time)
  if(!(open>Date.parse(archive.available) && Date.parse(market.close_time)-open===900000)) return null
  const bid=quoteNumber(market.yes_bid), ask=quoteNumber(market.yes_ask)
  if(bid===null || ask===null || !(bid>0 && bid<ask && ask<1) ||
     (favorite==='YES'?bid<=.5:ask>=.5) || Math.abs((bid+ask)/2-midpoint)>1e-9 ||
     Math.round((ask-bid)*10000)/100!==spread) return null
  const minutes=Math.ceil(seconds/60), key=forecastKey(series,minutes,favorite,midpoint)
  const estimate=key && fromCell(archive.cells[key],midpoint,favorite)
  return estimate ? {...estimate,minutes,through:archive.through} : null
}
