# Data integrity audit

Audit date: December 19, 2026 (UTC−06:00). Baseline: `73baf290a5db6a17b8d66ef0d427affa9df26241`.

## Release decision

Live weather probabilities remain **`research_only`**. The API returns no weather picks, and recommendation consumers reject missing or unvalidated metadata. Current local Bitcoin estimates are also explicitly research-only. The best-trade endpoint returns `available: false` for unvalidated candidates, while preserving their numerical estimates under `research_opportunity`; only explicitly validated nonweather backend candidates can be available. Usable research estimates can still be inspected, but a model-minus-quote difference is not a validated trading edge. Neither this audit nor an LLM explanation can guarantee a winning bet or a profitable gap.

The shared opportunity UI also requires explicit validated metadata for nonweather recommendation cues, including Bitcoin. Missing metadata cannot qualify a highlight or ranking. These display gates do not rewrite the locked historical studies or establish that their underlying formulas are accurate.

This document covers reproducible software defects, input checks, and public research evidence. It contains no private account reconciliation. A particular trade's forecast error cannot be reconstructed without the forecast and source data that were actually available when that decision was made.

## Verified defects and patch behavior

| Defect class | Patched behavior |
| --- | --- |
| A fill's deprecated action/side fields can contradict its canonical exposure and original order, selecting the wrong leg price. | Standalone contradictory fills expose no transaction amount. Portfolio mapping reconciles only an exact original order ID, ticker, canonical direction, and internally consistent action/side. It uses the executed fill's leg price and reported fee. Missing, conflicting, or duplicate orders cannot repair an ambiguous fill. Mapping version is 3. |
| Closed or empty books could produce a 50% midpoint, zero liquidation value, and misleading live profit estimates. | Closed/finalized contracts, elapsed close times, ended weather days, stale snapshots, refresh failures, and unusable books withhold live values. Missing bids are unavailable, not proof of a total loss. Static quantity, cost, and conditional payout remain separate from settlement status. |
| Incomplete or malformed hourly forecasts could contribute an understated or contaminated daily maximum. | Each included model needs complete upcoming hourly coverage. Missing hours, conflicting duplicates, off-hour samples, nonfinite temperatures, wrong units, and wrong UTC offsets are excluded. A day-ahead input needs all 24 hours; an intraday forecast need not contain already elapsed hours. |
| Future, misdated, or stale observations could contaminate a current maximum. | Observations and reports are checked against source timestamps and the target climate day. A stalled private observation cannot override fresher eligible NWS evidence. The private bridge must return the requested station. |
| Model corrections were described as measured even when defaults were used. | Explanations distinguish measured station corrections, defaults, mixed coverage, and missing correction metadata. Default uncertainty and settlement-shift assumptions are research inputs, not demonstrated calibration. |
| Pick thresholds and displayed cost assumptions could disagree. | The weather hurdle uses the same conservative fee and slippage allowances as the displayed value. A credible model/market conflict holds all picks in a verified complete event partition. Production weather picks remain disabled regardless. |

Canonical exposure describes direction, not whether cash was debited or credited. See [Kalshi order direction](https://docs.kalshi.com/getting_started/order_direction), [fills](https://docs.kalshi.com/api-reference/portfolio/get-fills), and [settlements](https://docs.kalshi.com/api-reference/portfolio/get-settlements).

## Identity and clocks

Verify the full contract ticker, event date, strike bounds, selected YES/NO side, location, and official settlement rules. A site's relative label such as “today” is insufficient. Observation stations and forecast grid points are supporting inputs; the contract's specified source determines settlement.

- `climate_day.date/start/end` comes from the ticker and configured local **standard-time** offset. Preserve it separately from exchange close time, settlement time, and the viewer's time zone.
- Configured observation stations are New York `KNYC`, Chicago `KMDW`, Miami `KMIA`, Los Angeles `KLAX`, Denver `KDEN`, and Austin `KAUS`. Verify these mappings against each supported series' current terms rather than substituting a nearby airport or city forecast.
- `quotes_fetched_at` is quote retrieval time; `retrieved` is response/model recomputation time. Display gates require snapshots younger than 90 seconds, permit at most five seconds of client clock skew, and require an open contract and consistent two-sided prices. A cache hit does not reset source retrieval time.
- Observation time is distinct from retrieval time. Current station readings must not be future-dated; the configured current-reading allowance is 90 minutes for New York and 20 minutes elsewhere. Earlier eligible observations can still establish a day's running high. A report needs a matching day and an issue timestamp no later than the calculation.
- NWS forecast issue time and coverage are reported separately. Explicit future issues or issues older than 24 hours are excluded; an unknown issue time remains an explicit limitation. The live Open-Meteo response does not establish each contributing model's initialization/release time, so its vintage is marked **unverified**.

[NWS API documentation](https://www.weather.gov/documentation/services-web-API) describes station observations and forecast endpoints. [Open-Meteo Single Runs](https://open-meteo.com/en/docs/single-runs-api) distinguishes initialization time from the later time a forecast becomes available. Freshly downloaded data alone does not establish that it was available before a historical decision.

## Public archive evidence and its limits

The archive study in [MODEL_BACKTEST.md](MODEL_BACKTEST.md) uses **three public models only**: GFS Global, ECMWF IFS 0.25°, and ICON Global. It requires complete daily forecasts and selects one quoted contract per event at a fixed day-ahead cutoff. Private station readings and NWS inputs are absent. It does not replay the complete live multi-model pipeline or validate every live weather percentage.

The frozen fit uses 232 September–October city-days. Separate evaluation cohorts contain 44 December events and 112 November events. The revised weather formula's simulated net results were **−$2.66** and **−$2.00**, respectively, after the study's assumed fees and before additional slippage. Its Brier scores, **0.3863** and **0.3183**, were worse than the corresponding market-midpoint benchmarks, **0.2380** and **0.2408**; lower is better. These are public paper-study results, never a customer's profit or loss.

The later rolling adjustment was investigated after observing winter misses. Its mixed results require a new untouched period. Initialization timestamps are known, but exact historical publication timestamps and executable depth are not. Quote midpoint is a forecast benchmark, not an assumed execution price. Forecast classification accuracy, simulated trade win rate, and realized account return are different measurements.

## Costs and realized accounting

For one hypothetical contract at ask `p`, the display allowance is:

```text
estimated cost = p + ceil(7 × p × (1 − p)) / 100 + 0.005
estimated net = model probability − estimated cost
```

The whole-cent fee allowance and half-cent slippage buffer are conservative research assumptions. They are not an exact exchange fee quote. [Kalshi fee rounding](https://docs.kalshi.com/getting_started/fee_rounding) documents finer precision and per-order rounding accumulation for actual fills.

Actual reconciliation uses executed prices, quantities, exchange-reported fees, and complete paginated histories. Fees are applied once. Fully exited/netted positions can have zero settlement revenue despite earlier cash proceeds; subtracting all cumulative YES and NO settlement costs from that zero is not a valid profit calculation. Open positions, settled positions, deposits, withdrawals, and account-wide returns must remain distinct.

## Requirements before promoting weather probabilities

1. Persist forecasts before outcomes: code/model version, exact contract identity, station/day, source issue/observation/retrieval times, forecast coverage, model probability, quote/depth snapshot, chosen side, and cost assumptions.
2. Freeze selection and promotion criteria before evaluating an untouched chronological period. Record all candidates, exclusions, missed captures, and source failures; do not replace failed predictions with later forecasts.
3. Evaluate calibration, Brier/log loss, uncertainty intervals, and price benchmarks by station and lead time. Account for dependence between brackets and repeated observations from the same event; four settled events or a favorable win streak cannot establish calibration.
4. Test executable net results after appropriate fees, depth, latency, and slippage. Keep paper assumptions and actual fills separate, and validate any new correction on a later independent period.
5. Review that evidence before changing `research_only`. Setting a metadata flag or generating an Astra explanation does not itself validate a model. Until promotion is supported, do not rank research differences as the “best gaps.”

## Reproduce

From a full checkout with Node 24 and frontend dependencies installed:

```sh
cd frontend
npm run test:research
npm run typecheck
npm run build
```

Focused regressions include `test-gap-audit.mjs`, `test-holding-audit.mjs`, `test-weather-input-audit.mjs`, and `test-portfolio-mapping.mjs`. They cover validation gates, ended/stale/empty books, forecast coverage and clocks, and ambiguous versus order-reconciled fill accounting. Fixtures use synthetic account amounts.

Public historical replay is offline and sends no orders:

```sh
node scripts/weather-model-rows.mjs fit
npm run backtest:models
```

The first command regenerates calibration constants from the bundled training inputs; the second writes the local comparison report. Review generated changes. Source inputs and detailed study limitations are linked in [MODEL_BACKTEST.md](MODEL_BACKTEST.md). Unit tests verify program behavior, not future forecast accuracy or profitability.
