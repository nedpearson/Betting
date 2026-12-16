import { requireAuth } from './_auth.js';
import { attachValidationChecks } from './_agent_checks.js';
import { attachAccountAudit } from './_account_audit.js';
import { researchTelemetry } from './_research.js';
import { tryProxyToBackend, IS_BACKEND_CONFIGURED } from './_backend.js';

// Inventory only. An installed definition is not an observed worker.
const ROSTER = [
  {
    "name": "Agent-01-MarketDiscovery",
    "role": "Market Discovery & Universe Selection"
  },
  {
    "name": "Agent-02-LiveMarketMonitor",
    "role": "Sub-Second Order Book & Ticks Monitor"
  },
  {
    "name": "Agent-03-SportsIntelligence",
    "role": "Live Game State & Stern (1994) Brownian Motion"
  },
  {
    "name": "Agent-04-CryptoIntelligence",
    "role": "Coinbase Spot Realized EWMA Volatility"
  },
  {
    "name": "Agent-05-EconomicIntelligence",
    "role": "BLS / FRED Macro Release Forecaster"
  },
  {
    "name": "Agent-06-WeatherIntelligence",
    "role": "Open-Meteo Ensemble & NWS Integer °F Settlement"
  },
  {
    "name": "Agent-07-NewsVerification",
    "role": "Authoritative RSS Wire & SHA-256 Deduplication"
  },
  {
    "name": "Agent-08-QuantitativeForecasting",
    "role": "Multi-Model Probability Ensembles & Bootstrap CI"
  },
  {
    "name": "Agent-09-MarketMicrostructure",
    "role": "Multi-Tier Price Grid & Depth Impact Engine"
  },
  {
    "name": "Agent-10-ExpectedValueAnalyst",
    "role": "Exact Quadratic Fee Deduction & Net ROI Solver"
  },
  {
    "name": "Agent-11-PortfolioRiskManager",
    "role": "Hard Risk Limits & Absolute Trade VETO Power"
  },
  {
    "name": "Agent-12-TradeExecutionAdvisor",
    "role": "Execution Routing & Paper Fill Simulator"
  },
  {
    "name": "Agent-13-ModelValidation",
    "role": "Out-of-Sample Calibration (Brier, Log-Loss, ECE)"
  },
  {
    "name": "Agent-14-BehavioralRisk",
    "role": "Anti-Revenge Trading & Post-Loss Cool-Offs"
  },
  {
    "name": "Agent-15-SystemReliability",
    "role": "Token Bucket Rate Limits & P50/P95 Latency"
  },
  {
    "name": "Agent-16-ChiefInvestmentOfficer",
    "role": "Master Multi-Agent Coordinator & Best Trade Gate"
  }
];
function memberAgentInventory(agents:any[]) {
  return agents.map(a => {
    const id=Number(a.name?.split('-')[1]);
    return id===11 || id===14 ? {...a,status:'PERSONAL_ACCOUNT_REQUIRED',last_active_utc:null,decisions_count:null,errors_count:null,last_error:null,
      recent_logs:[{summary:'Open My Kalshi Account to check your own read-only account connection. Owner account audits are private.'}]} : a;
  });
}
export default async function handler(req: any, res: any) {
  const user = await requireAuth(req, res);
  if (!user) return;
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') return res.status(405).json({error:'Method not allowed'});
  const worker = await researchTelemetry();
  if(worker) {
    const scopedAgents=user.role==='owner' ? await attachAccountAudit(worker.agents) : memberAgentInventory(worker.agents);
    return res.status(200).json({count:scopedAgents.length,agents:attachValidationChecks(scopedAgents,worker,IS_BACKEND_CONFIGURED),operational_mode:worker.operational_mode});
  }
  if(user.role!=='owner') {
    const agents=memberAgentInventory(ROSTER.map(a=>({...a,status:'WORKER_NOT_CONFIGURED',last_active_utc:null,decisions_count:null,errors_count:null,last_error:null,recent_logs:[]})));
    return res.status(200).json({count:agents.length,agents,operational_mode:'inventory_only'});
  }
  const backend = await tryProxyToBackend('/api/agents');
  if (backend.proxied && Array.isArray(backend.data?.agents) && backend.data.agents.length) {
    const now = Date.now();
    const agents = backend.data.agents.map((a:any) => {
      const age = now - Date.parse(a.last_active_utc);
      return {...a, status: a.status === 'ACTIVE' && (!Number.isFinite(age) || age < -2000 || age > 90000) ? 'STALE' : a.status};
    });
    return res.status(200).json({count:agents.length, agents, operational_mode:'persistent_backend'});
  }
  const agents = ROSTER.map(a => ({...a,status:(backend.configured||process.env.BOI_TELEMETRY_URL)?'BACKEND_UNREACHABLE':'WORKER_NOT_CONFIGURED',
    last_active_utc:null, decisions_count:null, errors_count:null, last_error:null, recent_logs:[]}));
  return res.status(200).json({count:agents.length,agents,operational_mode:'inventory_only'});
}
