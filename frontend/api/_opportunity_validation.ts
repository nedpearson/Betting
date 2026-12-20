import { isUncertifiedWeather } from '../src/weatheredge.js';
import { qualify } from '../src/qualification.js';

export const RESEARCH_ONLY_REASON = 'Live model probabilities have not been validated against enough out-of-sample settlements.';

type RecordValue = Record<string, unknown>;
export type ResearchOpportunity = RecordValue & {
  ticker: string;
  validation: { status: 'validated' | 'research_only'; reason?: string };
};
const record = (value: unknown): value is RecordValue => typeof value === 'object' && value !== null && !Array.isArray(value);

// Keep numerical research unchanged. Missing/unknown metadata never becomes
// validation, and the current local evaluator is always research-only.
export function researchOpportunity(value: unknown, local = false): ResearchOpportunity | null {
  if (!record(value) || typeof value.ticker !== 'string' || !value.ticker.trim()
      || typeof value.action !== 'string' || !['BUY_YES', 'BUY_NO'].includes(value.action) || isUncertifiedWeather(value)) return null;
  const validation = record(value.validation) ? value.validation : {};
  if (!local && qualify(value)) {
    return { ...value, ticker: value.ticker, validation: { ...validation, status: 'validated' } };
  }
  const reason = !local && validation.status === 'research_only' && typeof validation.reason === 'string' && validation.reason.trim()
    ? validation.reason.trim() : RESEARCH_ONLY_REASON;
  return { ...value, ticker: value.ticker, recommended_contracts: null, recommended_stake: null,
    validation: { status: 'research_only', reason } };
}

export function researchOpportunities(value: unknown, local = false): ResearchOpportunity[] {
  return Array.isArray(value) ? value.map(item => researchOpportunity(item, local)).filter((item): item is ResearchOpportunity => item !== null) : [];
}

export function opportunityListStatus(items: ResearchOpportunity[]) {
  if (!items.length) return 'NO_CANDIDATES';
  const validated = items.filter(item => item.validation.status === 'validated').length;
  return validated === items.length ? 'VALIDATED_CANDIDATES' : validated ? 'MIXED_VALIDATION' : 'RESEARCH_ONLY';
}
