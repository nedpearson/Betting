# Weather review

This isolated Grok Build team checks station data, forecast accuracy and execution costs. It runs on request. It has no scheduled jobs or live account connection.

In Grok Build, open this folder and select the agent definition in `lead.md`. From this folder the equivalent CLI is `grok --agent ./lead.md`. A manual Grok run may use your subscription or credits.

Provide a redacted brief with the station, forecast window, model version and aggregate results. Keep credentials, balances and trade records out. For a reproducible public replay, run `node scripts/weather-loss-audit.mjs` from the Betting frontend with Node 24. A historical replay alone should return BLOCKED for live use. A complete research review still gives no trade instruction.

To remove this team, remove only the isolated weather review folder. It has no effect on the existing trading team or app safeguards.
