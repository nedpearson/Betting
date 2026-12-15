# WeatherEdge integration boundary

## Phase 1: research workspace
- Betting OS owns market discovery, the dashboard, portfolio views and existing risk/account services. WeatherEdge stays in its separate private service.
- The WeatherEdge tab reuses the existing typed Market snapshot. It does not fetch a second Kalshi book, transmit credentials, embed an iframe, or proxy licensed weather payloads. The private WeatherEdge site performs its own authentication.
- Known weather tickers and legacy weather models are withheld from recommendation responses until an independently calibrated service is approved. The legacy weather evaluator is disabled on this branch. Other domains and order routing are not changed by this integration.

## Future private service contract
An authenticated, server-to-server, versioned evidence endpoint should carry market ticker/event date, candidate station, exact rule/source identity, climate-day bounds, observation and forecast issue/retrieval timestamps, provenance, model version, validation status, uncertainty and expiry. Unknown/missing/stale/uncertified evidence must be rejected. No licensed payload or credential may be included in a public client. A service token with scoped access and provider redistribution permission is required before activating a data bridge.

## Release checks
Build and isolated browser checks must pass before merging. Then verify real deployment authorization, existing non-weather risk and execution behavior, stale data handling, independent weather calibration, and licensing. Do not enable automated real-money orders. This is research navigation and a safety boundary, not a complete unified SSO or live signal integration.
