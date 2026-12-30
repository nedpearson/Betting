import { provider } from './_access.js';

export async function minuteStore(op:'status'|'begin'|'save', args:Record<string,unknown> = {}) {
  const r = await provider('/rest/v1/rpc/boi_minute_paper',{p_gate:process.env.BOI_MEMBER_GATE,op,args});
  if (!r.ok || !r.data || typeof r.data !== 'object' || r.data.error) throw Error('Paper test unavailable');
  return r.data;
}
