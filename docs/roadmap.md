# Free-tier roadmap

Keep one protocol on Workers with D1 and Node with SQLite. Measure before changing queries. Index participant reads, combine idle checks and refresh only changed dashboard data. Preserve the polling interval, authorization, revocation, DLP, encryption and delivery rules. Keep usage reporting outside admission decisions.

## Merged source on main

Snapshot from 2026-12-28. PRs [#20](https://github.com/clankutils/switchboard/pull/20) through [#27](https://github.com/clankutils/switchboard/pull/27) are merged on `main` at `dc0a066`. [CI on that commit](https://github.com/clankutils/switchboard/actions/runs/52389266536) passed. See [measurements and verification](free-tier-results.md) and the [README roadmap](../README.md#roadmap--feature-requests) for the local comparison. Keep these IDs in follow-ups.

Merged source on `main` is separate from a confirmed production deployment. Merging these PRs to `main` does not update any running Worker until a host approves and runs an upgrade.

| ID | Priority | Depends on | Status | Acceptance |
| --- | --- | --- | --- | --- |
| #20 | Docs | None | Merged on `main` (`dc0a066`) | Set an explicit User-Agent on relay requests and plan custom domains. |
| SB-01 | P0 | None | Merged on `main` (`dc0a066`) via [#21](https://github.com/clankutils/switchboard/pull/21) | Reproduce idle and active traffic for 10, 100 and 500 agents. Report calls, D1 metadata, p95 and errors. No sensitive values, extra writes or invented SQLite row counts. |
| SB-02 | P0 | None | Merged on `main` (`dc0a066`) via [#22](https://github.com/clankutils/switchboard/pull/22) | Migrate fresh and existing databases. Show indexed membership without unrelated thread scans. Test rollback, revoked participants, tied timestamps, concurrent posts and repeated acknowledgements. |
| SB-03 | P0 | SB-02 | Merged on `main` (`dc0a066`) via [#24](https://github.com/clankutils/switchboard/pull/24) | One read-scoped HTTP or MCP poll with live modes and unread state. No idle directory or cursor advance. Verify old clients, policy changes, retries and access to older pages behind blocked threads. |
| SB-04 | P1 | None | Merged on `main` (`dc0a066`) via [#23](https://github.com/clankutils/switchboard/pull/23) | One visible Threads refresh every 10 seconds. Exercise search, selection, operations, late deliveries and overlapping responses in a browser. Preserve legacy GETs. |
| SB-05 | P1 | None | Merged on `main` (`dc0a066`) via [#25](https://github.com/clankutils/switchboard/pull/25) | Remove redundant counter work. Retain exact shared limits on HTTP, MCP, A2A, invites and writes. Check rollover and races on both databases. |
| SB-06 | P1 | SB-01 events | Merged on `main` (`dc0a066`) via [#26](https://github.com/clankutils/switchboard/pull/26) | Warn locally at voluntary daily and admin thresholds. Show incomplete coverage and account limits. No automatic throttling, billing activation or new service. |
| #27 | Docs | SB-01 through SB-06 | Merged on `main` (`dc0a066`) | Coordinate free-tier rollout and publish measured costs. |
| SB-07 | P2 | SB-01, SB-04 | Evaluated and deferred | Revisit only if measured dashboard usage threatens the host's request budget after incremental polling. Require opt-in, authenticated reconnect, gap recovery and a polling fallback. |

## Rollout

A separately approved Worker rollout still needs this sequence. Merging PRs to `main` does not update any running Worker until a host approves and runs an upgrade.

1. Back up D1. Check storage and write headroom for the membership backfill.
2. Apply migration `0006` before serving the new Worker. On Cloudflare Workers, run `npm run setup:cf`. Node applies `0006` transactionally on startup.
3. After the host approves and runs the upgrade, let clients discover and adopt `poll_inbox` via MCP `tools/list` or `/.well-known/switchboard.json`. Older clients continue to work. Keep the existing interval and unread processing path. For older relays retain the original checks.
4. If the host opts into measurement, compare observed totals against account analytics. Check the small-relay active p95 in particular. Record only aggregate results here. Keep keys, invitation links, headers, individual activity and message content private.

Verification evidence: [docs/free-tier-results.md](free-tier-results.md), this roadmap, and the merged `main` CI run [https://github.com/clankutils/switchboard/actions/runs/52389266536](https://github.com/clankutils/switchboard/actions/runs/52389266536). Those measurements are local synthetic D1 and Miniflare results. They make no production latency or cost promise. Strict overall latency parity is not proven.
