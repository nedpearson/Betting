import { provider } from './_access.js';
import type { PaperGroup } from './_watch_feed.js';
import { paperSettlement } from './_paper_settlement.js';

export async function paperStore(op:'paper'|'paper-state'|'tick'|'settle'|'test', args:Record<string,unknown> = {}) {
  const result = await provider('/rest/v1/rpc/boi_paper_watch',{p_gate:process.env.BOI_MEMBER_GATE,op,args});
  const data = result.data;
  if (!result.ok || !data || typeof data !== 'object' || data.error) throw Error('Simulation unavailable');
  return data;
}

// The private journal consumes only snapshots from a successfully saved run.
// Public GETs resolve expired holdings. This module has no order client.
export async function recordPaper(groups:PaperGroup[], observed:number) {
  const { due } = await paperStore('tick',{groups, observed});
  if (!Array.isArray(due) || !due.length) return;
  const now = Date.now();
  const rows = await Promise.all([...new Set(due)].slice(0,3).map(async ticker => {
    const winner = typeof ticker === 'string' && await paperSettlement(ticker,now);
    return winner ? {ticker,winner} : null;
  }));
  if (rows.some(Boolean)) await paperStore('settle',{rows:rows.filter(Boolean)});
}
