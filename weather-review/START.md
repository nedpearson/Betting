# Weather review

This isolated Grok Build team checks station data, forecast accuracy and execution costs. It runs on request. It has no scheduled jobs or live account connection.

Open the `weather-review` folder, not the repository root. Grok discovers project agents from this folder's `.grok/agents/`. The lead is `weather-review`. The specialists are `weather-station`, `weather-calibration` and `weather-execution`. `lead.md` is the same lead definition for `--agent ./lead.md` on a surface that loads a file path.

## Brief

From `frontend` on Node 24:

```sh
node scripts/weather-brief.mjs
```

That prints a short redacted brief from the public `forward/summary.json`. Totals only, with sample sizes, dates and the midpoint baseline. Every figure is labeled forward paper. Keep credentials, balances, trade records, MinuteTemp readings and private paper results out.

A historical replay is optional and still paper-only: `node scripts/weather-loss-audit.mjs` from `frontend`. Aggregate totals or a historical replay alone should make the lead return BLOCKED for live use. A complete research review still gives no trade instruction.

## Desktop

1. Install Grok Build and sign in.
2. Open the `weather-review` folder.
3. If custom agents from `.grok/agents/` do not appear, turn on Include Third-Party Plugins, Skills, and Other Configs in Grok Build Settings → Agents → Third-Party Imports.
4. Select the `weather-review` agent.
5. Paste the brief from `node scripts/weather-brief.mjs`. Ask the lead to send that identical brief independently to `weather-station`, `weather-calibration` and `weather-execution`.
6. Confirm the lead started all three specialists and attributed only real replies. If a specialist fails or evidence is missing, the lead must return BLOCKED.

A desktop run uses the signed-in Grok Build account.

## Terminal

Install the Grok Build TUI, then sign in. On this machine the working discovery check is:

```sh
cd weather-review
grok inspect
```

`grok inspect` listed `weather-review`, `weather-station`, `weather-calibration` and `weather-execution` as project agents. Grok 2.0.31 headless on the background service rejected `--agent` with: `Couldn't start session: Grok's background service does not support --agent yet`. `--agent-profile` is also not loaded on that service.

After `grok login`, start the lead with the discovered name:

```sh
cd weather-review
GROK_AGENT=weather-review grok
```

Headless, after sign-in:

```sh
cd frontend
node scripts/weather-brief.mjs > /tmp/weather-brief.txt
cd ../weather-review
GROK_AGENT=weather-review grok --cwd "$PWD" --prompt-file /tmp/weather-brief.txt --max-turns 8
```

A signed-in run spends that account's Grok Build usage. Do not set `XAI_API_KEY` for this review if that would bill paid API credits. If the CLI is not signed in, it stops with `Not signed in` and does not start the specialists.

To remove this team, remove only the isolated weather review folder. It has no effect on the existing trading team or app safeguards.
