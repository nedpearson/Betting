# Paper study records

[Forecasts and settlements](https://github.com/nedpearson/Betting/tree/research-results/forward) are the source of truth. This branch holds only derived statistics and notification acknowledgments. No account data or subscription settings belong here.

* `forward/daily.jsonl` gains a row per completed study day, then during the three settlement days. It starts empty. A pending trade contributes to net only after the collector verifies its result.
* `forward/receipts.jsonl` records the event and time accepted by the push service. An acknowledgment does not prove delivery to any device.
