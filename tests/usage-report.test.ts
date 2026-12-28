import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

const item = {
  event: "switchboard_usage",
  day: "2026-01-02",
  endpoint: "POST /api/poll_inbox",
  status: 200,
  requests: 1,
  statements: 3,
  unmetered: 0,
  rows_read: 10,
  rows_written: 1,
};
function report(input: unknown[], budgets = "{}") {
  return spawnSync(
    process.execPath,
    ["--import", "tsx", "scripts/usage-report.ts"],
    {
      env: { ...process.env, SWITCHBOARD_BUDGETS: budgets },
      encoding: "utf8",
      input: input.map((v) => JSON.stringify(v)).join("\n"),
    },
  );
}
const lines = (data: string) =>
  data
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));

it("reports observed UTC totals and alerts once per crossed threshold", () => {
  const admin = {
    ...item,
    endpoint: "POST /api/admin/threads/refresh",
    rows_written: 0,
  };
  const extra = { ...item, requests: 0, rows_read: 2 };
  const other = {
    ...item,
    endpoint: "GET /join/:code",
    unmetered: 3,
    rows_read: 0,
    rows_written: 0,
  };
  const result = report(
    [item, admin, extra, admin, other, { ...item, day: "2026-01-03" }, item],
    JSON.stringify({ requests: 4, admin_rows_read: 20, warn_percent: 50 }),
  );
  expect(result.status).toBe(0);
  expect(lines(result.stdout)).toMatchObject([
    {
      day: item.day,
      observed: {
        all: { requests: 5, rows_read: 42, rows_written: 3, unmetered: 3 },
        messaging: { requests: 2, rows_read: 22, rows_written: 3 },
        admin: { requests: 2, rows_read: 20, rows_written: 0 },
        other: { requests: 1, unmetered: 3 },
      },
    },
    { day: "2026-01-03", observed: { all: { requests: 1 } } },
  ]);
  expect(lines(result.stderr)).toMatchObject([
    { metric: "requests", percent: 50 },
    { metric: "admin_rows_read", percent: 50 },
    { metric: "admin_rows_read", percent: 100 },
    { metric: "requests", percent: 100 },
  ]);
});

it("keeps alerts opt-in and does not echo malformed input, route strings or configuration", () => {
  const result = report([{ ...item, endpoint: "private-route" }]);
  expect(result.stderr).toBe("");
  expect(result.stdout).not.toContain("private");
  const invalid = report([{ ...item, day: "bad", extra: "private-input" }]);
  expect(invalid.status).toBe(1);
  expect(invalid.stderr).toContain("skipped");
  expect(invalid.stderr).not.toContain("private");
  const bad = report(
    [item],
    JSON.stringify({ warn_percent: 0, private: "private-budget" }),
  );
  expect(bad.status).toBe(1);
  expect(bad.stderr).not.toContain("private");
});

it("handles missing SQLite row metrics and one alert at a 100 percent threshold", () => {
  const result = report(
    [{ ...item, unmetered: 3, rows_read: 0, rows_written: 0 }],
    JSON.stringify({
      warn_percent: 100,
      requests: 1,
      rows_read: 1,
      rows_written: 1,
    }),
  );
  expect(lines(result.stdout)[0].observed.all.unmetered).toBe(3);
  expect(lines(result.stderr)).toEqual([
    expect.objectContaining({ metric: "requests", percent: 100 }),
  ]);
});
