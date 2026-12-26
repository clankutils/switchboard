import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import app from "../src/app";
import { sqlite } from "../src/sqlite";
import { currentBuild, versionPayload, type BuildInfo } from "../src/version";

const local: BuildInfo = {
  version: "1.0.0",
  commit: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  commit_short: "aaaaaaa",
  built_at: "2026-01-01T00:00:00.000Z",
  repo: "tdonadei/switchboard",
};
const latest = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function github(sha: string, status = 200) {
  return vi.fn(async () =>
    new Response(JSON.stringify({ sha }), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

function send(path: string) {
  return app.request(
    path,
    {},
    { DB: sqlite(), ADMIN_TOKEN: "admin-test" },
    {
      waitUntil() {},
      passThroughOnException() {},
      props: {},
    },
  );
}

function buildWith(env: NodeJS.ProcessEnv) {
  execFileSync("./node_modules/.bin/tsx", ["scripts/build.ts"], {
    env: { ...process.env, ...env },
    stdio: "pipe",
  });
  return readFileSync("dist/node.mjs", "utf8");
}

it("stamps SWITCHBOARD_COMMIT into the bundle before consulting git", () => {
  const stamped = "cccccccccccccccccccccccccccccccccccccccc";
  const bundle = buildWith({ SWITCHBOARD_COMMIT: stamped });
  expect(bundle).toContain(stamped);
  expect(bundle).toContain(stamped.slice(0, 7));
});

it("falls back to unknown when commit metadata is unavailable", () => {
  const head = execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  const bundle = buildWith({
    SWITCHBOARD_COMMIT: "",
    GIT_DIR: "/tmp/switchboard-missing-git",
  });
  expect(bundle).not.toContain(head);
});

it("returns baked build metadata without contacting GitHub", async () => {
  const fetchImpl = vi.fn();
  vi.stubGlobal("fetch", fetchImpl);
  const response = await send("/api/version");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(currentBuild());
  expect(currentBuild()).toMatchObject({
    version: expect.any(String),
    commit: expect.any(String),
    commit_short: expect.any(String),
    built_at: expect.any(String),
    repo: "tdonadei/switchboard",
  });
  expect(fetchImpl).not.toHaveBeenCalled();
  const meta = await (await send("/.well-known/switchboard.json")).json();
  expect(meta.version_path).toBe("/api/version");
});

it("reports when the running commit matches main", async () => {
  const fetchImpl = github(local.commit);
  const result = await versionPayload("1", local, fetchImpl);
  expect(fetchImpl).toHaveBeenCalledOnce();
  expect(fetchImpl).toHaveBeenCalledWith(
    "https://api.github.com/repos/tdonadei/switchboard/commits/main",
    expect.objectContaining({ redirect: "manual" }),
  );
  expect(result).toMatchObject({
    ...local,
    latest_commit: local.commit,
    update_available: false,
    compare_url:
      "https://github.com/tdonadei/switchboard/compare/" +
      local.commit +
      "..." +
      local.commit,
  });
  expect(result.checked_at).toEqual(expect.any(String));
  expect(result).not.toHaveProperty("check_error");
});

it("reports when main has a newer commit", async () => {
  const result = await versionPayload("1", local, github(latest));
  expect(result).toMatchObject({
    commit: local.commit,
    latest_commit: latest,
    update_available: true,
    compare_url:
      "https://github.com/tdonadei/switchboard/compare/" +
      local.commit +
      "..." +
      latest,
  });
});

it("treats a matching short commit as up to date", async () => {
  const result = await versionPayload(
    "true",
    { ...local, commit: local.commit_short },
    github(local.commit),
  );
  expect(result.update_available).toBe(false);
});

it("handles an unknown local commit without claiming an update", async () => {
  const unknown = currentBuild();
  expect(unknown.commit).toBe("unknown");
  const fetchImpl = github(latest);
  vi.stubGlobal("fetch", fetchImpl);
  const payload = await versionPayload("1", unknown, fetchImpl);
  expect(payload).toMatchObject({
    commit: "unknown",
    latest_commit: latest,
    update_available: null,
    check_error: "Local commit is unknown",
  });
  expect(payload).not.toHaveProperty("compare_url");
  const response = await send("/api/version?check=1");
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    commit: "unknown",
    latest_commit: latest,
    update_available: null,
    check_error: "Local commit is unknown",
  });
});

it("returns check_error when the GitHub update check fails", async () => {
  const limited = await versionPayload("1", local, github(latest, 403));
  expect(limited).toMatchObject({
    commit: local.commit,
    update_available: null,
    check_error: "GitHub returned 403",
  });
  expect(limited).not.toHaveProperty("latest_commit");

  const network = await versionPayload("1", local, async () => {
    throw new Error("offline");
  });
  expect(network).toMatchObject({
    update_available: null,
    check_error: "Could not reach GitHub",
  });

  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("offline");
    }),
  );
  const response = await send("/api/version?check=1");
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    update_available: null,
    check_error: "Could not reach GitHub",
  });
});
