# Astra forecast board

## Finding weather picks

**Find bets → Weather** lists verified picks separately from research comparisons. **Weather research → View weather picks and forecasts** opens the same list. The owner can still open the four-city scan after filtering by Weather. Opening the list never starts a paid review.

**Top 5 MinuteTemp gaps** refreshes while the owner’s Find bets view is visible. Each of the four supported stations has its own 15-second check, even when the general market list omits it. A station needs a fresh, matching MinuteTemp high and all six same-day Kalshi daily-high contracts with recognized settlement terms. A conflicting quote on the general market list still blocks the affected contract. **Other forecasts** keeps the public and day-ahead comparisons separate.

Each research lean compares both sides at their respective asks. NO uses one minus the bracket probability. Subtract the ask, the existing one-contract fee allowance and 0.5¢ for slippage from the side’s modeled payout. Lean the side the model favors. Require at least 3¢ left after costs, a spread at most 3¢ and no position against a 90% market favorite. A cheaper side with a larger gap stays a pass when the model does not favor it. Rank by the model’s probability for the chosen side, then by net gap, and break remaining ties by ticker. Rows sharing a city and day depend on the same high. The board shows fewer than five if fewer qualify. A high so far can still change. When available, the public comparison shows how the estimate changes with MinuteTemp, including eligible error corrections. Review opens the exact contract without selecting a side.

The live weather model is still under evaluation. No approved weather strategy was added. A sharp disagreement in a complete distribution or conflicting high readings can withhold a whole day. Missing, stale or one-sided quotes cannot enter the watchlist. The estimated high range includes uncertainty in measurement and sampling.

## Daily highs

In **Find bets → Daily high forecasts · Four cities**, the owner can run **Scan four cities with Astra**. One manual scan can make up to four billable reviews. Opening the page makes none. Canceling stops the remaining work. It cannot reverse a request already sent. Export the snapshots before rescanning.

**Start auto-review** runs one scan now and two more with 90 seconds between the end of one and the next start. Each activation allows up to 12 paid requests with two cities in progress at a time. Stop, close the panel, leave the view or hide the tab to end the session. A failed request or provider error stops new reviews. Each round replaces the prior round. There is no background job or persisted activation.

**Top 5 Astra-reviewed gaps** uses the same costs and ranking on the private snapshots from that round. A clear public review and a corroborated, complete forecast are required. The displayed comparison shows the chance on the chosen side under the assumption that the measured high holds. The ranked estimate also includes the remaining forecast. Neutral review links on the live board keep the latest prices separate from these fixed snapshots.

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
