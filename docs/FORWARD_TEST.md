# Thirty-day Bitcoin and weather paper test

Open **More → Model accuracy → 30-day forward test** in the protected app. Select Bitcoin or Weather. **Refresh results** requests a public, dated [summary](https://github.com/nedpearson/Betting/blob/research-results/forward/summary.json) without credentials or a referrer. GitHub may cache updates. If the download fails validation or is unavailable, the tracker identifies the older snapshot bundled with the app.

The [workflow](https://github.com/nedpearson/Betting/actions/workflows/model-forward.yml) runs the [frozen research code](https://github.com/nedpearson/Betting/commit/9a0b176deaa0254c79bb57dc7dea3df43357f9c2) using only public data. The results branch stores the [first forecast](https://github.com/nedpearson/Betting/commit/e5f98f8) and an [append-only journal](https://github.com/nedpearson/Betting/blob/research-results/forward/records.jsonl). A SHA-256 chain links each forecast and later result. The repository history provides an additional check on publication times. A local recording time and hash alone cannot prove when a record became public.

## Window and exclusions

- Collection starts December 18, 2026 at 00:55 UTC and ends January 17, 2027 at 00:55 UTC, exclusive. Later runs can collect settlements for up to 72 more hours. A final workflow job requests that GitHub disable this schedule. The program rejects further collection outside the fixed window.
- Bitcoin has 720 possible hourly slots. The decision candle ends five minutes before market close. A forecast must be saved within one minute of that cutoff, before the final averaging minute. The first forecast was recorded manually with the same model inputs and published before close. The first entry has no later order-book snapshot.
- Weather has 120 possible city-days. The four stations use the same 23:00 local standard-time cutoff as the [historical comparison](MODEL_BACKTEST.md). New York and Miami are at 04:00 UTC, Chicago at 05:00 UTC and Los Angeles at 07:00 UTC. Each forecast must be recorded within 15 minutes of the cutoff. Both the previous day's 12 UTC and 18 UTC model runs need complete hourly forecasts for the target day.
- Scheduled jobs start ahead of the cutoff to absorb queueing delays. GitHub can delay or drop jobs. Missing listings, incomplete candles, one-sided selected quotes and unavailable weather data can also result in missed slots. A later run counts expired slots as missed. There is no retrospective substitution. A forecast with no verified label remains pending.
- Five BTC hours immediately preceding this study were already settled when retrieved. All five models classified four of five correctly. At one contract per trade, the previous model lost $0.25 on four trades and the revision lost $0.08 on two, before the extra slippage check. Neither blend traded. These five hours and the prior 461 historical cases are excluded from the forward scores.

## Matched profit comparison

**More → Model accuracy → 30-day forward test → Profit comparison** starts on December 18, 2026 at 02:55 UTC. Collection ends with the original study. The two earlier Bitcoin forecasts stay in the full test, including any labels published after the comparison starts. Every eligible new lock contains the probability and action for **Winner + value** before the outcome is known. The journal validates both on replay. There is no historical backfill.

- **Current** and **Revised** use the original forecasts and entry rules on exactly the same contracts as the new strategy. All three share the original ticker selection. A trade can be skipped by any strategy.
- **Winner + value** takes the current Bitcoin probability and checks the more likely side using the same conservative pricing, edge and return thresholds as the existing Bitcoin scanner. YES uses the ask. NO uses one dollar less the YES bid. Weather uses the rolling forecast and keeps its day-ahead trade only if the selected side has probability above 50%. A tie always skips. The new strategy has the same forecast accuracy as its source model on the same observations. Its evaluation focuses on trade selection and costs.
- **Combined** pools the matched Bitcoin and weather contracts with one contract per qualifying entry. Select **Weather** for New York, Chicago, Miami and Los Angeles. Each station reports its own net and wins/trades. City and market results can be correlated. This rule was chosen after examining historical results, which are excluded from these totals.

The public summary retains the original top-level scores. The additional `comparison` object gives `start`, `combined`, `btc`, `weather` and `cities` (nyc, mia, chi and lax). Each group counts recorded, pending, missed and settled observations. Until a settlement, its scores are null. Under `scores.prior`, `scores.raw` and `scores.winner`, the `paper` fields include YES and NO trade counts, wins, observed and supported books, and the following measures.

- Cumulative profit uses `netWithHalfCentSlippage` after fees and an extra $0.005 per contract. Outlay includes both costs. ROI is net divided by outlay. Win rate is wins divided by trades. Both rates are null without trades.
- Maximum drawdown is the largest dollar drop from the running profit peak, starting at zero, in journal result order. It includes losses within one day. The chart samples cumulative net at the end of each 24-hour period from the comparison start, including the latest partial period. Pending entries do not affect profit.

The research collector has no account credentials and never changes live signals. The workflow pins the tested collector. Only the public summary and journal on the results branch change after collection.

## Reading results

Each market has its own scorecard. All variants see the same selected ticker. The previous and revised forecasts, both one-third model and two-thirds midpoint blends, and the midpoint alone use the [historical formulas and selection rules](MODEL_BACKTEST.md). The midpoint is a forecasting benchmark only. Weather also includes the rolling adjustment. It starts from the pre-study weather history, keeps up to 21 earlier eligible errors per city and requires a verified settlement before the new decision. Model parameters and entry thresholds remain fixed.

**Accuracy** counts which binary outcome was more likely at the 50% threshold. **Brier score** measures the squared probability error. Lower is better. **Wins / trades** counts only simulated entries. A model can consider YES unlikely and still simulate buying YES if the quote is sufficiently low. Avoiding every trade provides no evidence of profitability.

**Net** uses one simulated contract per qualifying entry, a fill at the cutoff YES ask or one minus the YES bid, the rounded quadratic taker fee and 0.5¢ additional slippage. The summary also includes net before that slippage. No balance, private weather data, order credentials, paid model key or live picks are used. No results promote a strategy into live use.

**Book support** checks a later public order book for one contract at the cutoff price or better. Only successful book observations enter that count. HTTP freshness is checked because the endpoint omits a matching-engine timestamp. Displayed depth cannot guarantee an actual execution. A missing book never removes a losing or winning paper entry. Consider size, coverage, missed windows and correlation among events before drawing conclusions.

## Reproduction and operation

From `frontend` on Node 24, run `npm run test:research` to check the fixed history, capture rules, journal and score arithmetic. To check the public journal offline after downloading it, use the following commands.

```sh
git clone --depth 1 --single-branch --branch research-results https://github.com/nedpearson/Betting.git data/forward-results
node --input-type=module <<'JS'
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { loadJournal } from './scripts/forward-test.mjs';
const read = file => readFileSync('data/forward-results/forward/' + file, 'utf8');
const report = JSON.parse(read('summary.json'));
const now = Date.parse(report.updated);
assert.deepEqual(loadJournal(read('records.jsonl'), now).report(now), report);
console.log('Journal matches published scores');
JS
```

The workflow writes only the journal and summary on the dedicated results branch. Its push is a fast-forward. Overlapping runs are serialized. **Run workflow** on main performs an immediate pass without waiting for a scheduled cutoff. **Disable workflow** stops future scheduled runs. A disabled workflow leaves the last dated tracker available.

## Winner + value phone alerts

In the protected app open **More → Model accuracy → Phone alerts**. Install ntfy, allow phone notifications and subscribe on the default ntfy.sh server to a fresh, long random topic. **Generate topic** creates 20 random bytes locally and displays the 40-character hex name until the panel closes. Keep that name private. Anyone with the topic can read or post messages. The service receives simulated public market information. No account data belongs in a topic or alert.

Save the same topic name in the [Actions repository secrets](https://github.com/nedpearson/Betting/settings/secrets/actions/new) under `PAPER_NTFY_TOPIC`. Use only the 32–64 character name, with no URL. On its first configured run the [notification workflow](https://github.com/nedpearson/Betting/actions/workflows/paper-notifications.yml) sends a setup message. To check immediately, choose **Run workflow**, select **main**, check **Send test notification** and run. To rotate, subscribe to a fresh name and update the secret. To stop phone delivery, remove the secret and cancel any running notification job. The chat backup and study operate independently.

The worker starts after the collector finishes successfully on main. A pinned revision reads and validates the published journal. For each Winner + value YES or NO it sends a one-contract entry and later the verified net versus Current and Revised for that exact ticker. Skipped controls contribute zero. Earlier eligible trades without receipts can arrive during initial setup or recovery. During an active watch it checks unresolved closed Bitcoin trades about every 15 seconds and weather about every 45 seconds using the study’s exchange checks. An exchange confirmation can precede the next dashboard refresh. The worker never writes a forecast or settlement into the study.

GitHub Actions queues, missing cutoffs, gaps between workers, exchange delays, provider limits and device settings can delay alerts. No exact delivery time is guaranteed. Successful ntfy responses get separate entry and result [receipts](https://github.com/nedpearson/Betting/blob/paper-reports/forward/receipts.jsonl). These are service acknowledgments, not device confirmations. A lost response or a failure saving a receipt can cause a repeated message. Check the ticker and event type before interpreting multiple alerts. Phone alerts are informational only.

## Daily record

The [paper-reports branch](https://github.com/nedpearson/Betting/tree/paper-reports/forward) holds an append-only daily.jsonl file and receipts.jsonl, separate from the collector. The report starts empty and runs even when no phone topic is configured. Day 1 begins at the matched start at 02:55 UTC. A completed period appears once the journal has advanced through its end. The final collection period is 22 hours, followed by three days for late settlements. Final shutdown closes any remaining periods.

Each row stores the period boundaries, the last journal digest through that period and daily and cumulative statistics for all three strategies, both markets, each weather city and the combined sample. Results count on the day they enter the journal. New recordings, settlements and misses are daily flows, while pending is the outstanding count at the end of the day. A late settlement can resolve yesterday’s trade without changing yesterday’s record. Reporting is descriptive and leaves model settings, thresholds and live picks unchanged.
