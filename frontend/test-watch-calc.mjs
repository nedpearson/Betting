import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { priceWeatherContract } from './src/weatherOdds.ts';

const result = await build({ entryPoints:['api/_watch_calc.ts'], bundle:true, write:false,
  platform:'node', format:'esm' });
const { calculateSignal } = await import('data:text/javascript;base64,' +
  Buffer.from(result.outputFiles[0].text).toString('base64'));

const now = Date.parse('2028-01-16T03:30:00Z');
const stamp = (delta=0) => new Date(now+delta).toISOString();
const event = 'KXHIGHNY-28JAN15', ticker = event+'-B46.5';
const close_time = '2028-01-16T04:59:00Z';
const holding = {ticker,side:'no',contracts:'5.25',max_payout:'5.25',cost_basis:'2.10',
  cost_basis_excludes_fees:true,realized_pnl:'0.30',fees_paid:'0.12'};
const book = {ticker,fetched_at:stamp(),close_time,feeRate:.07,
  yes:[[.25,7]], no:[[.73,1.14],[.71,2],[.69,9],[.65,20]]};
function weather() {
  const strikes = [['T42','less',null,42,.05],['B42.5','between',42,43,.15],
    ['B44.5','between',44,45,.25],['B46.5','between',46,47,.4],
    ['B48.5','between',48,49,.10],['T49','greater',49,null,.05]];
  const contracts = strikes.map(([suffix,strike_type,floor_strike,cap_strike,p])=>({
    ...priceWeatherContract({ticker:event+'-'+suffix,strike_type,floor_strike,cap_strike,
      yes_bid:(p-.01).toFixed(2),yes_ask:(p+.01).toFixed(2),no_bid:(1-p-.01).toFixed(2),no_ask:(1-p+.01).toFixed(2)},p),
    status:'active',close_time,
  }));
  return {event,contracts,city:{key:'nyc',station:'KNYC'},terms_verified:true,
    validation:{status:'research_only'},retrieved:stamp(),quotes_fetched_at:stamp(),
    climate_day:{start:'2028-01-15T05:00:00Z',end:'2028-01-16T05:00:00Z'},
    model:{forecast:{mu:46,sigma:1.5,models:3},current:{time:stamp(-30000),source:'minuteTemp',f:40},
      readings:'minuteTemp',running_high:{lo:41,hi:42},over:false},
    minute_board:{high_f:41.5,markets:contracts.map(c=>({ticker:c.ticker,event_ticker:event}))}};
}
const read = (p=holding,b=book,w=weather(),at=stamp()) => calculateSignal(p,at,w,b,now);

test('monitor uses held NO, exact fractional depth, lowest consumed bid, and common basis',()=>{
  const signal=read();
  assert.deepEqual(signal,{ticker,side:'NO',contracts:5.25,action:'SELL',modelValidated:false,win:.6,netBid:36319/52500,
    quantity:5.25,limit:.69,avg:3.7081/5.25,exitFee:.0762,proceeds:3.6319,sell:1.7119,
    hold:1.23,at:now,closes:Date.parse(close_time),source:'MinuteTemp',reason:'Net sale proceeds exceed the modeled settlement payout.'});
  const yes=read({...holding,side:'yes'});
  assert.equal(yes.limit,.25);
  assert.equal(yes.action,'HOLD');
  assert.equal(yes.win,.4);
  assert.equal(yes.hold,.18);
});

test('a private MinuteTemp hold blocks a fallback exit decision while preserving executable bids',()=>{
  const w=weather();
  delete w.minute_board;
  w.model.readings=w.model.current.source='NWS';
  const unflagged=read(holding,book,w);
  assert.equal(unflagged.source,'NWS');
  assert.equal(unflagged.action,'SELL');
  w.minute_hold='Waiting for a fresh MinuteTemp high and temperature.';
  const flagged=read(holding,book,w);
  for (const key of ['action','hold','win','source']) assert.equal(flagged[key],null);
  for (const key of ['limit','quantity','sell','netBid']) assert.equal(flagged[key],unflagged[key]);
});

test('a forecast self-label cannot authorize live exits without station, study and model approval',()=>{
  const w=weather();
  w.validation={status:'validated',study:'not-reviewed',version:'unknown'};
  w.modelValidated=true;
  const result=read(holding,book,w);
  assert.equal(result.modelValidated,false);
  assert.equal(result.limit,.69);
});

test('no bids and partial NO bids can be reported without inventing a full sale',()=>{
  const empty=read(holding,{...book,no:[]});
  assert.equal(empty.action,'HOLD');
  assert.equal(empty.quantity,0);
  for (const key of ['limit','avg','exitFee','sell','proceeds','netBid']) assert.equal(empty[key],null);
  const partial = read(holding,{...book,no:book.no.slice(0,2)});
  assert.equal(partial.action,'HOLD');
  assert.equal(partial.quantity,3.14);
  assert.equal(partial.limit,.71);
  assert.equal(partial.proceeds,2.2076);
  assert.equal(partial.exitFee,.0446);
  assert.equal(partial.sell,null);
  assert.equal(partial.netBid,null);
  assert.equal(partial.hold,1.23);
  const exact = read(holding,{...book,no:[[.73,1.14],[.71,4.11],[.41,50]]});
  assert.equal(exact.limit,.71);
});

test('stale, unavailable, mismatched or disputed forecasts never trigger SELL or erase visible bids',()=>{
  for (const change of [w=>w.contracts[2].conflict=true,w=>w.contracts[3].ticker=event+'-B49.5',
    w=>w.model.public_high_conflict=true,w=>delete w.minute_board,w=>delete w.city,
    w=>w.terms_verified=false,w=>w.city.station='OTHER',w=>w.retrieved=stamp(-90000),
    w=>w.contracts.pop(), w=>w.model=null,w=>w.event='OTHER']) {
    const w=weather();change(w);
    const signal=read(holding,book,w);
    for (const key of ['action','hold','win']) assert.equal(signal[key],null,String(change));
    assert.equal(signal.limit,.69);
    assert.equal(signal.sell,1.7119);
  }
  assert.equal(read(holding,book,null).action,null);
});

test('refuse stale account, bad quantity, unsupported station, wrong close or invalid depth',()=>{
  for (const patch of [{side:'unknown'},{contracts:'-5.25',side:'yes'},{contracts:'0'},{fees_paid:null},
    {max_payout:'oops'},{cost_basis_excludes_fees:false},{close_time:stamp()}])
    assert.equal(read({...holding,...patch}),null);
  for (const name of ['KXHIGHAAA-28JAN15-B46.5',event+'-B46.5?extra','KXHIGHNY-28JAN99-T50'])
    assert.equal(read({...holding,ticker:name},{...book,ticker:name}),null);
  for (const patch of [{ticker:'other'},{no:[[.71,1],[.73,2]]},{no:[[.8,100]]},
    {no:[[.71,1.123]]},{no:[[.72,1]],feeRate:null},{feeRate:null},{fetched_at:stamp(-25000)},
    {fetched_at:stamp(1)},{fetched_at:stamp(5500)},{close_time:stamp(60000)}])
    assert.equal(read(holding,{...book,...patch}),null);
  assert.equal(read(holding,book,weather(),stamp(-90000)),null);
  assert.equal(calculateSignal(holding,stamp(),weather(),undefined,now),null);
  assert.equal(calculateSignal(holding,close_time,weather(),{...book,fetched_at:close_time},Date.parse(close_time)),null);
});
