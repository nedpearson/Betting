# Astra forecast board

## Weather comparisons and results

**Find bets → Weather** groups comparisons by station and date. **Weather research → View weather comparisons and forecasts** opens the same list. The cards show PASS and keep the exchange side unselected. The live approval list is empty. A model declaring itself validated cannot enable recommendations. Neither a large pricing gap nor a second check of the arithmetic proves forecast accuracy.

**MinuteTemp today** refreshes every 15 seconds while visible. Each of the four stations has an independent check even if the general market list omits it. Comparisons require a current station high and six matching contracts for the same climate day. A conflicting observation can stop the comparison even when public observation history is incomplete. Day-ahead forecasts exclude the current high. Any historical adjustment is labeled separately.

The research filter compares both asks with estimated payouts. It includes a whole-cent fee allowance and 0.5¢ of slippage for one contract. It screens for gaps of at least 3¢, spreads of at most 3¢ and no disagreement with a 90% favorite on the proposed side. The display groups related brackets in contract order. All share one high. Bet details compare both sides with the cost to break even.

**Check paper results** reads the public forward journal on demand. It compares Brier scores with the concurrent market midpoint and reports simulated results after costs. **My bets → Check my results** separately reads the owner’s unarchived settled daily-high positions, including fully exited contracts. It reconciles event and bracket totals, subtracts fees once and returns aggregates only. It cannot tell which trades followed a suggestion.

Run `node scripts/weather-loss-audit.mjs` from `frontend` to replay a single archived public bracket per station-day. The favorite-only comparison tests the side above 50% with the same cost and quote checks. It cannot reproduce a full board ranking, private intraday observations or real fills. The isolated [weather review team](../weather-review/START.md) can examine redacted evidence on request.

## Daily highs

In **Find bets → Daily high forecasts · Four cities**, the owner can run **Scan four cities with Astra**. One manual scan can make up to four billable reviews. Opening the page makes none. Canceling stops the remaining work. It cannot reverse a request already sent. Export the snapshots before rescanning.

**Start auto-review** runs one scan now and two more with 90 seconds between the end of one and the next start. Each activation allows up to 12 paid requests with two cities in progress at a time. Stop, close the panel, leave the view or hide the tab to end the session. A failed request or provider error stops new reviews. Each round replaces the prior round. There is no background job or persisted activation.

**Astra-reviewed comparisons** show both model probabilities from the scan. The conditional estimate assumes the observed high holds. The forecast allows for later warming. A comparison from the scan remains separate from live prices. Paid exit reviews are blocked for research signals.

The scan checks the six high-temperature brackets in each of New York, Chicago, Miami and Los Angeles. It validates the climate day, terms and active contracts, then retrieves the books again after review. Each city gets its own timestamp. A headline expires after 90 seconds or sooner if its observation expires or the contract closes.

- Astra reviews **public evidence only**. It checks horizon, units, coverage and disagreements. The server computes probabilities. It applies private MinuteTemp observations and eligible error scores after review.
- The model uses complete remaining-day hourly series from [Open-Meteo](https://open-meteo.com/en/docs). It groups up to 11 models by seven producers and requires at least three groups. The feed does not establish each model's issue time. Grouping reduces duplication, although forecasts still share inputs.
- The observed high must agree with available station evidence. [Aviation Weather](https://aviationweather.gov/data/api/) reports can corroborate a high when complete NWS observations are unavailable. Hourly reports can miss peaks. They cannot establish the final high. When guidance is missing, the separately reviewed NWS hybrid can still appear if the checks pass.
- A bracket's probability measures how likely it is to win. A price gap measures the difference from the market. Neither qualifies a trade on its own.

**Export all stations** saves versioned private records. Keep them outside Git. Use separate folders for this scan and the [single-city comparison](ASTRA_SIGNAL_STUDY.md). Import one snapshot per event. Use a new output filename at every step. After settlements publish, compare the forecasts on matched rows and report coverage alongside error. Choose the evaluation date before examining the outcomes.

```sh
cd frontend
node scripts/matched-results.mjs import "$DOWNLOAD_DIR" "$PRIVATE_DIR/captured.jsonl"
node scripts/matched-results.mjs settle "$PRIVATE_DIR/captured.jsonl" "$PRIVATE_DIR/resolved.jsonl"
node scripts/matched-study.mjs "$PRIVATE_DIR/resolved.jsonl" "$CUTOFF_DATE"
```

## Fifteen-minute contracts

Open **Review** on a 15-minute highlight or select a recurring series in the live view. For BTC, ETH, SOL and XRP, compare the YES and NO midpoint with a research estimate. The adjustment uses the average prior pricing error for the same asset, minute remaining, favored side and ten-point price band. It shrinks the correction toward zero using 200 additional observations with zero average error. Each group needs 30 contracts and ten days. The range reflects sensitivity to sampling error.

The research estimate requires an active checked book, a spread of at most 3¢, a clear favorite, and more than 30 seconds but at most 14 minutes remaining. It applies only after the historical data cutoff. A missing estimate means the evidence is insufficient. The study does not change order routing, model approvals or automatic trading.

The 56-day archive covers 21,248 settled contracts from October 26 through December 20, 2026 UTC. After 21 days of initial history, five weekly tests used only outcomes published before each test began. The tests covered 173,212 observations across 13,280 distinct contracts. Repeated observations within a contract share the same outcome. These dates have been studied previously. Results are exploratory.

| Score, lower is better | Market midpoint | Adjusted forecast |
| --- | ---: | ---: |
| Brier | 0.15551 | 0.15564 |
| Log loss | 0.46380 | 0.46439 |

The market scored slightly better on both measures. The adjustment has no demonstrated advantage. The archived minute bars cannot establish fill prices or profit after costs.

## Verification

Run from the frontend directory. The last command requires the two cached public replay windows documented in [the price study](ASTRA_SIGNAL_STUDY.md).

```sh
npm run typecheck && npm run test:research && npm run build
npx playwright test tests/weather-sweep.spec.ts tests/quarter-forecast.spec.ts
node scripts/quarter-forecast.mjs data/quarters | cmp - src/quarterForecast.json
```

To roll back the weather picks display, restore the deployment at commit `10c6db2` for the previous three-city watchlist, or `fc52caa` to remove the watchlist. To remove the earlier four-city scan too, use `90e3f60`. No database migration is required. Keep existing private exports for replay with the corresponding version of the scoring scripts.
