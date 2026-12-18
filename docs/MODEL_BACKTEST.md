# Bitcoin volatility and weather calibration

**Keep live picks unchanged.** The revised models reduced the loss on the original sample, but the result did not hold on the additional contracts. Across all three samples, using the market midpoint alone gave a lower Brier score than the revised model or its price blend. The midpoint is a forecast benchmark. It cannot be assumed to be a fill price.

Open **More → Model accuracy** to switch samples, markets, position sizing and slippage. All amounts below are simulated US dollars after taker fees. No orders or model-provider requests are made.

## Matched results

Each sample uses one contract ticker per event. Accuracy is the percentage of correct YES or NO forecasts on all matched tickers, with YES at 50% or above. Brier score is the average squared error of the probability, so lower is better. Wins and trades count only simulated positions. The two blends each use one-third model probability and two-thirds midpoint. Entry rules and sizing are shared across variants.

| Sample | Forecast | Accuracy | Brier | Wins / trades | Net | With 0.5¢ slippage | One contract per trade |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Original 94 | Previous | 47.9% | 0.3060 | 4 / 21 | −$39.48 | −$44.22 | −$2.30 |
| | Revised | 53.2% | 0.2911 | 4 / 17 | −$13.19 | −$13.77 | −$2.88 |
| | Revised + market | 58.5% | 0.2241 | 15 / 33 | +$0.11 | −$0.06 | +$0.11 |
| | Previous + market | 55.3% | 0.2284 | 15 / 44 | −$4.37 | −$4.59 | −$4.37 |
| | Midpoint | 66.0% | 0.2142 | — | — | — | — |
| Additional 204 | Previous | 59.8% | 0.2463 | 23 / 94 | +$276.63 | +$239.64 | −$2.09 |
| | Revised | 58.8% | 0.2428 | 21 / 60 | −$76.40 | −$83.91 | −$2.95 |
| | Revised + market | 60.8% | 0.2011 | 38 / 82 | −$0.03 | −$0.44 | −$0.03 |
| | Previous + market | 65.7% | 0.1997 | 46 / 103 | −$1.23 | −$1.75 | −$1.23 |
| | Midpoint | 64.2% | 0.1976 | — | — | — | — |
| Earlier Bitcoin week 163 | Previous | 62.0% | 0.2333 | 6 / 32 | −$38.08 | −$43.54 | −$0.19 |
| | Revised | 63.2% | 0.2243 | 0 / 2 | −$10.38 | −$10.81 | −$0.32 |
| | Revised + market | 62.0% | 0.2160 | 0 / 0 | $0 | $0 | $0 |
| | Previous + market | 63.2% | 0.2168 | 0 / 0 | $0 | $0 | $0 |
| | Midpoint | 61.3% | 0.2139 | — | — | — | — |

The two largest wins on the 204 additional contracts each assume buying 250 contracts at 2¢. Together they contributed $489.30. Without those two entries, the previous model would have lost $212.67. One winning cutoff candle recorded just one contract of trading volume. Volume cannot establish available depth. The full-size profit is particularly sensitive to the fill assumption. One-contract results include recalculated fees. Half-cent slippage is an extra cost on every filled contract and is shown separately.

## Bitcoin

The original scanner assumes 3.5% daily volatility. The revision averages three **variances** with equal weights. It uses the original variance, realized variance from the 60 completed Coinbase BTC-USD one-minute candles, and exponentially weighted variance over those candles with a 15-minute half-life. Missing minutes invalidate the calculation. The lognormal approximation uses 4⅓ effective minutes at the five-minute cutoff to account for the last minute of averaging. Probabilities are limited to 1% through 99%. Coinbase is a proxy for the CF Benchmarks BRTI settlement index.

The main comparison fixes the selected ticker for all models. It replays the five nearest listed ranges, taking the highest rounded legacy edge that clears the original filters or the nearest quoted range if none qualifies. Require a positive bid below the ask and an ask below $1 for a paired comparison. Quotes come from the candle ending five minutes before close. There is no filter on later volume or outcomes.

- Original sample, December 15–17, 2026 UTC. All 50 original hours reproduce exactly. Four unlisted hourly slots on December 17 were already absent from the prior study.
- Additional sample, December 11–15. Four of 96 selected tickers had no YES bid, leaving 92. Previous and revised model net results were +$279.03 and −$74.40. Repeating the full selection independently for each model across all 96 hours with two-sided quotes gave +$263.22 and −$77.30. On the nearest two-sided range regardless of edge, accuracy changed from 47.9% to 61.5%. That sensitivity to ticker selection limits the interpretation of the primary accuracy result.
- Earlier week, December 4–11. This separate check was added after seeing the two outsized wins. Of 168 slots, four had no listings and one had no two-sided quote among the five ranges. The same formulas were used without retuning.

Across the three matched samples the revised Bitcoin model lost all 18 of its simulated entries. Both price blends made zero Bitcoin trades. Avoiding trades cannot establish profitability.

## Weather

The historical baseline uses only the archived public forecast component of the app. All comparisons use GFS Global, ECMWF IFS 0.25° and ICON Global, with 24 complete hourly values per model. The selected contract has the highest two-sided YES midpoint one hour before the local standard-time climate day. Private station readings and NWS inputs are absent. The archived runs were initialized 16–19 hours before the decision for the previous formula and 10–13 hours before it for the revised formula. Exact first-publication times are unavailable.

The fit uses 232 September 1–October 29, 2026 city-days. All four October 22 cases were excluded due to missing model data or an inexact settlement. The last training settlement was October 30, before the November 1 freeze. Each city contributes 58 observations. The target is the exchange's actual whole-degree high from The Weather Company. Residuals already include station and peak differences, so no additional settlement shift is applied.

The robust mean error and variance for each city are pulled toward the pooled estimates with a weight of 14 prior days. Uncertainty also reflects disagreement between the models. Fitted corrections to the unadjusted three-model average were −1.11°F in New York, +0.64°F in Chicago, +1.28°F in Miami and −1.40°F in Los Angeles.

| Formula | Original 44 accuracy | Brier | Net | Additional 112 accuracy | Brier | Net |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Previous, 12 UTC | 34.1% | 0.4104 | −$2.07 | 46.4% | 0.3259 | −$2.40 |
| Previous, 18 UTC | 34.1% | 0.3941 | −$1.99 | 47.3% | 0.3199 | −$1.23 |
| Revised, 18 UTC | 43.2% | 0.3863 | −$2.66 | 46.4% | 0.3183 | −$2.00 |
| Rolling adjustment, exploratory | 40.9% | 0.3292 | −$0.11 | 49.1% | 0.2943 | +$1.52 |
| Midpoint | 61.4% | 0.2380 | — | 57.1% | 0.2408 | — |

The additional 112 events cover November. November 24 and 30 lacked complete baseline GFS runs for all four cities. The original 44 events cover December 2–16. There are no duplicate events across samples.

**Exploratory follow-up.** Large winter misses motivated a separate rolling adjustment after the main analysis. Each city starts with the frozen correction, then uses up to its last 21 eligible daily errors, with seven days of weight retained on the frozen correction. A high enters history only after every bracket has settled and strictly before the new decision. No later labels enter earlier forecasts. November results can inform later December decisions. This variant is shown in the weather view only and excluded from the main comparison. It won 29 of 56 November trades and earned $1.24 after extra slippage. December earned −$0.20 after slippage. This technique needs a new test period.

## Reproduce the comparison

From `frontend` with Node 24, run the following offline commands. The report includes log loss, trades, fees, the separate Bitcoin selection checks and individual predictions. The tests compare the generated summary with the one shipped in the app.

```sh
node scripts/weather-model-rows.mjs fit
npm run backtest:models
npm run test:research
```

The input files are [historical quotes and model features](../frontend/scripts/sample/model-inputs.json) and [weather training observations](../frontend/scripts/weather-training.json). The original 60 and 34 cases are checked against [the prior replay](ASTRA.md). The local report is written to `data/model-replay.json`. To refresh the bundled summary after a deliberate model change, use `npm run backtest:models -- --write`.

For a fresh archive capture, the following commands contact public services and write local caches. Kalshi rotates historical endpoints and forecast availability can change. Preserve caches for exact source reconstruction. Repacking replaces the study inputs and the UI summary.

```sh
node scripts/btc-model-rows.mjs data/study
node scripts/btc-model-rows.mjs data/study --week
node scripts/weather-history.mjs 2026-11-01 2026-11-30 data/study/nov
node scripts/weather-history.mjs 2026-12-01 2026-12-06 data/study/dec-early --enrich
node scripts/weather-history.mjs 2026-12-07 2026-12-16 data/study/dec-late --enrich
node scripts/weather-model-rows.mjs capture data/study
node scripts/weather-model-rows.mjs build data/study data/study/dec-early data/study/dec-late
npm run backtest:models -- --pack data/study
```

Data sources include [Kalshi market history](https://docs.kalshi.com/), [Coinbase Exchange candles](https://docs.cdp.coinbase.com/exchange/reference/exchangerestapi_getproductcandles) and [Open-Meteo Single Runs](https://open-meteo.com/en/docs/single-runs-api) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Forecasts are reduced to hourly maxima and derived statistics. The simulation uses quoted asks for YES and one minus the YES bid for NO, then rounds each 7% quadratic taker fee up to the next cent. Actual fill sizes, latency, queue position, fee differences, liquidity and capital constraints remain unverified. These are short, correlated historical samples. No forward profitability has been established.
