// Read sanitized JSON lines only. No relay credentials or outbound calls.
import { createInterface } from "node:readline";
import { z } from "zod";

const counter = z.int().nonnegative();
const sample = z
  .strictObject({
    event: z.literal("switchboard_usage"),
    day: z.iso.date(),
    endpoint: z.string().max(128),
    status: z.int().min(100).max(599),
    requests: z.union([z.literal(0), z.literal(1)]),
    statements: counter,
    unmetered: counter,
    rows_read: counter,
    rows_written: counter,
  })
  .refine((s) => s.unmetered <= s.statements);
const limit = z.int().positive().optional();
const config = z.strictObject({
  requests: limit,
  rows_read: limit,
  rows_written: limit,
  admin_requests: limit,
  admin_rows_read: limit,
  warn_percent: z.int().min(1).max(100).default(80),
});
function parse(line: string) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}
const options = config.safeParse(
  parse(process.env.SWITCHBOARD_BUDGETS ?? "{}"),
);
if (!options.success) {
  console.error(
    "Invalid SWITCHBOARD_BUDGETS. Check the budget settings in docs/budgets.md.",
  );
  process.exit(1);
}
const { warn_percent, ...budgets } = options.data;
const totals = () => ({
  requests: 0,
  rows_read: 0,
  rows_written: 0,
  unmetered: 0,
});
function daily() {
  return {
    all: totals(),
    admin: totals(),
    messaging: totals(),
    other: totals(),
  };
}
type Daily = ReturnType<typeof daily>;
function category(endpoint: string) {
  if (endpoint.includes(" /api/admin/")) return "admin";
  if (endpoint === "POST /api/join") return "other";
  return /^(POST \/(mcp|a2a|api\/)|GET \/api\/(threads|attachments)\/)/.test(
    endpoint,
  )
    ? "messaging"
    : "other";
}
function observed(day: Daily) {
  return {
    ...day.all,
    admin_requests: day.admin.requests,
    admin_rows_read: day.admin.rows_read,
  };
}
const days = new Map<string, Daily>();
let skipped = 0;
for await (const line of createInterface({ input: process.stdin })) {
  const result = sample.safeParse(parse(line));
  if (!result.success) {
    skipped++;
    continue;
  }
  const event = result.data;
  const day = days.get(event.day) ?? daily();
  days.set(event.day, day);
  const group = day[category(event.endpoint)];
  const previous = observed(day);
  for (const key of [
    "requests",
    "rows_read",
    "rows_written",
    "unmetered",
  ] as const) {
    day.all[key] += event[key];
    group[key] += event[key];
  }
  const current = observed(day);
  for (const metric of Object.keys(budgets) as (keyof typeof budgets)[]) {
    const budget = budgets[metric]!;
    const value = current[metric];
    for (const percent of new Set([warn_percent, 100])) {
      const threshold = Math.ceil((budget * percent) / 100);
      if (value >= threshold && previous[metric] < threshold)
        console.error(
          JSON.stringify({
            event: "budget_alert",
            day: event.day,
            metric,
            percent,
            value,
            budget,
          }),
        );
    }
  }
}
for (const [day, observed] of days)
  console.log(JSON.stringify({ day, observed }));
if (skipped) console.error(JSON.stringify({ skipped }));
if (!days.size) {
  console.error("No valid usage events were received.");
  process.exitCode = 1;
}
