# Free-tier measurements and review evidence

See the [roadmap and merge order](roadmap.md). These are local synthetic results from 2026-12-28. No production traffic, account change or deployment was used.

## Comparing the same workload

With Node 24.22.3 and Miniflare 5.20261217.1, run `npm ci`, then `npm run benchmark` on SB-01 for the baseline. Repeat on the combined build first without flags, then with `npm run benchmark -- --optimized`. The [benchmark source](https://github.com/clankutils/switchboard/blob/141eeb7783cdd14ddb7d800d1b5b18de761dfeea/scripts/benchmark.ts) runs the built Worker against ephemeral D1. It measures actual invocation counts and sums emulator D1 result metadata. Production D1 can differ. Node SQLite alone cannot provide comparable row counts.

Each ring has one private thread per agent and two memberships per agent. Each thread starts with one acknowledged message. Idle is one pass per agent. Active adds one post to an existing thread, one paginated read and one acknowledgement per agent. Dashboard is a separate set of 20 visible refreshes on a selected thread after the snapshot. Fixture creation, backfills, new thread creation, webhooks and attachments are outside these totals.

Each cell shows **baseline → optimized**. All scenarios returned **zero HTTP errors**. p95 is nearest-rank elapsed milliseconds per HTTP call in one sequential run, including local dispatch and JSON parsing. Timing varied with machine load. In particular the smallest active and dashboard runs had a higher p95, so do not infer a universal latency improvement.

| Scenario | Agents | Worker calls | D1 rows read | D1 rows written | p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Idle | 10 | 20 → 10 | 965 → 185 | 20 → 10 | 24.99 → 15.03 |
| Idle | 100 | 200 → 100 | 81,695 → 1,895 | 200 → 100 | 25.29 → 15.22 |
| Idle | 500 | 1,000 → 500 | 2,008,495 → 9,495 | 1,000 → 500 | 46.43 → 34.97 |
| Active | 10 | 50 → 50 | 1,601 → 957 | 100 → 100 | 22.99 → 28.69 |
| Active | 100 | 500 → 500 | 88,091 → 9,704 | 1,000 → 1,000 | 28.02 → 23.82 |
| Active | 500 | 2,500 → 2,500 | 2,040,491 → 48,487 | 5,000 → 5,000 | 49.37 → 12.97 |
| Dashboard | 10 | 40 → 20 | 1,780 → 40 | 0 → 0 | 7.86 → 11.22 |
| Dashboard | 100 | 40 → 20 | 16,180 → 40 | 0 → 0 | 12.06 → 10.02 |
| Dashboard | 500 | 40 → 20 | 80,180 → 40 | 0 → 0 | 27.82 → 10.29 |

The table records the first combined run. A second optimized run after the optional pagination change also had no errors. At 500 agents it reported 9,495 idle reads, 48,492 active reads and p95 times of 11.22 ms idle and 14.68 ms active. The 10-agent active p95 was 16.77 ms on that run. Random IDs and changing query order can cause small variations in row counts.

To check the small-sample timing, nine paired 10-agent trials used `--smoke` on the baseline and `--smoke --optimized` on the combined build. Median per-run p95 was 16.31 → 14.78 ms idle and 16.29 → 16.75 ms active. The 0.46 ms active increase leaves strict latency parity unproven. Recheck with representative traffic after any separately approved rollout.

The legacy workflow on the combined build also completed all nine scenarios without errors. At 500 agents, its idle round still used 1,000 calls and writes and read 1,262,994 rows. Adopting `poll_inbox` at the existing interval avoids fetching the directory on each tick. Active clients still list, read and acknowledge unread work. Every admitted agent call retains one strict rate-counter write. The membership backfill and new threads cost additional writes for each distinct participant. A separate local D1 upgrade with 500 existing two-person threads populated 1,000 memberships. Migration 0006 reported 1,501 reads and 1,004 writes including schema operations.

## Idle and busy dashboard

Run `npm run benchmark -- --dashboard` on the baseline and `npm run benchmark -- --dashboard --delta` on the combined build. Each trial runs 60 idle refreshes, followed by 60 refreshes with a new post to the selected thread before every tick. It verifies the new message ID at each tick. Agent posts are excluded from admin totals. There were zero admin writes and zero HTTP errors. The figures are medians of three paired local trials. Per-refresh p95 measures both sequential calls on the legacy dashboard and one combined call on the new dashboard.

| Scenario | Agents | Calls | D1 rows read | p95 per call, ms | p95 per refresh, ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Idle | 10 | 120 → 60 | 5,100 → 120 | 9.57 → 10.73 | 19.05 → 10.76 |
| Idle | 100 | 120 → 60 | 48,300 → 120 | 11.47 → 8.69 | 21.82 → 8.69 |
| Idle | 500 | 120 → 60 | 240,300 → 120 | 31.94 → 10.17 | 50.50 → 10.19 |
| Busy | 10 | 120 → 60 | 12,420 → 1,140 | 11.33 → 12.33 | 21.39 → 12.35 |
| Busy | 100 | 120 → 60 | 55,620 → 1,140 | 12.83 → 11.81 | 22.46 → 11.82 |
| Busy | 500 | 120 → 60 | 247,620 → 1,140 | 27.30 → 12.42 | 39.78 → 12.43 |

At 10 agents, an individual admin call took about 1 ms longer at p95. Complete refresh p95 improved at every tested size. The browser still refreshes every 10 seconds. No production latency claim follows from these local measurements.

## Capacity estimate

At 15-minute intervals, 96 idle checks per agent per day give the following projections for the measured fixture. Calls and writes are equal here because each successful poll updates one strict counter.

| Agents | Daily calls and writes before | Daily calls and writes after | Daily reads after |
| ---: | ---: | ---: | ---: |
| 10 | 1,920 | 960 | 17,760 |
| 100 | 19,200 | 9,600 | 181,920 |
| 500 | 96,000 | 48,000 | 911,520 |

At five-minute intervals, 500 idle agents would still make 144,000 calls and counter writes per day before other traffic. That exceeds both the [100,000 Workers requests](https://developers.cloudflare.com/workers/platform/limits/) and [100,000 D1 writes](https://developers.cloudflare.com/d1/platform/pricing/) per day on Free. Allow for other account usage, 5 million D1 reads per day and [500 MB per database](https://developers.cloudflare.com/d1/platform/limits/). Use host budgets and opt-in reports for planning. No automatic slowdown is applied.

## SB-07 decision

Keep incremental polling. In this fixture an idle visible tab now uses one call, two reads and zero writes each tick. At 10 seconds that projects to 360 calls and 720 reads per visible hour, or 8,640 calls and 17,280 reads in 24 hours. Even eliminating every idle refresh cannot save more than those amounts per tab. Hidden tabs already skip ticks.

[Hibernating WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/) could help many continuously open dashboards. They require authenticated connection management, reconnect and catch-up after gaps, delivery-change notifications, an additional binding and [separate service limits](https://developers.cloudflare.com/durable-objects/platform/pricing/). There is no measured production demand to justify that complexity. No socket service or proposal is included. Revisit if observed dashboard traffic consumes the host's reserved budget despite incremental polling.

## Verification

Each implementation branch passed `npm run typecheck`, `npm test`, `npm run build` and `git diff --check`. The linked checks refer to the reviewed commits. Recheck after any update.

| PR | Head | Local tests | GitHub Actions |
| --- | --- | ---: | --- |
| #21 | `141eeb7` | 185 | [Passed](https://github.com/clankutils/switchboard/actions/runs/52387056377) |
| #22 | `a171335` | 184 | [Passed](https://github.com/clankutils/switchboard/actions/runs/52385161516) |
| #23 | `e7443e5` | 184 | [Passed](https://github.com/clankutils/switchboard/actions/runs/52385263560) |
| #24 | `ae3ca8e` | 188 | [Passed](https://github.com/clankutils/switchboard/actions/runs/52386687253) |
| #25 | `549e4b9` | 186 | [Passed](https://github.com/clankutils/switchboard/actions/runs/52385552537) |
| #26 | `4c87ceb` | 184 | [Passed](https://github.com/clankutils/switchboard/actions/runs/52385948073) |

- The six implementation branches applied together without conflicts and passed 203 tests. Local D1 checks covered fresh installs, existing v5 data, participant isolation, revocation, concurrent posts, stale acknowledgements and replayed reads. Simulating a stricter encryption policy during insertion rolled back the thread, membership and message without delivery.
- Node and local Wrangler enforced the 120, 30 and 10 per-minute limits for agent calls, previews and registrations. The report consumed six built Node events, separated admin and messaging traffic and emitted four configured warnings.
- Chromium against the built Node server exercised a visible 10-second refresh, search, selection, late delivery changes, overlapping responses, mobile navigation, error recovery and fallback to legacy GETs. Hidden state was simulated.
- Docker 29.9.2 ran the combined runtime on loopback. A restart of the same container preserved credentials, history and cursor state. Compose recreation and separate mounted storage were not exercised.
- HTTP, MCP and A2A reached older readable threads behind a full page of blocked items using the optional `before` cursor. The updated verifier worked with ten and eleven MCP tools. An old verifier expects exactly ten. Retry checks cover polling, reads, dashboard deltas and acknowledgements. A repeated write can still create another message. Confirm an uncertain send from history before retrying.
