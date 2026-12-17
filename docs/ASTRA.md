# Astra research and historical replay

Astra reviews a snapshot when you click **Review with Astra**. Check **Review inputs** first. The review cites the supplied items by number, challenges assumptions and suggests checks. Its flags are unverified. They have zero weight in the live model. The app never sends holdings, private minuteTemp readings, estimates computed from those readings, trading credentials or order requests to the review service. Keep pasted evidence public. The model has no browsing tools. News comes from pasted excerpts, public comments and the available NWS discussions.

## Windows quick start

Use Node.js 24 and a project key from [OpenAI Platform](https://platform.openai.com/api-keys). From the repository root in PowerShell, run the following to check access and replay the included sample.

```powershell
.\frontend\scripts\Run-Astra.ps1 -Backtest
```

The script uses the current session's OPENAI_API_KEY first, then an existing frontend/.env.local. Otherwise it prompts with hidden input and creates that file with the web feature enabled. It never overwrites an existing file. This file holds a plaintext secret. Keep it private and outside source control. If the file already exists without a valid key, configure the missing values privately before running. To run only the access check, omit -Backtest. Each access check makes one small billable request. A complete replay can make 60 additional requests. Results are cached for repeat runs. No package install is needed for these commands.

## App and command line

For the local web app use `npm ci` then `npm run dev` in frontend. Set OPENAI_API_KEY and BOI_AI_REVIEW_ENABLED=true in the server environment or frontend/.env.local and restart Vite. The existing Python service still handles other local routes. The two review routes run in the Vite dev server on loopback or the Vercel markets function in production. Keep Vercel Authentication on for all deployments, as specified in [the owner release guide](PRIVATE_SIMPLE_UI_RELEASE.md). Configure secrets separately on the server, never with a VITE_ prefix. The origin check and 15 requests per minute per process are additional safeguards. They cannot replace authentication or a project budget.

Use the following commands from frontend. The first works offline. The second checks structured responses from [gpt-6.3-astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra). The third runs the comparison. No alternate model is used.

```sh
npm run backtest -- scripts/sample/settled.json
npm run astra:check
npm run backtest -- --astra scripts/sample/settled.json
```

The report is in frontend/data under baseline_only.json, unavailable.json, partial.json or complete.json. Import it in **More → Model accuracy → Historical replay**. The app reads the file locally. Only numeric aggregates from the selected group are sent when you explicitly request a retrospective review. A retrospective review does not count as a forecast. For a failed request, check the reported error code. The comparison stops on the first provider error and only scores the subset with valid paired reviews. Retrying reuses successful reviews in data/reviews keyed by model, prompt version and input. Keep that directory for reproducibility. Model output can vary on a fresh run.

## Historical baseline

The included sample contains 60 reconstructed decisions from public sources. No Astra responses were available for this baseline. All monetary values below are simulated USD. Scores use one forecast per event and lower scores are better.

| Sample | Events | Current Brier | Market midpoint Brier | Always blend 50% Brier | Current log loss | Wins / trades | Net after fees |
|---|---:|---:|---:|---:|---:|---:|---:|
| Weather | 24 | 0.3869 | 0.2455 | 0.2800 | 1.0171 | 3 / 7 | −1.04 |
| Bitcoin | 36 | 0.2395 | 0.2161 | 0.2240 | 0.6692 | 0 / 3 | −15.78 |
| Combined | 60 | 0.2984 | 0.2279 | 0.2464 | 0.8084 | 3 / 10 | −16.82 |

The baseline cost $18.75 plus $1.07 in modeled fees. Charging an additional half cent per contract for slippage reduces the result to −$17.52. The three BTC signals account for 133 of the 140 contracts. The midpoint is a forecast benchmark, not an executable price. This short, clustered sample cannot establish profitability.

**Weather.** Dec 7–16, 2026, New York, Chicago, Miami and Los Angeles. At 23:00 local standard time before each climate day, select the highest two-sided YES midpoint and apply the existing weather model and day-ahead conflict rules. Use one contract per signal. Prior 12 UTC GFS, ECMWF and ICON model runs were initialized 16–19 hours before the cutoff. Exact first-publication times could not be verified. No private bias adjustments or NWS feeds are included. Sixteen events lacked complete archived runs. See scripts/sample/weather-selection.json.

**Bitcoin.** Thirty-six consecutive hourly closes ending Dec 17, 2026 at 00:00 UTC. Use the latest completed Coinbase five-minute candle at five minutes to close. Of the five nearest listed strike ranges, select the highest qualifying edge under the existing BTC scanner or the nearest quoted range if none qualifies. Use the scanner's contract count. This is a defined subset of the live scan. A close-of-candle quote does not establish fillable depth.

**Scoring.** For each settled YES/NO result, score the current probabilities, midpoint and a fixed equal blend. Classification uses YES at 50% and above. Log loss clips the probability of the observed outcome at 1e-12. The experimental comparison sends public evidence, quote, domain and baseline only. Generated inputs omit settlement, ticker, date, result, trade side and quantity. Use only trusted public snapshots. The runner does not detect outcome leakage in arbitrary free text.

For the offline Astra experiment, a gap or conflict moves the forecast halfway to the midpoint. Clear reviews keep the baseline. Compare this rule against the fixed blend to isolate the benefit of flagging. A separate paper strategy skips flagged trades, keeping all other sizes and prices unchanged. The fee model uses the app's quadratic taker fee rounded up per order. YES buys use YES ask and NO buys use one minus YES bid. Historical fills, schedule changes, API costs and trading latency are unverified. Nothing in this experiment updates live odds, recommendations or orders. A future prospective test with frozen forecasts is needed before changing the live model.

## Rebuild the sample from public APIs

Each row includes its source URLs. Kalshi and Coinbase provide markets and candles. [Open-Meteo](https://open-meteo.com/) supplies archived numerical forecasts using GFS, ECMWF IFS and DWD ICON. Providers may rotate or revise records. Keep the raw cache for subsequent offline runs.

```sh
node scripts/weather-history.mjs 2026-12-07 2026-12-16 data/weather
node scripts/btc-history.mjs 2026-12-17T00:00:00Z 36 data/btc
npm run backtest -- data/weather/rows.json data/btc/rows.json
```
