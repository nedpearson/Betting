// Owner access is checked by the markets route. No account or order API here.
import { MODEL, reviewGate, structuredReview } from './_astra.mjs';

const contract = /^KXHIGH(?:NY|CHI|MIA|LAX|DEN|AUS)-([0-9]{2})([A-Z]{3})([0-9]{2})-(?:B-?\d{1,3}\.5|T-?\d{1,3})$/;
const months = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ');
function dailyHigh(ticker) {
  const match = typeof ticker === 'string' && contract.exec(ticker);
  if (!match) return false;
  const month = months.indexOf(match[2]);
  return month >= 0 && new Date(Date.UTC(2000 + Number(match[1]), month, Number(match[3]))).getUTCMonth() === month;
}
const unit = n => Number.isFinite(n) && n >= 0 && n <= 1;
const exact = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));

export function exitInput(body) {
  if (!exact(body, ['positions']) || !Array.isArray(body.positions) ||
      body.positions.length < 1 || body.positions.length > 12) return null;
  const positions = [], seen = new Set();
  for (const row of body.positions) {
    if (!exact(row, ['ticker', 'side', 'win', 'netBid'])) return null;
    const { ticker, side, win, netBid } = row;
    if (!dailyHigh(ticker) || seen.has(ticker) || !['YES', 'NO'].includes(side) ||
        !unit(win) || (netBid !== null && !unit(netBid))) return null;
    seen.add(ticker);
    // Rebuild the four approved fields. Never pass through request metadata.
    positions.push({ ticker, side, win, netBid });
  }
  return { positions };
}

function reviewSchema(plan) {
  const properties = {
    index: { type: 'integer' }, action: { type: 'string', enum: ['HOLD', 'SELL'] },
    why: { type: 'string' },
    ...(plan ? { rule: { type: 'string', enum: ['MATCH_NO', 'VALUE', 'WAIT'] } } : {}),
  };
  return {
    type: 'object', additionalProperties: false, required: ['reviews'], properties: {
      reviews: { type: 'array', items: {
        type: 'object', additionalProperties: false, required: Object.keys(properties), properties,
      } },
    },
  };
}
const schema = reviewSchema(false), planSchema = reviewSchema(true);
const instructions = `Review each daily temperature position using only the supplied snapshot.
Return one review per array element. Use its zero-based index and explain your decision in one short sentence.
win is the model probability of the side already held, including for NO. A win pays one dollar,
so win is also expected settlement dollars per contract. Do not invert it or change the forecast.
netBid is estimated proceeds per contract after incremental fees for selling the full position.
Entry costs apply equally to both alternatives. Compare the supplied decimals without rounding.
If netBid is null, choose HOLD because current bids cannot cover the full position.
If netBid exceeds win choose SELL. If lower choose HOLD. If equal choose HOLD with a tie explanation.
In why, compare the expected settlement value with the net bid, higher value first. Refer to the specific
side if useful. Example form "The net bid for YES is higher than the expected settlement value."
Do not give numbers, speculate on weather, promise a fill or infer profit or loss.
This is a read-only expected-value comparison. No orders, external information or tools.`;

const planInstructions = instructions + `
Separately return a rule for each position. Keep action and why about the full-position comparison above.
Group tickers by the first two hyphen-separated parts (city series and exact date), ignoring strike and sign.
Choose the same rule for every member of each group, regardless of action or netBid.
- MATCH_NO for at least two different tickers in a group, all NO. After verifying mutually exclusive
brackets locally, trim only the largest holding's excess over the second largest at live bids.
Retain matched shares. An opposite-side purchase on that same contract may replace that sale, never both.
- VALUE for a single ticker in a group. Sell only bid levels worth more after fees than modeled value,
otherwise hold.
- WAIT for every other group.
The app verifies event terms, private quantities, fees, depth and limit prices locally. Do not infer them.`;

function expectedRule(positions, index) {
  // Validated tickers may have negative strikes, e.g. "-B-2.5".
  const prefix = positions[index].ticker.split('-', 2).join('-') + '-';
  const group = positions.filter(p => p.ticker.startsWith(prefix));
  return group.length === 1 ? 'VALUE' : group.every(p => p.side === 'NO') ? 'MATCH_NO' : 'WAIT';
}

// Accept only explanations whose meaning agrees with this exact comparison.
// For unverifiable prose use the math directly. An invalid action fails the review.
function explanation(why, { side, win, netBid }, action) {
  if (netBid === null) return 'Current bids cannot cover the full ' + side + ' position.';
  if (netBid === win) return 'The estimated values are equal after fees.';
  const hold = '(?:expected|modeled|estimated) settlement (?:value|payout)';
  const sell = '(?:current )?(?:net|after-fee) (?:bid|sale value|sale price)';
  const [higher, lower] = action === 'SELL' ? [sell, hold] : [hold, sell];
  const term = s => '(?:the )?' + s + '(?: for (?:your )?' + side + ')?';
  const compare = '(?: exceeds | is (?:higher than|above|greater than) | beats )';
  if (new RegExp('^' + term(higher) + compare + term(lower) + '[.]?$', 'i').test(why)) return why;
  return action === 'SELL' ? 'The net bid exceeds expected settlement value for ' + side + '.'
    : 'Expected settlement value for ' + side + ' exceeds the net bid.';
}

function validate(value, positions, plan = false) {
  if (!exact(value, ['reviews']) || !Array.isArray(value.reviews) ||
      value.reviews.length !== positions.length) return null;
  const ordered = [];
  for (const review of value.reviews) {
    if (!exact(review, (plan ? planSchema : schema).properties.reviews.items.required)) return null;
    const { index, action, why } = review;
    if (!Number.isInteger(index) || index < 0 || index >= positions.length || ordered[index]) return null;
    const { win, netBid } = positions[index];
    if (action !== (netBid !== null && netBid > win ? 'SELL' : 'HOLD') ||
        typeof why !== 'string' || !why.trim() || why.length > 180) return null;
    ordered[index] = { index, action, why: explanation(why, positions[index], action) };
    if (plan) {
      if (review.rule !== expectedRule(positions, index)) return null;
      ordered[index].rule = review.rule;
    }
  }
  return ordered;
}

export async function exitReview(req, res, env = process.env, local = false) {
  if (!reviewGate(req, res, env, local)) return;
  if (!exitInput(req.body)) return res.status(400).json({ error: 'Invalid weather comparison', code: 'invalid_input' });
  // Old tabs can keep posting scans. Client-supplied win and netBid cannot
  // establish model approval. Only the server watch can authorize a review.
  return res.status(409).json({ error: 'Manual weather exit reviews are paused.', code: 'research_only' });
}

// The scheduler verifies approval and reserves a daily slot before calling.
export async function reviewExits(body, key) {
  return requestReview(body, key, false);
}

// Combine both checks in a single reserved request. No retry or second scan.
export async function reviewPlan(body, key) {
  return requestReview(body, key, true);
}

async function requestReview(body, key, plan) {
  const input = exitInput(body);
  if (!input) return { error: 'Invalid weather comparison', code: 'invalid_input' };
  if (plan && (typeof key !== 'string' || !key.trim())) return { error: 'Astra is not configured', code: 'unconfigured' };
  const result = await structuredReview(key, plan ? 'weather_plan_review' : 'weather_exit_review',
    plan ? planSchema : schema, plan ? planInstructions : instructions, input, 2400);
  if (result.error) return result;
  const reviews = validate(result.value, input.positions, plan);
  if (!reviews) return { error: 'Astra comparison could not be verified', code: 'invalid_output' };
  return { model: MODEL, reviews };
}
