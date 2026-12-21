# Astra review of Betting · December 20, 2026 Central

**Decision — pass.** The available evidence supports watching 15-minute contracts first. No tested rule met the criteria for a live recommendation. All dollar figures below are simulations. No owner fills are included.

## How priority works

The four quick cards show Bitcoin, Ether, Solana and XRP. A cyan star identifies the tightest qualifying spread, breaking ties by displayed size. It indicates book quality. Green is reserved for a validated model with matching evidence, verified settlement terms, a fresh price, adequate size, positive conservative value after costs and a complete risk check. The approved model registry remains empty. The public research feed does not supply an independently validated 15-minute forecast.

For each remaining set of qualified model picks, the board starts with the highest conservative gap. It gives a true 900-second contract priority within 1¢ of that leader only if its own conservative gap is at least 3¢. The gap is the lower probability estimate minus the selected side's ask, fee and slippage, in dollars per one-dollar contract. Prices, probabilities and risk limits never receive a time bonus. This is a display preference, not an optimized trading threshold. A 6¢ quick pick can lead a 7¢ longer pick. A 5.9¢ quick pick cannot.

The ranking uses the same checked order books as the quick cards. It excludes a spread above 3¢, the last 30 seconds, a quote at least five seconds old and mismatched sides or closes. Account and trading permissions are unchanged. Astra reviews public evidence on request. It has no authority to change a quote, approve a forecast or submit an order.

## 15-minute results

Public Kalshi markets with opening dates November 23 through December 20 UTC. The catalog scan identified 53 possible short series. At the scan time 22 returned a unique active window that passed the time and identity checks. The deep replay covers **only the four featured crypto series**. It recovered 10,624 distinct finalized contracts out of 10,752 calendar slots. The 128 gaps received no fills or imputed outcomes.

One contract per event at the selected side's ask, only if its bid exceeded 50¢ and the spread was at most 3¢. Use the one-minute candle ending at the indicated time, reject missing or duplicate quotes, and verify the binary payout against the threshold and expiry value. Use the exchange result as the label. A midpoint is a reference price. It cannot establish a tradable advantage.

| Minutes left | Two-sided quotes | Wins / paper trades | Win rate | Mean break-even | Cost | Net | Return on cost |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10 | 10,624 | 7,330 / 10,331 | 70.95% | 73.62% | $7,605.547 | −$275.547 | −3.62% |
| 5 | 10,624 | 8,578 / 10,492 | 81.76% | 84.40% | $8,855.453 | −$277.453 | −3.13% |
| 2 | 9,421 | 8,372 / 9,325 | 89.78% | 91.78% | $8,558.471 | −$186.471 | −2.18% |

| Paper net | BTC | ETH | SOL | XRP |
| --- | ---: | ---: | ---: | ---: |
| 10 minutes | −$54.962 | −$52.949 | −$65.517 | −$102.119 |
| 5 minutes | −$74.351 | −$49.825 | −$64.749 | −$88.528 |
| 2 minutes | −$47.125 | −$29.582 | −$73.225 | −$36.539 |

The same contracts recur across rows. **Do not sum the rows.** The five-minute strategy lost $74.333 before costs. Subtracting $150.66 in assumed fees and $52.46 in slippage gives −$277.453. Holding the side fixed and delaying entry a minute produced −$244.314 over 10,484 available quotes. The replay assumes a single-contract fee of `ceil(7 × price × (1 − price))` cents with price in dollars, plus 0.5¢ slippage. Actual fees, price movement, size, latency and fills can differ. Candle quotes lack historical depth and cannot reproduce the star selection.

### Did apparent gaps hold up?

An exploratory split uses only outcomes available before December 14 UTC to fit each estimate. For each series, favorite side, minute and ten-percentage-point midpoint band, estimate the average difference between the YES outcome and the earlier YES midpoint. Require 30 observations across ten days. Add that residual to each later midpoint, clamp to [0,1] and compare both sides against their own all-in price. Keep the last seven days out of fitting. These dates had already been inspected in aggregate, so an independent future test is still needed.

| Minutes left | Priced and matched | Apparent gaps ≥3¢ | YES / NO | Wins | Outlay | Paper net | Still ≥3¢ after uncertainty buffer |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10 | 2,602 | 80 | 0 / 80 | 20 | $22.58 | −$2.58 | 0 |
| 5 | 2,633 | 222 | 89 / 133 | 71 | $81.59 | −$10.59 | 0 |
| 2 | 2,296 | 172 | 47 / 125 | 67 | $73.47 | −$6.47 | 0 |

The sensitivity check subtracts two standard errors clustered by UTC day from the estimated edge. This is a heuristic. Multiple comparisons, correlated markets, changing conditions and a short history all limit inference. The card's historical win rate describes the pooled 28-day bucket. It is neither the split-test estimate nor an approved probability. A positive past difference can disappear at a new price. The 28-day comparison is a dated snapshot.

## Hourly Bitcoin and daily weather

The public journal at `23ba09694a82cd3e04b2e7d5f7d423135ea48e9c` ended December 20 at 7:55 p.m. Central. Its 156 records contained 75 locked forecasts, 70 results and 11 missed windows. Five outcomes remained pending. Two settled forecasts predated Winner + Value, leaving 60 Bitcoin and 8 weather results for a matched forward comparison across three decision dates.

| Matched set | Settled | Midpoint Brier | Current | Revised | Winner + Value | Winner paper wins / trades | Winner net |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| BTC replay | 305 | 0.1897 | 0.2049 | 0.1994 | 0.2049 | 25 / 48 | +$3.370 |
| Weather replay | 156 | 0.2400 | 0.3497 | 0.3375 | 0.3041 | 34 / 63 | +$2.095 |
| BTC forward | 60 | 0.1217 | 0.1455 | 0.1316 | 0.1455 | 4 / 9 | −$0.305 |
| Weather forward | 8 | 0.2019 | 0.3773 | 0.4604 | 0.2896 | 1 / 5 | −$1.355 |

Lower Brier is better. The model fit used a separate 232 weather city-days. The 461 replay cases include data used in rule selection. Four BTC inputs were excluded. The historical +$5.465 on 111 simulated entries has a three-day block bootstrap interval for net per event of −1.16¢ to +3.42¢ over 4,000 draws. It includes zero.

Winner + Value classified the direction correctly on 73.5% of matched forecasts. Its selected trades won 5 of 14 and returned **−$1.66 on $6.66**. Only 11 had subsequent displayed size at the requested price. Even that subset returned −$1.215. The forward Current and Revised simulations returned −$1.705 and −$1.61 respectively. Their forecasts and trades differ. A short forward period does not establish a durable ranking.

The separate public weather pilot at `88058b5` had two pending observations, 16 capture gaps, two liquidity gaps and no scored events. It cannot rank MinuteTemp versus the public model. Daily reports and receipts were treated as derivatives of the journal and counted once. No paired live Astra review dataset or verified personal trade history is included.

## Repository scope and verification

The 337 tracked paths at `cf90205` span the Vercel UI and API, Python services, research worker, Supabase migrations, tests, workflows, scripts, data and documentation. The review followed discovery, quotes, forecast selection, ranking, paper reporting and account boundaries. The hosted UI uses the public research paths. The separate Python service changes address fictitious depth, stale listings, capped polling, interval timing, contract direction, delayed settlement and fee-inclusive sizing. Deploying the UI does not start that service.

Reproduce from a clone with the research branch available and Node 24. The first quarter replay requests public data. Use the same cache with `--offline` for exact replay. Provider history may roll off or change. Compare aggregate files and fingerprints before replacing a snapshot.

```sh
git fetch origin research-results
git show 23ba09694a82cd3e04b2e7d5f7d423135ea48e9c:forward/records.jsonl > /tmp/betting-records.jsonl
cd frontend
npm ci
node scripts/forward-audit.mjs /tmp/betting-records.jsonl > /tmp/forward-check.json
cmp /tmp/forward-check.json src/forwardAudit.json
node scripts/quarter-history.mjs 2026-12-20 data/quarters > /tmp/quarter-check.json
cmp /tmp/quarter-check.json src/quarterHistory.json
npm run typecheck && npm run test:research && npm run build && npm run test:mobile
```

Public inputs include [Kalshi historical bid and ask candles](https://docs.kalshi.com/api-reference/market/batch-get-market-candlesticks), [fees](https://kalshi.com/fee-schedule) and the [frozen forward journal](https://github.com/nedpearson/Betting/tree/23ba09694a82cd3e04b2e7d5f7d423135ea48e9c/forward). See [quarter aggregates](../frontend/src/quarterHistory.json) and [matched model aggregates](../frontend/src/forwardAudit.json). Release rollback is the preceding application build at `cf90205`. No data migration, order, auto-trading configuration or recurring job is required.
