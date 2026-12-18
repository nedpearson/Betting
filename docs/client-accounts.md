# Client accounts and research

## First sign-in

Send the [signup link](https://betting.bridgebox.ai/?signup=1) directly from **Manage clients → Clients → Copy signup link**. Clients can also [sign in](https://betting.bridgebox.ai/) with their app username or email and password. They need no Vercel account. Anyone with the link can request registration. Email verification, manual approval and acceptance of the current terms are required for client dashboard access. Verified pending clients can ask for help. The administrator URL alone confers no privileges. Supabase Auth handles passwords. The dashboard and admin directory never store or show them. **Forgot password** and the admin’s **Send reset** option deliver a reset link to the registered address.

The first confirmed sign-in matching the privately configured owner email binds administration to that user ID. Both ID and current verified email must then match. A changed email does not transfer ownership. All other accounts begin pending. In **Manage clients**, review email and username, set a rate, then approve, suspend or restore the account. Clients must accept the current terms before accessing features. Account and rate changes invalidate previous acceptance. The database serializes updates and tracks decisions, actor IDs, timestamps and versions.

## Onboard a client

1. Open **Manage clients → Add client** or bookmark `/?admin=1`. Enter the client’s email, optional name and proposed rate. Enter zero for free access.
2. Choose **Create invitation**, then **Draft email** and send from your mail app, or use **Copy invitation**. Saving an invitation does not send email. The generic `/?signup=1` link contains no client data, login tokens or permissions. Never send a protection bypass token or an administrator password.
3. In **Invitations**, refresh to check the signup stage. While verification is pending, the client should check spam. If they personally started signup and requested help, use **Resend verification**. Only the address on the pending signup can receive a confirmation. A request is not proof of delivery.
4. Verify the client’s identity before approving access. A matching email verified within seven days pre-fills the proposed rate for review. **Review client** opens their account, where you can adjust the rate and confirm **Approve client**. The client then signs in and accepts the terms. Revocation or expiration cancels the proposal. Anyone with site access may still register independently and request manual approval.
5. Use **Clients** to filter the directory, review consent, request a private password reset, or suspend and restore access. The active count includes only approved clients who accepted the current terms.

### Support

Verified pending and active clients use **Get help → New request**. Admins use **Support** to filter requests that need a reply, open the sender’s account, respond, resolve or reopen a request. Replies stay in the app. Refresh the inbox to check for responses. A client can read and reply only to their own conversations. A suspended client cannot use support until access is restored. Never request passwords, access codes, financial credentials or payment details. Client messages and invitations are private records. Set a retention policy before a wider rollout.

## Commission estimates

Use **Finances** for client net results, monthly estimates, statement counts and a per-client breakdown. Select whole UTC calendar months and an optional client before **Export CSV**. Each exported row includes the signed change to that month's estimate. Sum those changes for a client and month to obtain the estimate. Filtering preserves prior losses. Keep the exported financial records private.

After the client accepts the rate, open their account and select **Add settlement**. Enter a verified statement reference, UTC settlement time and net USD profit or loss after exchange fees. Manually reconcile all eligible gains and losses against the source. Split statements that cross UTC months into distinct, non-overlapping amounts with unique references. Exclude open positions, balances, deposits, withdrawals and paper trades. Review the monthly preview carefully. Confirmed entries are permanent. The app rejects duplicate references per client, future results, results before the current acceptance and out-of-order settlements.

Each client's estimate uses cumulative settled profit above the highest previous UTC month-end total, with a starting high of zero. The database applies the rate in basis points and rounds the full month's estimate half up to cents. Current-month estimates are provisional. A loss can reverse this month's estimate down to zero. Earlier months retain their estimates. Losses carry forward through months without activity and rate changes.

For example, at 15%, a $100 gain followed by a $100 loss in the same month results in a $0 estimate. If a client then loses $70 in February and gains $90 in March, $20 qualifies in March and the estimate is $3. Finish recording prior results before changing a rate. The first statement locks the rate for that UTC month. Changing the rate requires fresh client acceptance.

### Before collection

Rate acceptance covers estimates only. The app cannot debit a client or withdraw money from Kalshi. No invoices or payments are generated. Do not convert prior estimates into charges. Resolve applicable licensing, advisory and performance-fee requirements, obtain written exchange and processor approval for the specific model, and secure separate client payment authorization before collecting. Any future automation needs a complete settlement and fee source, deduplication, correction and dispute handling, and reconciliation of each closed month.

## Kalshi and data access

Every active client has personal shortcuts and a per-user synced watchlist. Opening a shortcut uses the visitor's own session on Kalshi. The app never asks for client exchange passwords, API keys or signing files. The existing owner dashboard and the server's credentials are restricted to the verified owner. The old private owner watchlist remains local to that browser.

Read-only OAuth and market display are independent and default off. Obtain written [software vendor](https://institutional.kalshi.com/application?type=isv) and [data permissions](https://institutional.kalshi.com/data) as applicable. Verify that the approved client metadata URL is readable by the provider and the callback is registered. Keep authentication on private APIs.

After approval, limit a production pilot to approved client UUIDs in the server-only comma-separated `KALSHI_CLIENT_PILOT_IDS` and set `KALSHI_CLIENT_SYNC=true`. Missing or malformed lists deny access. Reserve the literal `all` for a separately approved general rollout. Check authorization, isolation between clients, refresh and revocation with consenting pilot users. Set `KALSHI_CLIENT_MARKETS=true` only with separate market-display permission.

Kalshi OAuth requests the portfolio read scope only. Tokens are encrypted per client. Balances and up to 50 unsettled positions are snapshots and never determine fees. Disconnect removes local access and attempts revocation. Check Kalshi's connected apps if revocation cannot be verified. The client feed omits the private minuteTemp source and proprietary research services.

The optional **Likely winners only** screen ranks estimated win probabilities above 50% with positive estimated value after a one-contract taker fee and half a cent of slippage. The Bitcoin research scan considers both sides across up to 1,000 strikes, including quotes beyond the original 30. It is experimental, uses Coinbase as a proxy for the settlement index and requires additional conservative edge and return tests. Stale or inconsistent quotes suppress pick cues. Outcomes, fills and profitability remain uncertain. The default strategy, order controls and paper test stay separate.

## Server configuration

Use a dedicated Supabase project with email confirmation enabled and a verified SMTP sender for non-team recipients. Allow the dashboard origin for confirmation and recovery redirects. The client migration assumes the pre-existing public.user_watchlists table with its (user_id, ticker) key and owner-only row policies. Apply the migration under supabase/migrations and run supabase/tests/clients.sql in a transaction with rollback. Keep the private schema outside exposed schemas. Use BOI_AUTH_URL, BOI_AUTH_PUBLISHABLE_KEY and a new random 32-byte base64url BOI_MEMBER_GATE as server-only environment settings. Set the singleton boi_private.config record through an administrative database session, storing the normalized owner email and lowercase SHA-256 hex digest of the UTF-8 gate string. Never publish these values. Re-encrypt existing token grants before rotating the gate or require clients to reconnect. Never share production credentials with untrusted previews or forks.

Apply the accounts, client operations and monthly estimate migrations in that order before releasing the dashboard. The last migration requires an empty statement ledger, zero balances and no accepted terms. If its guard fails, stop and plan a separate transition that preserves prior agreements and statements. Keep the private schema out of the Data API. Run all three SQL suites under `supabase/tests` with rollback on a test project. Keep the dashboard and database on matching versions of the estimate rules.

The readiness endpoint at /api/members?op=ready verifies the auth configuration and RPC gate. It does not deliver mail or simulate a real sign-in. Use a separate test project for local development. From frontend, run npm ci, npm run typecheck, npm run test:research, npm run build and npm run test:mobile. The Vite development server routes requests through the same access checks before the optional Python backend. Keep that backend private. Keep previews and historical deployment URLs behind Vercel Authentication. Only the production client domain needs public access to the sign-in and registration screens. Before opening signup, verify the owner is pinned and private endpoints reject signed-out requests. Keep server-side authentication and all role checks enabled. To close public access, restore protection for the production domain in Vercel.
