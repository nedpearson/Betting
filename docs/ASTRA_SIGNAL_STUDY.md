# MinuteTemp and 15-minute price tests · December 20, 2026 Central

**Keep the model approval list unchanged.** A one-degree discrepancy can switch a weather bracket. A high win rate on a short contract can still lose money. Both checks belong before a recommendation. This study uses public market records and station reports. Private subscription results remain in the owner view. It does not measure personal account performance.

## Comparing the weather feeds

Open **More → Weather research**, choose a station, then open **Compare weather forecasts**. One request compares the six daily-high brackets at a fixed time. It uses public weather inputs for the Astra review. The owner can export the private records before changing cities.

| Column | What it estimates | Why it can be blank |
| --- | --- | --- |
| MinuteTemp | Probability if the observed high holds, allowing for measurement and settlement uncertainty | Missing, stale or inconsistent high |
| NWS with Astra review | Running high combined with the public forecast for the rest of the day | Missing coverage, failed or inconclusive review |
| Hybrid | MinuteTemp high combined with the reviewed forecast | Missing inputs, disagreeing reports or disjoint observed ranges |
| Kalshi | Midpoint of the paired bids and asks | Incomplete, old or mismatched book |

The MinuteTemp column is our persistence calculation. MinuteTemp does not issue that probability. The smaller numbers are percentage points relative to midpoint. An executable purchase must clear the ask and costs. In individual contract research, **MinuteTemp impact** repeats the same public model with and without the private observation, reports and error weights. Changes in that estimate measure sensitivity. Only settled comparisons can establish whether the error decreased.

The separate **30-day accuracy audit** matches provider model names and station identifiers to day-ahead daily-high errors checked against NOAA. It ranks the matched subset by mean absolute error in °F. Days with missing or conflicting evidence can change the order. Compare coverage and bias before choosing a forecast. Avoid treating the smallest error among many unequal samples as a winning model. [MinuteTemp scoring](https://minutetemp.com/docs/oracle-scores) describes the provider's calculation.

### What can change a bracket

A [METAR](https://www.weather.gov/lot/weather_observations_faq) can include whole-degree Celsius and tenths-degree Celsius representations of one reading. The December 20 KLAX 20:53 UTC report carried 22°C and 21.7°C. The corresponding 71.6°F and 71.06°F round into different whole-degree brackets. The six-hour maximum at 23:53 UTC was 21.7°C. Neither reading alone settles the day. The panel flags disagreement with the latest same-day CLI or DSM. It withholds the private comparison in that case. See the [Aviation Weather Center](https://aviationweather.gov/data/metar/?id=KLAX) and [MinuteTemp precision fields](https://minutetemp.com/docs/ws).

### Final-report audit

Across November 21 to December 19, 29 station-days each at KNYC, KMDW, KMIA and KLAX matched Kalshi's final high and winning bracket. That is 116 outcomes across 696 contracts. Series rules name [The Weather Company](https://news.kalshi.com/p/kalshi-weather-company-partnership). The [Iowa Environmental Mesonet archive](https://mesonet.agron.iastate.edu/json/cli.py?station=KNYC&year=2026) supplied full NWS reports. Each report arrived 22–347 minutes after its climate day ended. Treat those highs as retrospective labels only.

For the first 80 events, the exchange close timestamp was 01:00 local the following day while the written last trading time was 23:59. The remaining 36 had matching timestamps. The verifier uses the explicit date, station and contract rules, checks the six payouts and reports the metadata difference. It makes no assumption about trading past the written cutoff.

## Does a spot feed improve the 15-minute model?

Two separate 28-day windows cover October 26 to December 20 UTC. Each used a 21-day fit followed by seven test dates. BTC, ETH, SOL and XRP contributed 21,248 finalized contracts and 322,560 one-minute Coinbase bars. These retrospective tests include previously inspected dates. They are exploratory.

At five minutes to close, the spot model uses only bars ending at least a minute before the decision. It adds a volatility-scaled price move to a logistic calibration of Kalshi's midpoint. We require 61 positive-volume closes and exclude training outcomes still pending at the split. [Coinbase candles](https://docs.cdp.coinbase.com/api-reference/exchange-api/rest-api/products/get-product-candles) provide a proxy for price movement. [Kalshi crypto settlement](https://help.kalshi.com/en/articles/13823838-crypto-markets) uses the contract's CF Benchmarks index.

| Test dates UTC | Paired books | Market Brier | Price calibration | With Coinbase | Spread ≤3¢ | Net gaps ≥3¢ |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Nov 16–22 | 2,656 | 0.121789 | 0.121550 | 0.121551 | 2,654 | 0 |
| Dec 14–20 | 2,602 | 0.120788 | 0.120901 | 0.120785 | 2,601 | 0 |

Lower Brier is better. Fifty-four test books in the second window lacked usable spot features. Only one of the 5,255 spread-eligible quotes had a positive modeled margin and it was just 0.146¢ after costs. Omitting one test date could reverse the spot model's advantage over midpoint in both weeks. These sensitivity ranges do not provide confidence intervals. There is no basis here for replacing the midpoint or relaxing the 3¢ floor.

### Four favorites can lose together

From November 23 through December 20 UTC, all four favorites had bids above 50¢ and spreads at most 3¢ with five minutes left in 2,527 shared windows. All four lost together 60 times (2.37%). Multiplying their separate loss rates gives 0.10% under independence. This comparison describes only those historical windows.

| Simulated strategy | Contracts | Correct side | Cost | Net | Return on cost |
| --- | ---: | ---: | ---: | ---: | ---: |
| All four favorites | 10,108 | 82.09% | $8,560.534 | −$262.534 | −3.07% |
| Tightest spread only | 2,527 | 87.26% | $2,257.627 | −$52.627 | −2.33% |

One contract per selected side at the candle ask, plus an estimated taker fee rounded up to cents and 0.5¢ assumed slippage. All eight series returned quadratic fees with multiplier 1 in the series check. At price p dollars the single-contract assumption is ceil(7 × p × (1 − p)) cents. Review the [fee schedule](https://kalshi.com/fee-schedule) before extrapolating to other contracts or sizes. Historical depth and actual fills are unknown. Of 10,108 simulated positions, 1,346 picked the correct side and still made no money. The minimum win probability for 3¢ expected profit is (all-in cost + 3¢) divided by the $1 payout.

## Reproduce

From the repository root, use Python 3.11+ and Node 24. First collection needs public network access. Keep raw responses out of version control. The weather check runs offline when the download flag is omitted. Reuse the two local exchange caches with the offline flag on the history and candle commands. The remaining replay commands are offline.

```sh
python3 scripts/weather_settlement_audit.py frontend/data/cli --download
cd frontend
node scripts/quarter-history.mjs 2026-11-22 data/quarters > data/early-history.json
node scripts/quarter-history.mjs 2026-12-20 data/quarters > data/late-history.json
node scripts/coinbase-minute.mjs 2026-10-26 2026-11-23 > data/early-bars.json
node scripts/coinbase-minute.mjs 2026-11-23 2026-12-21 > data/late-bars.json
node scripts/quarter-spot.mjs --summary data/quarters 2026-11-22 2026-12-20
node scripts/quarter-clusters.mjs 2026-12-20 data/quarters --summary
node scripts/quarter-clusters.mjs 2026-12-20 data/quarters
npm run test:research
```

See the [spot results](../frontend/src/quarterSpot.json), [joint losses](../frontend/src/quarterClusters.json) and [prior decision audit](ASTRA_BETTING_AUDIT.md). The two compact outputs feed the UI. The project retains the same trading permissions, order handling and schedules. Roll back to release `6d1ec50` if necessary.

### Comparison scope

[Kalshi Pro](https://alpha.kalshi.com/pro/help/fifteen-minute-markets) provides short-window market context. [Oddpool](https://www.oddpool.com) offers cross-market comparisons. [TurbineFi](https://www.turbinefi.com/product/backtesting-engine) documents historical simulations. None of these product descriptions establish comparative returns. A fair head-to-head test requires timestamped forecasts on the same contracts, common costs, and independently verified outcomes. Count one weather event per station-day and group simultaneous crypto outcomes together.
