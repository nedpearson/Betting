import { ownerRoute } from './_access.js';
import { tryProxyToBackend } from './_backend.js';
import { evaluateLiveMarkets } from './_eval.js';
import { opportunityListStatus, researchOpportunities } from './_opportunity_validation.js';

async function handler(req: any, res: any) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
  res.setHeader('Surrogate-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');

  // Normalize both proxy lists; an upstream count or label is not validation.
  const backendRes = await tryProxyToBackend('/api/opportunities');
  if (backendRes.proxied && backendRes.data && (Array.isArray(backendRes.data.opportunities) || Array.isArray(backendRes.data.likelyWinners))) {
    const opportunities = researchOpportunities(backendRes.data.opportunities);
    const likelyWinners = researchOpportunities(backendRes.data.likelyWinners);
    if (opportunities.length || likelyWinners.length) {
      return res.status(200).json({ checked_at: new Date().toISOString(), count: opportunities.length, opportunities, likelyWinners,
        status: opportunityListStatus([...opportunities, ...likelyWinners]) });
    }
  }

  // Retain raw local estimates for research without asserting validation.
  const evaluated = await evaluateLiveMarkets();
  const opportunities = researchOpportunities(evaluated.opportunities, true);
  const likelyWinners = researchOpportunities(evaluated.likelyWinners, true);

  return res.status(200).json({
    count: opportunities.length,
    opportunities, likelyWinners,
    status: opportunityListStatus([...opportunities, ...likelyWinners]),
    checked_at: new Date().toISOString(),
  });
}

export default ownerRoute(handler);
