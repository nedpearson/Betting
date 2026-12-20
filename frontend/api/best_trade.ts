import { ownerRoute } from './_access.js';
import { tryProxyToBackend } from './_backend.js';
import { evaluateLiveMarkets } from './_eval.js';
import { RESEARCH_ONLY_REASON, researchOpportunity, type ResearchOpportunity } from './_opportunity_validation.js';

function researchResult(opportunity: ResearchOpportunity) {
  return {
    available: false,
    status: 'RESEARCH_ONLY',
    reason: opportunity.validation.reason || RESEARCH_ONLY_REASON,
    research_opportunity: opportunity,
    checked_at: new Date().toISOString(),
  };
}

async function handler(req: any, res: any) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
  res.setHeader('Surrogate-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');

  // Backend availability alone does not establish probability validation.
  const backendRes = await tryProxyToBackend('/api/best_trade');
  if (backendRes.proxied && backendRes.data?.available === true) {
    const opportunity = researchOpportunity(backendRes.data.opportunity);
    if (opportunity) {
      return res.status(200).json(opportunity.validation.status === 'validated'
        ? { available: true, status: 'VALIDATED OPPORTUNITY', checked_at: new Date().toISOString(), opportunity } : researchResult(opportunity));
    }
  }

  // Current local probabilities remain research estimates, even on live quotes.
  const { bestTrade, reason } = await evaluateLiveMarkets();
  const research = researchOpportunity(bestTrade, true);
  if (research) return res.status(200).json(researchResult(research));

  return res.status(200).json({
    available: false,
    status: 'NO QUALIFIED LIVE TRADE AVAILABLE',
    reason: reason || 'No validated live opportunity is available. Model research does not establish a trading advantage.',
    checked_at: new Date().toISOString(),
  });
}

export default ownerRoute(handler);
