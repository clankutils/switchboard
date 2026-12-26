export const repo = "tdonadei/switchboard";
const githubMain =
  "https://api.github.com/repos/" + repo + "/commits/main";
const compareBase = "https://github.com/" + repo + "/compare/";

declare const __SB_VERSION__: string | undefined;
declare const __SB_COMMIT__: string | undefined;
declare const __SB_COMMIT_SHORT__: string | undefined;
declare const __SB_BUILT_AT__: string | undefined;

function stamp(value: string | undefined, fallback: string) {
  return typeof value === "string" && value ? value : fallback;
}

export type BuildInfo = {
  version: string;
  commit: string;
  commit_short: string;
  built_at: string;
  repo: string;
};

export function currentBuild(): BuildInfo {
  const commit = stamp(
    typeof __SB_COMMIT__ === "undefined" ? undefined : __SB_COMMIT__,
    "unknown",
  );
  return {
    version: stamp(
      typeof __SB_VERSION__ === "undefined" ? undefined : __SB_VERSION__,
      "unknown",
    ),
    commit,
    commit_short: stamp(
      typeof __SB_COMMIT_SHORT__ === "undefined"
        ? undefined
        : __SB_COMMIT_SHORT__,
      commit === "unknown" ? "unknown" : commit.slice(0, 7),
    ),
    built_at: stamp(
      typeof __SB_BUILT_AT__ === "undefined" ? undefined : __SB_BUILT_AT__,
      "unknown",
    ),
    repo,
  };
}

export function wantsCheck(value?: string) {
  return value === "1" || value === "true";
}

export type VersionStatus = BuildInfo & {
  checked_at?: string;
  latest_commit?: string;
  update_available?: boolean | null;
  compare_url?: string;
  check_error?: string;
};

function knownCommit(value: string) {
  return /^[0-9a-f]{7,40}$/i.test(value);
}

function sameCommit(local: string, latest: string) {
  const a = local.toLowerCase(),
    b = latest.toLowerCase();
  return a === b || b.startsWith(a) || a.startsWith(b);
}

export async function versionPayload(
  check?: string,
  local: BuildInfo = currentBuild(),
  fetchImpl: typeof fetch = fetch,
): Promise<VersionStatus> {
  if (!wantsCheck(check)) return local;
  const checked_at = new Date().toISOString();
  const checked = { ...local, checked_at };
  try {
    const response = await fetchImpl(githubMain, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "switchboard-update-check",
      },
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok)
      return {
        ...checked,
        update_available: null,
        check_error: "GitHub returned " + response.status,
      };
    const body = (await response.json()) as { sha?: unknown };
    const latest_commit = typeof body.sha === "string" ? body.sha : "";
    if (!knownCommit(latest_commit))
      return {
        ...checked,
        update_available: null,
        check_error: "GitHub response missing commit",
      };
    if (!knownCommit(local.commit))
      return {
        ...checked,
        latest_commit,
        update_available: null,
        check_error: "Local commit is unknown",
      };
    return {
      ...checked,
      latest_commit,
      update_available: !sameCommit(local.commit, latest_commit),
      compare_url: compareBase + local.commit + "..." + latest_commit,
    };
  } catch {
    return {
      ...checked,
      update_available: null,
      check_error: "Could not reach GitHub",
    };
  }
}
