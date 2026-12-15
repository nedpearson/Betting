# Simple private Betting release

This release brings the simplified interface to the existing owner application at
`https://betting.bridgebox.ai`. It is independent of the public member authentication
rollout in PR #5.

## Scope

- Three primary views: Find bets, My bets, and Saved. Research and settings are in More.
- Cards show reported YES/NO asks, a closing time when supplied, and explicit missing-data states.
- Contract review and links to Kalshi preserve exchange rules and require the user to review the exact contract there.
- My bets separates holdings value from cost basis, preserves YES/NO direction, and does not turn unknown P&L into zero.
- Saved bets retain the existing `boi_user_watchlist` local-storage key and contents.

## Access and execution

This is the existing private owner application. Vercel Authentication must remain
enabled for **all deployments**. This branch is not a public member release and must
not be deployed publicly without the separate application authorization work.

The entry point, account API client, signing, owner credentials, order handler,
kill-switch handler, research/provider routes, and service worker remain on the
verified production baseline. No Supabase identity check has been removed or
bypassed from the public-auth release. No account, SMTP, Google OAuth, or trading
configuration is changed here.

`BOI_MODE=intelligence_only` remains in force. Reviewing a market, opening My bets,
and using Saved must not submit an order. Real transactions are handled on Kalshi.

## Source and verification

The private production deployment before this release is
`dpl_HAVc3Gi1RNw11sB8a47C4Q8PzDhg`.
Its runtime source matches research commit
`d875f4c63f40d8fb8e8e86d75517e1d92351c9d6` after line-ending normalization.
Source identities were compared against the deployment manifest; mixed-newline
files were also matched by raw SHA-1 to the deployed source before normalization.

Run from `frontend`:

```sh
npm ci
npm run typecheck
npm run test:research
npm run build
npx playwright install chromium
npm run test:mobile
```

Browser fixtures cover phone and desktop navigation, original owner services,
Saved persistence, real versus missing quote fields, and absence of order writes.
Fixtures contain sample account values; they are not evidence of live balances.

Before assigning production domains, verify the exact commit, project, production
environment, and all-deployment protection. After release, verify the domain serves
the new asset and that unauthenticated account endpoints remain protected.

Rollback target: restore production traffic to the deployment above using Vercel's
rollback or promotion operation, then verify both domain aliases and protection.
