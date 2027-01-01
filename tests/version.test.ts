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
  repo: "clankutils/switchboard",
};
const latest = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function pkt(payload: string) {
  return (payload.length + 4).toString(16).padStart(4, "0") + payload;
}

function advertisement(
  refs: Array<{ sha: string; name: string }>,
  capabilities = "multi_ack side-band-64k",
) {
  let body = pkt("# service=git-upload-pack\n") + "0000";
  refs.forEach((ref, index) => {
    const suffix = index === 0 ? "\0" + capabilities + "\n" : "\n";
    body += pkt(ref.sha + " " + ref.name + suffix);
  });
  return body + "0000";
}

function github(
  sha: string,
  status = 200,
  refs: Array<{ sha: string; name: string }> = [
    { sha, name: "HEAD" },
    { sha, name: "refs/heads/main" },
  ],
) {
  return vi.fn(async () =>
    new Response(advertisement(refs), {
      status,
      headers: {
        "Content-Type": "application/x-git-upload-pack-advertisement",
      },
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
    repo: "clankutils/switchboard",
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
    "https://github.com/clankutils/switchboard.git/info/refs?service=git-upload-pack",
    expect.objectContaining({
      redirect: "manual",
      headers: { "User-Agent": "switchboard-update-check" },
    }),
  );
  expect(result).toMatchObject({
    ...local,
    latest_commit: local.commit,
    update_available: false,
    compare_url:
      "https://github.com/clankutils/switchboard/compare/" +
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
      "https://github.com/clankutils/switchboard/compare/" +
      local.commit +
      "..." +
      latest,
  });
});

it("reads refs/heads/main from the first ref with capabilities", async () => {
  const result = await versionPayload(
    "1",
    local,
    github(latest, 200, [{ sha: latest, name: "refs/heads/main" }]),
  );
  expect(result.latest_commit).toBe(latest);
  expect(result.update_available).toBe(true);
});

it("reads a plain refs/heads/main pkt-line after other refs", async () => {
  const result = await versionPayload(
    "1",
    local,
    github(latest, 200, [
      { sha: local.commit, name: "HEAD" },
      { sha: latest, name: "refs/heads/main" },
    ]),
  );
  expect(result.latest_commit).toBe(latest);
});

it("ignores refs that only share the main prefix", async () => {
  const decoy = "dddddddddddddddddddddddddddddddddddddddd";
  const matched = await versionPayload(
    "1",
    local,
    github(latest, 200, [
      { sha: decoy, name: "refs/heads/main-2" },
      { sha: decoy, name: "refs/heads/main-backup" },
      { sha: latest, name: "refs/heads/main" },
      { sha: decoy, name: "refs/tags/main" },
    ]),
  );
  expect(matched.latest_commit).toBe(latest);

  const missing = await versionPayload(
    "1",
    local,
    github(latest, 200, [
      { sha: decoy, name: "refs/heads/main-2" },
      { sha: decoy, name: "refs/tags/v1" },
    ]),
  );
  expect(missing).toMatchObject({
    update_available: null,
    check_error: "GitHub response missing commit",
  });
  expect(missing).not.toHaveProperty("latest_commit");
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

  const malformed = await versionPayload(
    "1",
    local,
    vi.fn(async () => new Response("not a git advertisement", { status: 200 })),
  );
  expect(malformed).toMatchObject({
    update_available: null,
    check_error: "GitHub response missing commit",
  });
  expect(malformed).not.toHaveProperty("latest_commit");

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
