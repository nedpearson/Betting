# Thirty-day paper test

The pre-close prediction in `forward/first.json` starts a fixed research window from 2026-12-18 00:55 UTC through 2027-01-17 00:55 UTC, exclusive of the end. Each eligible forecast is recorded before the outcome. A missed window stays missed. Each qualifying strategy simulates one contract at the indicated ask with the exchange taker fee and a separate half-cent slippage check. Entries use the same filters as the research comparison in commit 02f6ff3. The Bitcoin and weather results are scored separately. The comparison includes the original and revised formulas, their midpoint blends, the midpoint benchmark and the rolling weather adjustment.

These are public-data research records. They do not route orders, change the app’s live picks or contain user account data. See [the project](https://github.com/nedpearson/Betting) for code and methods.
