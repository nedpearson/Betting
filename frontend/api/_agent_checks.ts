
// Audit observed worker inputs and actual execution configuration. Never certify a model from availability.
export function validationChecks(agents:any[],feeds:any[],calibration:any,backendConfigured:boolean,now=Date.now()){
 const ts=new Date(now).toISOString(), observed=agents.filter(a=>a.status==='ACTIVE'||a.status==='READ_ONLY_CHECKED').length;
 const weather=feeds.filter(f=>typeof f?.name==='string'&&f.name.startsWith('nws_'));
 const fresh=weather.filter(f=>f.state==='CONNECTED').length;
 const calibrationStatus=typeof calibration?.status==='string'?calibration.status:'EVIDENCE_UNAVAILABLE';
 const market=feeds.find(f=>f.name==='kalshi_market_snapshot');
 const summaries:Record<number,string>={
  8: 'Forecast input audit: '+fresh+'/'+weather.length+' NWS stations report source freshness. Independent probability evidence: '+calibrationStatus+'. No probabilities certified.',
  10: 'Value-analysis prerequisite audit: market source '+(market?.state||'UNAVAILABLE')+'; independent probability evidence '+calibrationStatus+'. No estimated edge or trade selection issued.',
  12: backendConfigured?'Execution audit: backend URL configured; execution authorization not verified. No orders submitted.':'Execution audit: no authoritative execution backend configured. Direct exchange submission remains disabled. No orders submitted.',
  16: 'Coordination audit: '+observed+'/'+agents.length+' monitoring or account roles reporting; forecast and risk certification remain separate gates.'
 };
 return agents.map(a=>{
  const id=Number(a.name?.split('-')[1]);
  if(!Object.prototype.hasOwnProperty.call(summaries,id))return a;
  return {...a,status:id===12&&!backendConfigured?'EXECUTION_DISABLED':'RESEARCH_GATE',last_active_utc:ts,decisions_count:null,errors_count:null,last_error:null,recent_logs:[{ts,summary:summaries[id]}]};
 });
}
export function attachValidationChecks(agents:any[],worker:any,backendConfigured:boolean){return validationChecks(agents,Array.isArray(worker.feeds)?worker.feeds:[],worker.calibration,backendConfigured)}
