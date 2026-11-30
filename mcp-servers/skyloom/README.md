# Skyloom MCP bridge

Stdio MCP server that lets a MindFerry Assistant queue Skyloom video/image
batches from chat. It speaks to the Skyloom web server's REST API with the
same session-cookie login Phase 2a uses, and reads the same
`SkyloomConnection` document — no second credential store, and no provider
key ever leaves Skyloom.

## Tools

| Tool | What it does |
|---|---|
| `estimate_cost` | Prices a batch (micro-USD, from Skyloom's own estimate). No money moves. |
| `queue_batch` | Queues a batch. Requires `budgetUsd` (hard cap) and `confirmEstimateUsd` (must match a fresh re-estimate within 10%). Returns a provisional id `running-<startedAtMs>`, or `busy` when another batch runs. |
| `check_batch_status` | Running batch (omit `batchId`) or finished batch by run id. Progress comes from the SSE cache when available, else from `/api/run/current`. |
| `get_batch_detail` | Per-item detail of a finished batch. |
| `list_history` | Past batches, newest first. |
| `list_providers` | Providers (id, label, kind, model). Never keys. |
| `cancel_batch` | Cancels the running batch; finished clips are kept. |

LibreChat namespaces these with `_mcp_` (`queue_batch_mcp_skyloom`, ...).

## Environment (set by LibreChat from librechat.yaml `env`)

| Variable | Meaning |
|---|---|
| `MONGO_URI` | Required. The bridge reads `skyloomConnections` and writes `skyloomSpend`. |
| `CREDS_KEY`, `CREDS_IV` | Required. `decryptV2` reads them at import time. Passed via `{{VAR}}` — the stdio transport's default environment only inherits HOME/PATH/etc. |
| `SKYLOOM_DAILY_CAP_USD` | Default `10`. |
| `SKYLOOM_MONTHLY_CAP_USD` | Default `50`. |
| `SKYLOOM_URL` | Test-only override of the Skyloom server URL. Never set in production config. |
| `SKYLOOM_USER_ID` | Optional: pin one connection when several are stored. |

## Spend caps

`SkyloomSpend` keeps one document per (user, UTC day) with the day's spend
and the batch ids already counted, so a batch polled twice is counted once.
`queue_batch` refuses when the fresh estimate would pass the daily or
monthly cap, and when `budgetUsd` exceeds the day's remainder. The ledger
counts bridge-queued batches only; batches run in the Skyloom web UI bypass
it.

## Design corrections (vs skyloom-mcp-bridge-design.md)

- The MCP delimiter is `_mcp_` (`Constants.mcp_delimiter`), not `___`.
- The estimate result has `perItem`/`total` (micro-USD) and `text`; there is
  no `provider` field.
- The Skyloom web API exposes no run id while a batch runs, so the bridge
  issues a provisional `running-<startedAtMs>` id; the real run id arrives
  in the done outcome's `outputDir`.
- `allowAlways` defaults to `false` in the tool-approval policy, so
  `queue_batch` prompts on every call; the shipped `ask` rule is
  defense-in-depth.
- Demo mode is not an env flag on the live server; see the verification
  notes in the PR for how the demo flow was exercised.

## Develop

```sh
npm --workspace @mindferry/mcp-skyloom run build   # tsc -> dist/
npm --workspace @mindferry/mcp-skyloom run test     # jest, runInBand
npm --workspace @mindferry/mcp-skyloom run typecheck
```
