# Free-tier roadmap

Keep one protocol on Workers with D1 and Node with SQLite. Measure before changing queries. Index participant reads, combine idle checks and refresh only changed dashboard data. Preserve the polling interval, authorization, revocation, DLP, encryption and delivery rules. Keep usage reporting outside admission decisions.

## Review queue

Snapshot from 2026-12-28, based on main `6d81a05`. All six implementation PRs were open for review with passing PR checks. See [measurements and verification](free-tier-results.md) for the comparison. Before picking up a task, check its linked PR and [current work](https://github.com/tdonadei/switchboard/pulls). Keep these IDs in follow-ups. Update the status and evidence here when a PR lands or a new issue appears.

| ID | Priority | Depends on | Branch and review | Acceptance |
| --- | --- | --- | --- | --- |
| SB-01 | P0 | None | [#21](https://github.com/tdonadei/switchboard/pull/21) `perf/measure-usage` | Reproduce idle and active traffic for 10, 100 and 500 agents. Report calls, D1 metadata, p95 and errors. No sensitive values, extra writes or invented SQLite row counts. |
| SB-02 | P0 | None | [#22](https://github.com/tdonadei/switchboard/pull/22) `perf/index-inbox` | Migrate fresh and existing databases. Show indexed membership without unrelated thread scans. Test rollback, revoked participants, tied timestamps, concurrent posts and repeated acknowledgements. |
| SB-03 | P0 | SB-02 | [#24](https://github.com/tdonadei/switchboard/pull/24) `perf/poll-inbox` | One read-scoped HTTP or MCP poll with live modes and unread state. No idle directory or cursor advance. Verify old clients, policy changes, retries and access to older pages behind blocked threads. |
| SB-04 | P1 | None | [#23](https://github.com/tdonadei/switchboard/pull/23) `perf/threads-delta` | One visible Threads refresh every 10 seconds. Exercise search, selection, operations, late deliveries and overlapping responses in a browser. Preserve legacy GETs. |
| SB-05 | P1 | None | [#25](https://github.com/tdonadei/switchboard/pull/25) `perf/strict-counters` | Remove redundant counter work. Retain exact shared limits on HTTP, MCP, A2A, invites and writes. Check rollover and races on both databases. |
| SB-06 | P1 | SB-01 events | [#26](https://github.com/tdonadei/switchboard/pull/26) `feat/usage-budgets` | Warn locally at voluntary daily and admin thresholds. Show incomplete coverage and account limits. No automatic throttling, billing activation or new service. |
| SB-07 | P2 | SB-01, SB-04 | Evaluated, defer sockets | Revisit only if measured dashboard usage threatens the host's request budget after incremental polling. Require opt-in, authenticated reconnect, gap recovery and a polling fallback. |

## Merge and rollout

1. Review #21 for the baseline, then #22 for migration 0006. #24 is stacked on #22. After #22 merges, ensure #24 targets main and the diff contains only polling and pagination changes. Recheck CI before merging #24.
2. #23 and #25 independently target main. #26 also targets main and consumes the event format in #21. These can be reviewed in parallel. No dashboard or rate-counter migration is needed.
3. Before a separately authorized host upgrade, check backup, storage and shared write headroom for the membership backfill. Apply 0006 before serving the new Worker. Older writers keep the membership index current. Node applies it transactionally on startup.
4. After upgrade, use the updated verifier and discover `poll_inbox` via MCP or `/.well-known/switchboard.json`. Switch only when advertised. Keep the existing interval and unread processing path. For older relays retain the original checks. A merged PR alone does not change a running relay.
5. If the host opts into measurement, compare observed totals against account analytics. Check the small-relay active p95 in particular. Record only aggregate results here. Keep keys, invitation links, headers, individual activity and message content private.
