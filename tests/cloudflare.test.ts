import { afterEach, beforeEach, expect, it, vi } from "vitest";
import template from "../wrangler.json";

const files = new Map<string, string>();
const wrangler = vi.fn();
vi.mock("node:child_process", () => ({ execFileSync: wrangler }));
vi.mock("node:fs", () => ({
  existsSync: files.has.bind(files),
  readFileSync: files.get.bind(files),
  writeFileSync: files.set.bind(files),
  renameSync: (from: string, to: string) => {
    files.set(to, files.get(from)!);
    files.delete(from);
  },
  mkdtempSync: () => "temp",
  rmSync: vi.fn(),
}));

const local = "wrangler.local.json";
const pending = "wrangler.pending.json";
const account = "a".repeat(32);
const uuid = crypto.randomUUID();
const binding = { ...template.d1_databases[0], database_id: uuid };
const saved = { ...template, account_id: account, d1_databases: [binding] };
const worker = { bindings: [{ type: "d1", name: "DB", id: uuid }] };
const db = { name: "switchboard", uuid };
const api = vi.fn();
const ok = (result: unknown) => Response.json({ success: true, result });
const missing = (code: number) =>
  Response.json({ success: false, errors: [{ code }] }, { status: 404 });

function remote(script = ok(worker), database = ok(db)) {
  api
    .mockResolvedValueOnce(ok({ id: account }))
    .mockResolvedValueOnce(script)
    .mockResolvedValueOnce(database);
}

async function run(command: "setup" | "deploy") {
  vi.resetModules();
  if (command === "setup") await import("../scripts/setup");
  else await import("../scripts/deploy");
}

beforeEach(() => {
  files.clear();
  files.set("wrangler.json", JSON.stringify(template));
  vi.stubEnv("ADMIN_TOKEN", crypto.randomUUID());
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", account);
  vi.stubEnv("CLOUDFLARE_API_TOKEN", crypto.randomUUID());
  vi.stubEnv("SWITCHBOARD_ADOPT_EXISTING", undefined);
  vi.stubEnv("CLOUDFLARE_ENV", undefined);
  vi.stubEnv("CF_ACCOUNT_ID", undefined);
  vi.stubEnv("WRANGLER_CI_OVERRIDE_NAME", undefined);
  vi.stubGlobal("fetch", api);
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

it("pins a new D1, checks the Worker again before deploying, then reuses the target", async () => {
  remote(missing(10007), missing(7404));
  api.mockResolvedValueOnce(ok(db));
  await run("setup");
  expect(api.mock.calls.map(([url]) => url.split(account)[1])).toEqual([
    "",
    "/workers/scripts/switchboard/settings",
    "/d1/database/switchboard",
    "/d1/database",
  ]);
  expect(api.mock.calls[3][1].method).toBe("POST");
  expect(JSON.parse(files.get(pending)!)).toEqual(saved);
  expect(wrangler.mock.calls[0][1].join(" ")).toBe(
    `d1 migrations apply DB --remote --config ${pending}`,
  );
  wrangler.mockClear();

  remote();
  await expect(run("deploy")).rejects.toThrow(/Worker appeared/);
  expect(wrangler).not.toHaveBeenCalled();

  remote(missing(10090));
  await run("deploy");
  expect(files.has(pending)).toBe(false);
  expect(JSON.parse(files.get(local)!)).toEqual(saved);

  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", undefined);
  remote();
  await run("setup");
  remote();
  await run("deploy");
  expect(wrangler.mock.calls.at(-2)![1].join(" ")).toBe(
    `d1 migrations apply DB --remote --config ${local}`,
  );
  const [, args, { env }] = wrangler.mock.calls.at(-1)!;
  expect(args.slice(0, 3)).toEqual(["deploy", "--config", local]);
  expect(env.CLOUDFLARE_ACCOUNT_ID).toBe(account);
});

it("recovers an interrupted first deployment only after verifying and adopting its Worker", async () => {
  files.set(pending, JSON.stringify(saved));
  remote();
  await expect(run("setup")).rejects.toThrow(/Worker appeared/);
  vi.stubEnv("SWITCHBOARD_ADOPT_EXISTING", "1");
  remote();
  await expect(run("deploy")).rejects.toThrow(/Worker appeared/);
  remote(ok({ bindings: [] }));
  await expect(run("setup")).rejects.toThrow(/Worker DB/);
  expect(wrangler).not.toHaveBeenCalled();
  expect(files.has(local)).toBe(false);
  remote();
  await run("setup");
  expect(files.has(pending)).toBe(false);
  expect(JSON.parse(files.get(local)!)).toEqual(saved);
});

it.each(["D1", "Worker", "both", "legacy config", "legacy D1"])(
  "requires explicit adoption of %s",
  async (resource) => {
    if (resource === "both")
      files.set(
        "wrangler.json",
        JSON.stringify({ ...template, account_id: account }),
      );
    if (resource.startsWith("legacy"))
      files.set(local, JSON.stringify({ ...saved, account_id: undefined }));
    const onlyDb = resource.endsWith("D1");
    remote(
      onlyDb ? missing(10007) : ok(worker),
      resource === "Worker" ? missing(7404) : ok(db),
    );
    await expect(run("setup")).rejects.toThrow(/SWITCHBOARD_ADOPT_EXISTING/);
    expect(wrangler).not.toHaveBeenCalled();
    expect(api).toHaveBeenCalledTimes(3);

    vi.stubEnv("SWITCHBOARD_ADOPT_EXISTING", "1");
    if (resource === "Worker") {
      remote(ok(worker), missing(7404));
      await expect(run("setup")).rejects.toThrow(/Worker DB/);
      expect(wrangler).not.toHaveBeenCalled();
      return;
    }
    remote(onlyDb ? missing(10007) : ok(worker));
    await run("setup");
    expect(files.has(onlyDb ? local : pending)).toBe(false);
    expect(JSON.parse(files.get(onlyDb ? pending : local)!)).toEqual(saved);
  },
);

it.each(["setup", "deploy"] as const)(
  "blocks wrong or unverifiable targets before %s",
  async (command) => {
    files.set(local, JSON.stringify({ ...saved, name: "other" }));
    await expect(run(command)).rejects.toThrow(/Worker/);
    files.set(local, JSON.stringify(saved));
    vi.stubEnv("CLOUDFLARE_ENV", "other");
    await expect(run(command)).rejects.toThrow(/Worker/);
    vi.stubEnv("CLOUDFLARE_ENV", undefined);
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "b".repeat(32));
    await expect(run(command)).rejects.toThrow(/account ID/);
    expect(api).not.toHaveBeenCalled();

    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", account);
    api.mockResolvedValueOnce(ok({ id: "b".repeat(32) }));
    await expect(run(command)).rejects.toThrow(/account ID/);
    remote(ok(worker), ok({ ...db, uuid: crypto.randomUUID() }));
    await expect(run(command)).rejects.toThrow(/D1 database ID/);
    remote(missing(10007));
    await expect(run(command)).rejects.toThrow(/Worker not found/);
    remote(ok({ bindings: [] }));
    await expect(run(command)).rejects.toThrow(/Worker DB/);
    api
      .mockResolvedValueOnce(ok({ id: account }))
      .mockResolvedValueOnce(missing(9999));
    await expect(run(command)).rejects.toThrow(/Cloudflare check failed/);
    expect(wrangler).not.toHaveBeenCalled();
  },
);

it("keeps Wrangler login credentials out of network errors", async () => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", undefined);
  const token = crypto.randomUUID();
  wrangler.mockReturnValueOnce(JSON.stringify({ token }));
  api.mockRejectedValueOnce(Error(token));
  await expect(run("setup")).rejects.toThrow(
    /^Cloudflare check failed for account$/,
  );
  expect(wrangler).toHaveBeenCalledOnce();
});
