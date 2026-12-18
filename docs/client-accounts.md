# Client accounts and research

## First sign-in

The app runs behind Vercel Deployment Protection. Grant access to individual testers before they sign up. Access to the host alone never confers app privileges. Visit the dashboard, choose **Create an account**, select a username, verify the email and sign in with the username or email and password. Supabase Auth handles passwords. The dashboard and admin directory never store or show them. **Forgot password** and the admin’s **Send reset** option deliver a reset link to the registered address.

The first confirmed sign-in matching the privately configured owner email binds administration to that user ID. Both ID and current verified email must then match. A changed email does not transfer ownership. All other accounts begin pending. In **Manage clients**, review email and username, set a rate, then approve, suspend or restore the account. Clients must accept the current terms before accessing features. Account and rate changes invalidate previous acceptance. The database serializes updates and tracks decisions, actor IDs, timestamps and versions.

## Onboard a client

1. Open **Manage clients → Add client** or bookmark `/?admin=1`. Enter the client’s email, optional name and proposed rate. Enter zero for free access.
2. Choose **Create invitation**, then **Draft email** and send from your mail app, or use **Copy invitation**. Saving an invitation does not send email. The generic `/?signup=1` link contains no client data, login tokens or permissions. A new visitor must also have access through Vercel Deployment Protection. Never send a protection bypass token or an administrator password.
3. In **Invitations**, refresh to check the signup stage. While verification is pending, the client should check spam. If they personally started signup and requested help, use **Resend verification**. Only the address on the pending signup can receive a confirmation. A request is not proof of delivery.
4. Verify the client’s identity before approving access. A matching email verified within seven days pre-fills the proposed rate for review. **Review client** opens their account, where you can adjust the rate and confirm **Approve client**. The client then signs in and accepts the terms. Revocation or expiration cancels the proposal. Anyone with site access may still register independently and request manual approval.
5. Use **Clients** to filter the directory, review consent, request a private password reset, or suspend and restore access. The active count includes only approved clients who accepted the current terms.

### Support

Verified pending and active clients use **Get help → New request**. Admins use **Support** to filter requests that need a reply, open the sender’s account, respond, resolve or reopen a request. Replies stay in the app. Refresh the inbox to check for responses. A client can read and reply only to their own conversations. A suspended client cannot use support until access is restored. Never request passwords, access codes, financial credentials or payment details. Client messages and invitations are private records. Set a retention policy before a wider rollout.

## Commission estimates

Use **Finances** for client net results, estimated commission by month, statement counts, and a per-client breakdown. Set an inclusive UTC date range and client filter before **Export CSV**. Treat downloaded files as private financial records. Filters select existing statements and preserve the original calculation, including prior losses.

Enter the client's verified statement reference, UTC settlement time, and net USD profit or loss after trading fees. Record all eligible gains and losses in chronological order, including losses that follow a previous peak. Use a consistent statement period. Finish prior statements before changing rates. The app rejects duplicate references for a client, future results, amounts outside the current consent period and older out-of-order statements. An entry is final when confirmed.

Only the part of cumulative settled profit exceeding its previous peak earns a commission estimate. At 15%, a $100 profit, $70 loss and $90 profit give estimates of $15, $0 and $3. The previous peak carries across rate changes. The calculation uses integer cents, basis points and half-up rounding per statement. No fees accrue from open positions, balances, deposits, paper trades or the watchlist. No invoices, charges, transfers or orders are generated. This is a manual statement ledger. Check applicable performance-fee, advice, data-license and client consent requirements before charging clients.

## Kalshi and data access

Every active client has personal shortcuts and a per-user synced watchlist. Opening a shortcut uses the visitor's own session on Kalshi. The app never asks for client exchange passwords, API keys or signing files. The existing owner dashboard and the server's credentials are restricted to the verified owner. The old private owner watchlist remains local to that browser.

Read-only OAuth and market display are independent and default off. Obtain written [software vendor](https://institutional.kalshi.com/application?type=isv) and [data permissions](https://institutional.kalshi.com/data) as applicable. Verify that the approved client metadata URL is readable by the provider and the callback is registered. Keep authentication on every API. Only after approval and testing, set KALSHI_CLIENT_SYNC=true for portfolio OAuth or KALSHI_CLIENT_MARKETS=true for licensed market display. Kalshi OAuth requests the portfolio read scope only, and tokens are encrypted per client. Balances and up to 50 unsettled positions are snapshots. They never determine fees. Disconnect removes local access and attempts revocation. Check Kalshi's connected apps if revocation cannot be verified. The client feed omits the private minuteTemp source and proprietary research services.

The optional **Likely winners only** screen ranks estimated win probabilities above 50% with positive estimated value after a one-contract taker fee and half a cent of slippage. The Bitcoin research scan considers both sides across up to 1,000 strikes, including quotes beyond the original 30. It is experimental, uses Coinbase as a proxy for the settlement index and requires additional conservative edge and return tests. Stale or inconsistent quotes suppress pick cues. Outcomes, fills and profitability remain uncertain. The default strategy, order controls and paper test stay separate.

## Server configuration

Use a dedicated Supabase project with email confirmation enabled and a verified SMTP sender for non-team recipients. Allow the dashboard origin for confirmation and recovery redirects. The client migration assumes the pre-existing public.user_watchlists table with its (user_id, ticker) key and owner-only row policies. Apply the migration under supabase/migrations and run supabase/tests/clients.sql in a transaction with rollback. Keep the private schema outside exposed schemas. Use BOI_AUTH_URL, BOI_AUTH_PUBLISHABLE_KEY and a new random 32-byte base64url BOI_MEMBER_GATE as server-only environment settings. Set the singleton boi_private.config record through an administrative database session, storing the normalized owner email and lowercase SHA-256 hex digest of the UTF-8 gate string. Never publish these values. Re-encrypt existing token grants before rotating the gate or require clients to reconnect. Never share production credentials with untrusted previews or forks.

Apply the client operations migration after the accounts migration and before releasing the new web app. It moves the previous RPC into the private schema and routes existing calls through it. Do not expose the private schema to the Data API. Run both SQL files under `supabase/tests` on a test project with rollback. An app rollback can leave this backward-compatible migration in place.

The readiness endpoint at /api/members?op=ready verifies the auth configuration and RPC gate. It does not deliver mail or simulate a real sign-in. Use a separate test project for local development. From frontend, run npm ci, npm run typecheck, npm run test:research, npm run build and npm run test:mobile. The Vite development server routes requests through the same access checks before the optional Python backend. Keep that backend private. Deployment protection stays on throughout testing.
