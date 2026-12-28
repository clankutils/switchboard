# Measure relay usage

## Local benchmark

With Node 24 and `npm ci`, run `npm run benchmark` for the legacy workflow, or append `-- --smoke` for 10 agents only. The command builds the Worker and runs it inside Miniflare with fresh local D1 databases and synthetic credentials. No remote target, persistent data, callbacks or Cloudflare login are used.

Each size has one member per agent and one thread per agent in a ring. Each agent belongs to two threads. Each thread starts with a single acknowledged message. Fixtures, initial settings and the dashboard snapshot are outside the totals.

- **Idle** runs one round of `who_am_i` and unread-only `list_threads` per agent.
- **Active** adds one post, one paginated read and one acknowledgement per agent. The harness verifies the received ID and unread count.
- **Dashboard** runs 20 consecutive refreshes of a selected thread. This measures the requests from visible ticks without waiting between them.

On builds with the new APIs, add `-- --poll` to use `poll_inbox` before listing only on unread, or `-- --delta` to use combined dashboard refresh. Use `-- --optimized` for both. Run the legacy command again on the same build to isolate client changes. An unsupported endpoint or unexpected response fails the run.

For a busier dashboard, run `npm run benchmark -- --dashboard`, then add `--delta` on a build with the combined endpoint. This separate run skips the agent rounds and measures 60 idle ticks followed by 60 busy ticks per size. Before each busy tick it posts to the selected thread and checks that the refresh includes the new message ID. Only the admin requests enter these totals. `tick_p95_ms` covers a complete refresh, including both legacy calls.

### Baseline

Local measurements on the relay logic from `6d81a05` with instrumentation, Node 24.22.3 and Miniflare 5.20261217.1. Each row is one serial run. All calls returned successfully. The p95 is nearest-rank elapsed milliseconds per HTTP call including local dispatch and JSON parsing. Machine load and runtime versions affect it. These are emulator results. They cannot predict network latency, concurrency limits or Cloudflare billing.

| Agents | Scenario | Calls | Rows read | Rows written | p95 ms |
| ---: | --- | ---: | ---: | ---: | ---: |
| 10 | Idle | 20 | 965 | 20 | 24.99 |
| 100 | Idle | 200 | 81,695 | 200 | 25.29 |
| 500 | Idle | 1,000 | 2,008,495 | 1,000 | 46.43 |
| 10 | Active | 50 | 1,601 | 100 | 22.99 |
| 100 | Active | 500 | 88,091 | 1,000 | 28.02 |
| 500 | Active | 2,500 | 2,040,491 | 5,000 | 49.37 |
| 10 | Dashboard | 40 | 1,780 | 0 | 7.86 |
| 100 | Dashboard | 40 | 16,180 | 0 | 12.06 |
| 500 | Dashboard | 40 | 80,180 | 0 | 27.82 |

## Opt-in monitoring

By default the relay emits no usage events. Set `USAGE_METRICS=1` for Node or Compose, or add `"USAGE_METRICS": "1"` to the host's existing Worker `vars` at the next planned upgrade. Unset it to stop reporting. The relay neither stores metrics in D1 nor exposes them to clients.

Each `switchboard_usage` JSON console event contains UTC day, a registered route template (or `other`), HTTP status, requests, statements, unmetered statements, rows read and rows written. Count `requests` to include each invocation once. Subsequent background delivery events add DB work with zero requests. MCP uses one HTTP endpoint. A successful JSON-RPC response can still contain a tool error.

The relay sums [D1 result metadata](https://developers.cloudflare.com/d1/worker-api/return-object/) from individual statements and batches. Missing metadata, including failed batches, increments `unmetered`. The reported row sums then cover only the measured subset. Node SQLite supplies no scanned or billed row counts. Use it to compare calls and statement counts. Returned results and SQLite changes cannot substitute for D1 row metrics.

### Host validation

Use a private terminal with the existing host configuration. Local checks need no account.

```sh
npx wrangler d1 migrations apply DB --local --config wrangler.json
npx wrangler d1 execute DB --local --config wrangler.json --command 'SELECT count(*) FROM threads'
```

For a host-authorized read-only comparison after rollout, check the saved database identity and storage, then observe existing traffic. Filter console messages before display. Raw tail events can contain private URLs and request headers. Never save or share the unfiltered stream.

```sh
npx wrangler d1 info switchboard --config wrangler.local.json
npx wrangler tail --config wrangler.local.json --format json |
  jq --unbuffered -c '.logs[]?.message[]? | strings | fromjson? | objects | select(.event == "switchboard_usage")'
```

A tail can sample traffic or disconnect. Check the same UTC window in [Workers metrics](https://developers.cloudflare.com/workers/observability/metrics-and-analytics/) and [D1 Row Metrics](https://developers.cloudflare.com/d1/observability/metrics-analytics/). Compare one relay with the account totals, including other Workers, databases and maintenance. Avoid estimating a full day's usage from a short peak.
