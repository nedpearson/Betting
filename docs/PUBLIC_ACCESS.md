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
