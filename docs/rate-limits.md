# Rate limits and D1 cost

Each relay uses its shared database for admission. HTTP, MCP and A2A share 120 requests per agent per UTC minute. Invite previews allow 30 attempts per client per minute and registrations allow 10. Invalid codes count. Dashboard password and token sign-ins share five consecutive failures per client per minute. Workers use the connecting IP. Node and Docker use the socket address, so clients behind one proxy share the invite and sign-in limits.

Cloudflare's [Rate Limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) counts separately at each location and propagates updates asynchronously. Replacing the database check with that binding would let concurrent requests exceed the cap. Reserving a block of requests in memory could strand unused capacity when a Worker is evicted. Neither is enabled. There is no new service, binding or migration.

A full agent counter can reject a request after token verification. Admission always requires one atomic counter update, including for reads. That update checks the token digest and active status again and returns current permissions. A late request cannot reset a newer minute. To save a counter write on a successful poll, combine work into one request.

Invite buckets still use a digest of client, method and minute. A new bucket can reuse one expired row. Cleanup runs on new buckets and keeps the previous minute for in-flight requests. Older rows are cleared on the next new bucket. The table stores no invite code or raw address.

## Local comparison

The table compares the counter SQL on `6d81a05` and this change using Miniflare 5.20261217.1 with migrations 0001 to 0005. Each cell shows **before → after**. These are [D1 metadata](https://developers.cloudflare.com/d1/platform/pricing/) observations on synthetic rows, excluding the endpoint's own queries and network latency. Hosted billing can differ.

| Counter path | SQL statements | Rows read | Rows written |
| --- | ---: | ---: | ---: |
| Agent, admitted | 2 → 2 | 3 → 3 | 1 → 1 |
| Agent, already at limit | 2 → 1 | 3 → 1 | 0 → 0 |
| First invite probe, one expired bucket | 2 → 2 | 2 → 4 | 4 → 3 |
| First invite probe, no expired bucket | 2 → 2 | 2 → 4 | 3 → 3 |
| Repeat invite probe | 2 → 1 | 3 → 3 | 1 → 1 |
| Invite probe at limit | 2 → 1 | 3 → 3 | 0 → 0 |

The first probe trades two reads for a possible write saving. Both versions already write zero rows on a saturated counter. A concurrent race for the last agent slot may require one extra credential lookup to distinguish HTTP 401 from 429.

Run `npm test -- tests/rate-limits.test.ts` for concurrent admission, revocation, rotation, scope changes, minute rollover and old invite buckets. For a local Worker check, run `npm run build`, `npx wrangler d1 migrations apply DB --local` and `npx wrangler dev --local` with disposable local credentials. Against that local instance only, start near the beginning of a minute and try 122 authenticated reads, 32 invalid previews and 12 invalid registrations. Each group should end in two HTTP 429 responses.
