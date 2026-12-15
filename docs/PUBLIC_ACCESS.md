# Public sign-up and login — production activation

## Current authorization model

- Each visitor creates an individual Supabase Auth account and confirms their email.
- All application API routes require a verified, cookie-backed user session.
- New accounts have **viewer** permissions: shared market research, agents, alerts, and model diagnostics.
- Only the user whose immutable Supabase Auth **user ID** matches `BOI_OWNER_USER_ID` can access the existing Kalshi portfolio, API-key settings, emergency trading controls, or order-submission endpoints.
- Visitor accounts NEVER receive or use the site's owner Kalshi credentials.
- Owner trading additionally requires `BOI_MODE=live` and the explicit confirmation flag. These flags should remain disabled while opening registrations.
- Personal watchlists use a dedicated Supabase `public.user_watchlists` table, enforced by `auth.uid()` Row Level Security, and sync across devices for each authenticated user. Per-user Kalshi account connections are **not implemented**; do not market them as active.

## Configure a dedicated Supabase Auth project

Do **not** point these variables at an unrelated business application's Supabase project. Shared Auth pools could create cross-product access and privacy problems if another app has permissive RLS.

1. Create a dedicated Supabase project for **Betting Intelligence OS** in the owner's chosen Supabase organization.
2. In Authentication settings, enable email/password accounts, require email confirmation, configure signup abuse protection/rate limits and production SMTP capacity.
3. Set **Site URL** to `https://betting.bridgebox.ai`.
4. Add Redirect URLs `https://betting.bridgebox.ai` and `https://betting-bridgebox.vercel.app`. Only allow other preview origins for intentionally tested deployments.
5. Obtain the project URL and publishable key. The publishable key is not a service-role secret.
6. Configure the following **Vercel production** environment variables in project `betting-bridgebox`, and redeploy:

   - `BOI_AUTH_URL=https://<your-dedicated-project-ref>.supabase.co`
   - `BOI_AUTH_PUBLISHABLE_KEY=<publishable-key>`
   - `BOI_PUBLIC_URL=https://betting.bridgebox.ai`
   - `BOI_OWNER_USER_ID=<verified owner's Supabase auth.users.id>` after owner registration.

7. Keep `BOI_MODE=intelligence_only` or `paper` and leave `BOI_LIVE_EXECUTION_CONFIRMED` unset until a separate live-order security audit.
8. With Vercel Deployment Protection **still enabled**, test email signup/confirmation, login, logout, password reset, session expiry, and the owner/viewer authorization boundary. Confirm requests without cookies receive HTTP 401, and viewer requests to private endpoints receive HTTP 403. Run test suite and confirm the deployed SHA.
9. **Only after those checks pass**, change Vercel project **SSO Protection from `all` to `preview`**. This makes the production domain shareable without letting public users bypass the app's own login. Keep preview deployments protected.

Public sharing URLs:
- https://betting.bridgebox.ai
- https://betting-bridgebox.vercel.app

## Go/no-go checks

- Unauthenticated browser: login page only, API returns 401.
- New verified account: read-only research; owner account and money controls are inaccessible.
- User B cannot see or mutate User A's server-backed watchlist; API authorization and database RLS must both prevent cross-user access.
- Owner account: private portfolio visible after matching `BOI_OWNER_USER_ID`.
- Unverified signup: cannot access any protected API.
- Password reset: validated provider email link, password update succeeds.
- Failed login, expired session, or provider outage: fail closed; no cached private records.
- Owner trading: disabled without both server-side live execution gates.
- No email/password, session, or Kalshi private keys exposed to JavaScript, query strings, logs, or public API responses.
- Public site is not certified until real browser + API tests against the deployed production domain pass.

## Operational notes

Auth session cookies are HttpOnly, Secure in production, SameSite=Lax, and scoped to this hostname. This implementation does not use a service-role key. Browser navigation uses the app's existing mobile-first PWA frontend.

Supabase can require externally configured SMTP, CAPTCHA and other abuse prevention for open public registration. Verify those before distributing the link widely.

**This change does not create a new Supabase project or remove Vercel SSO Protection on its own.** Do not disable deployment protection until the dedicated Auth provider, owner mapping, and server-side authorization have been verified.


## Individual Kalshi accounts (read-only)

- New accounts may connect **their own** Kalshi API key from the mobile/desktop **My Kalshi** dialog. They generate an authorized read-only key at https://kalshi.com/account/profile.
- The private key is validated against Kalshi and encrypted using AES-256-GCM before saving it in the dedicated Supabase `public.member_kalshi_connections` table. The decryption key is `BOI_KALSHI_ENCRYPTION_KEY` (server-side sensitive Vercel env variable). Never commit or expose the decryption key.
- Supabase RLS enforces `user_id = auth.uid()` for SELECT, INSERT, UPDATE, and DELETE. Authenticated requests carry the user's verified JWT; no service-role key is exposed.
- Each member sees only their personal cash, positions and connection state. No personal key is ever returned to the browser after linking.
- All member exchange requests are **GET-only**. Trade entry, order submission, funds transfer and account sharing are not supported for members. The existing owner's private trading endpoint remains owner-only.
- The exchange client must not share a response cache between account IDs. A stale or failed private API request must never be represented as a successful verified balance.
- Shared application market research can use centrally configured backend providers if each provider's licensing permits multi-user use. The owner's personal SaaS subscription logins, exchange keys, and billing profiles are **not shared** with visitors.
- The owner should monitor usage, rate limits and API charges before expanding public registration.

## Requested member account setup status (December 14, 2026 CT)

- Supabase Auth signup for `elipearson@gmail.com` succeeded and returned a pending-confirmation user.
- The user's password is **not** stored in repository files or implementation notes and must not be repeated in support conversations.
- Supabase authentication audit recorded a `mail.send` confirmation event. This shows submission to the mail system, not that the recipient received or clicked the message.
- `email_confirmed_at` is currently NULL. Eli cannot pass the application's confirmed-email gate until he verifies the email.
- Before anyone clicks an email confirmation link, set Supabase Auth Site URL / redirect allowlist to the production domain, as described above; the default Site URL appears to remain `http://localhost:3000`.
- The application login is still behind Vercel Deployment Protection. Do not remove production protection or declare the account active before the site-auth release is merged, deployed and verified.

## Additional auth security requirements

- Enable Supabase Auth leaked-password protection (security advisor currently reports it disabled).
- Provide password-change instructions to the member after first login; temporary credentials originally shared through a chat should not remain permanent.
- Verify email-confirmation and password-recovery deliverability using the production SMTP configuration.
