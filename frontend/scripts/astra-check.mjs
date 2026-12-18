// One real, non-trading review checks model access, billing and structured output.
import { analyze, MODEL } from '../api/_astra.mjs';
const result = await analyze({domain:'market',evidence:['Access test. No market data supplied.']},process.env.OPENAI_API_KEY);
console.log(MODEL, result.review ? 'Structured review succeeded' : result.code);
if (!result.review) process.exitCode = 1;
