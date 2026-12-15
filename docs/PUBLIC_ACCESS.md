# Member access release

The release combines the existing WeatherEdge research interface with verified email/password sign-in, per-user watchlists, and encrypted personal Kalshi connections. It must preserve the current research deployment rather than replacing it with the older signup branch alone.

## Access model

| Capability | Signed-out visitor | Verified member | Verified owner |
| --- | --- | --- | --- |
| Signup, login, password recovery | Available | Available | Available |
| Public market/NWS research and discussions | Denied | Available | Available |
| Personal watchlist and personal Kalshi vault | Denied | Own rows only | Own rows only |
| Owner exchange portfolio and credential checks | Denied | Denied | Available |
| Owner MinuteTemp subscription bridge | Denied | Denied | Available |
| Review public excerpts using owner OpenAI billing | Denied | Denied | Available when configured |
| Owner account audit logs / execution controls | Denied | Denied | Owner-only server gates |

The database and API both derive user ownership from the verified Supabase identity. The member API never falls back to owner exchange credentials. Private keys are encrypted with AES-256-GCM before storage, and plaintext keys are never returned. Member routes perform read-only exchange requests. The UI asks for a read-only key; it does not claim to have independently verified an exchange key's permission scope.

Research freshness and model certification remain separate. No edge, trade, balance, source timestamp, or successful external action is invented when a provider is unavailable. Uncertified weather stays outside qualified recommendations. Public NWS research remains available to members; the owner's private MinuteTemp subscription is not redistributed through self-service registration.

## Authentication behavior

- Email confirmation is required before private APIs return data.
- Access and refresh tokens stay in secure, HttpOnly, SameSite=Lax cookies.
- Writes require the same origin as the application host.
- Email confirmation fragments are removed from the address bar and never automatically replace the visitor's identity. The visitor signs in with their own password.
- Password recovery verifies the explicitly entered email against the provider identity, requests session revocation after a successful change, clears cookies, and returns to normal sign-in.
- Only the configured immutable `BOI_OWNER_USER_ID` receives the owner role. User-editable metadata cannot grant privileges.
- The existing service worker does not cache API responses or an authenticated shell for offline replay.

## Google sign-in (OAuth)

Google uses the existing `/api/auth` function. No additional serverless function, browser auth SDK, service-role key, or database grant is required. Email/password signup, confirmation, recovery, and sign-out remain available.

### Provider configuration

1. Create a Google OAuth client of type **Web application** for the intended application. Its authorized redirect URI is exactly `https://leiuafiiotcthwomcwzo.supabase.co/auth/v1/callback`. This is the Supabase callback, not the application's `/api/auth` endpoint. Configure the consent screen and publish it for the intended audience; a client in testing mode is limited to its approved test users.
2. Configure that client ID and client secret in the dedicated Supabase project's Google provider, then enable the provider. Keep the client secret in Supabase. The application does not need or expose it.
3. Set the server-only `BOI_AUTH_OAUTH_SECRET` in each intended Vercel environment to a dedicated cryptographically random **32-byte key encoded as standard base64** (44 characters ending in `=`). Generate and enter it through the secret-management workflow, without logging or committing it. Do not reuse the member Kalshi encryption key. Rotating this OAuth key invalidates pending Google sign-ins; it does not change existing app sessions or member ciphertext.
4. Keep `BOI_PUBLIC_URL=https://betting.bridgebox.ai` for production. The application sends Google through Supabase and requests the app callback `https://betting.bridgebox.ai/api/auth?action=google-callback&state=<random-transaction-nonce>`. Supabase Auth's redirect validator allows the Site URL's exact scheme, hostname, and port with this callback path/query. The app additionally refuses to start or complete Google sign-in on a request host that differs from `BOI_PUBLIC_URL`.
5. For an explicitly approved preview, set its own `BOI_PUBLIC_URL` and add only that preview's callback pattern to Supabase's redirect allowlist. The literal pattern is `https://<approved-preview-host>/api/auth\?action=google-callback&state=*`; the backslash quotes the literal question mark in Supabase's glob syntax. In TOML, put that pattern in a single-quoted string, or escape the backslash in a double-quoted string. Do not allow arbitrary Vercel hosts or a third-party wildcard. A preview still configured with the production public URL intentionally reports Google unavailable.

`GET /api/auth?action=providers` exposes only `{ "google": { "available": true | false } }`. Availability requires valid app configuration, the expected request host, and a successful Supabase `GET /auth/v1/settings` response whose `external.google` value is exactly `true`. A missing key, disabled provider, or settings outage leaves the Google button disabled with an explanation. The enabled flag is not proof that Google consent and credentials work; complete a real sign-in before claiming the integration is live.

### Callback and session protections

- Starting Google requires a same-origin POST and the same adult self-declaration used for public signup. The server fixes the provider and callback origin; it ignores caller-supplied redirect destinations.
- Each start creates a random PKCE verifier, an independent random transaction nonce, and a ten-minute expiry. The verifier and transaction are encrypted with AES-256-GCM in a host-only, HttpOnly, Secure, SameSite=Lax cookie. The production cookie uses the `__Host-` prefix. Only the S256 challenge and callback nonce go into the authorization URL.
- The server callback requires the matching encrypted cookie, nonce, origin, and expiry before exchanging an authorization code with Supabase using `grant_type=pkce`. It accepts no caller-supplied access or refresh tokens. Supabase verifies the code/verifier binding and single-use code.
- The callback then verifies the issued access token through `/user`, requires a confirmed email and a Google identity, issues the existing HttpOnly session cookies, clears the transaction cookie, and redirects to the fixed application root. Failed verification revokes the temporary provider session where possible. Callback responses are not cached and suppress referrers.
- The most recently started Google transaction replaces an earlier pending one. Password login, password recovery, and sign-out also clear pending Google transactions, preventing a stale callback from replacing a later browser identity. Failure does not replace an existing application session.
- The owner role still requires the exact verified `BOI_OWNER_USER_ID`. A Google email, profile field, or user-editable metadata never grants owner access. A distinct Google user UUID receives ordinary member isolation unless the owner mapping is deliberately configured for that verified UUID.

### Google verification

Run `node --test tests/auth-google.test.mjs tests/auth-callbacks.test.mjs tests/auth-runtime.test.mjs` from `frontend`, plus the application typecheck. Run `tests/auth-google.spec.ts` in browser CI. Fixtures cover provider unavailability, the age declaration, navigation, callback errors, and rejecting pasted authorization codes; server tests cover PKCE, transaction substitution/tampering/expiry, replay, confirmed identity checks, and owner-role isolation.

On the exact intended deployment, verify provider availability, complete a real Google login, confirm the resulting immutable Supabase user UUID and role, sign out, and check a second member's isolation. Confirm that a copied callback URL in another browser cannot log that browser in. These live checks remain pending until the Google OAuth client and consent configuration exist and the user completes the provider's sign-in flow.

Primary references: [Supabase Google setup](https://supabase.com/docs/guides/auth/social-sign-in/auth-google), [PKCE flow](https://supabase.com/docs/guides/auth/sessions/pkce-flow), [Supabase redirect validation](https://github.com/supabase/auth/blob/9d6c7e76c4e3c4606ade700d8024a392bbb77884/internal/utilities/request.go), [public provider settings](https://github.com/supabase/auth/blob/9d6c7e76c4e3c4606ade700d8024a392bbb77884/internal/api/settings.go), [glob syntax](https://github.com/gobwas/glob/blob/v0.2.3/glob.go).

## Required configuration

Configure `BOI_AUTH_URL`, `BOI_AUTH_PUBLISHABLE_KEY`, `BOI_PUBLIC_URL`, `BOI_OWNER_USER_ID`, and the sensitive `BOI_KALSHI_ENCRYPTION_KEY` in the intended Vercel environments. See `.env.example`. Do not commit actual credentials or copy secret values into issues, logs, screenshots, or PR descriptions.

In the dedicated Supabase project:

1. Set Site URL to `https://betting.bridgebox.ai`.
2. Allow that exact production redirect and any explicitly approved staging callback. Do not use a broad third-party wildcard.
3. Enable email confirmation and configure a verified SMTP sender for public signup. Test confirmation and recovery delivery. A provider's accepted send request is not proof of delivery.
4. Keep provider rate limits enabled; configure CAPTCHA with matching frontend integration before enabling a CAPTCHA requirement. Enable leaked-password protection when available on the project's plan.
5. Confirm the owner email, obtain the resulting immutable user UUID, and set `BOI_OWNER_USER_ID`. Confirm each member through their own inbox; never mark real people verified through a database update.

The existing `public.user_watchlists` and `public.member_kalshi_connections` tables have RLS enabled, no anonymous SELECT grant, and ownership policies using `(select auth.uid()) = user_id`. Kalshi UPDATE additionally checks that the resulting row retains that owner. Verify these policies after a database change.

## Verification

From `frontend`:

```sh
npm ci
npm run test:auth
npm run test:research
npm run typecheck
npm run build
npx playwright install --with-deps chromium
npm run test:mobile
```

Browser tests use local fixtures. iPhone and Pixel runs are Chromium viewport/device emulation, not native Safari validation. Node authorization tests are separate from Playwright spec discovery. No browser test should send real messages, submit exchange orders, or use live account credentials.

Before public release, verify on the intended deployment:

- Signed-out private API calls return 401 and authenticated member owner-only calls return 403.
- Confirmed owner and member can sign in, sign out, and recover a password.
- Each member sees only their own saved watchlist and optional exchange connection.
- Real SMTP delivery and redirects are correct; email verification is pending until the account owner completes it.
- Existing research/navigation/freshness/PWA behavior remains intact.
- `BOI_MODE=intelligence_only` and the live-execution confirmation value remains empty.

Keep all deployments protected until these real-account checks pass. Then retain protection for previews and allow the production login page publicly. Build and test the production environment before moving production aliases.

## Rollback

Record the previous production deployment before promotion. A code rollback can reintroduce a version without application-level authentication. Restore all-deployment protection before routing traffic to such a deployment. Do not rotate the encryption key as a rollback mechanism: existing ciphertext depends on it. No rollback should alter or bypass email verification.

## Simplified Betting screens

- **Find bets** shows exchange-reported YES/NO asks, contract titles, closing times, a personal save control, and expandable payout/research review. Weather appears first. Missing quotes remain unavailable; quote midpoint is not an independent forecast.
- **My bets** shows the signed-in account's holdings, actual position side, cost basis, conditional payout, and expandable value/fee/history detail. The mobile balance row stays compact. Cost basis excludes fees; holdings valuation is not guaranteed sale proceeds.
- **Saved** keeps the user's watchlist across devices with the same market-card layout.
- **More** contains wider research, data health, calibration, account, install, sign-out, and owner-only safety controls.
- Refresh updates an open contract review; a failed detail refresh removes old prices/rules.
- Kalshi links open the series or portfolio. The user must confirm the exact date/contract at the exchange. The application does not submit orders in intelligence-only mode.

UI evidence uses clearly identified fixture data and does not certify real exchange execution or a real OAuth login. Browser regression coverage includes desktop, iPhone Chromium emulation, and Pixel Chromium emulation.
