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

const schema = {
  type: 'object', additionalProperties: false, required: ['reviews'], properties: {
    reviews: { type: 'array', items: {
      type: 'object', additionalProperties: false, required: ['index', 'action', 'why'], properties: {
        index: { type: 'integer' }, action: { type: 'string', enum: ['HOLD', 'SELL'] },
        why: { type: 'string' },
      },
    } },
  },
};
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

function validate(value, positions) {
  if (!exact(value, ['reviews']) || !Array.isArray(value.reviews) ||
      value.reviews.length !== positions.length) return null;
  const ordered = [];
  for (const review of value.reviews) {
    if (!exact(review, ['index', 'action', 'why'])) return null;
    const { index, action, why } = review;
    if (!Number.isInteger(index) || index < 0 || index >= positions.length || ordered[index]) return null;
    const { win, netBid } = positions[index];
    if (action !== (netBid !== null && netBid > win ? 'SELL' : 'HOLD') ||
        typeof why !== 'string' || !why.trim() || why.length > 180) return null;
    ordered[index] = { index, action, why: explanation(why, positions[index], action) };
  }
  return ordered;
}

export async function exitReview(req, res, env = process.env, local = false) {
  const key = reviewGate(req, res, env, local);
  if (!key) return;
  const result = await reviewExits(req.body, key);
  const status = !result.error ? 200 : result.code === 'invalid_input' ? 400 : result.code === 'refusal' ? 422 : 502;
  return res.status(status).json(result);
}

// Both paths validate the same four fields. The scheduler reserves a daily slot before calling.
export async function reviewExits(body, key) {
  const input = exitInput(body);
  if (!input) return { error: 'Invalid weather comparison', code: 'invalid_input' };
  const result = await structuredReview(key, 'weather_exit_review', schema, instructions, input, 2400);
  if (result.error) return result;
  const reviews = validate(result.value, input.positions);
  if (!reviews) return { error: 'Astra comparison could not be verified', code: 'invalid_output' };
  return { model: MODEL, reviews };
}
