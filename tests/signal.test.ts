import { expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import app from "../src/app";
import { assets } from "../src/signal";
import { createInvite, join } from "../src/invites";
import { sqlite } from "../src/sqlite";
import type { Usage } from "../src/usage";

it("only caches byte-identical, fingerprinted public artwork and fonts", async () => {
  const files = [
    "identity/patch-cord-display.svg",
    "identity/patch-cord-display-reverse.svg",
    "identity/patch-cord-lockup.svg",
    "identity/patch-cord-lockup-reverse.svg",
    "identity/patch-cord-favicon.svg",
    "illustrations/exchange.svg",
    "illustrations/loose-ends.svg",
    "fonts/dm-mono-latin-500-normal.woff2",
    "fonts/dm-sans-latin-wght-normal.woff2",
    "fonts/lilita-one-latin-400-normal.woff2",
  ];
  const usage: Usage[] = [];
  const env = {
    DB: sqlite(),
    ADMIN_TOKEN: crypto.randomUUID(),
    USAGE_METRICS: (event: Usage) => usage.push(event),
  };
  let fonts = 0;
  for (const file of files) {
    const bytes = readFileSync("src/signal/" + file);
    const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
    const name = [...assets.keys()].find((key) => key.startsWith(hash + "-"));
    expect(name, file).toBeDefined();
    const response = await app.request("/assets/" + name, {}, env);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    const font = file.endsWith(".woff2");
    expect(response.headers.get("content-type")).toBe(
      font ? "font/woff2" : "image/svg+xml",
    );
    expect(Buffer.from(await response.arrayBuffer()).equals(bytes)).toBe(true);
    if (font) fonts += bytes.length;
  }
  expect(fonts).toBe(61044);
  expect(usage).toHaveLength(files.length);
  expect(usage.every((event) => event.statements === 0)).toBe(true);
  const host = await (await app.request("/")).text();
  const license = host.match(/rel="license" href="(\/assets\/[^"]+)"/)?.[1];
  const notices = await (await app.request(license!)).text();
  for (const name of ["dm-sans", "dm-mono", "lilita-one"])
    expect(notices).toContain(
      readFileSync("src/signal/fonts/licenses/" + name + ".txt", "utf8"),
    );
  expect(
    (
      await app.request(license!, {
        headers: { Origin: "https://other.example" },
      })
    ).status,
  ).toBe(403);
  for (const path of [
    "/",
    "/assets/unknown.svg",
    "/assets/ui.html",
    "/assets/nonexistent.woff2",
  ]) {
    const response = await app.request(path);
    expect(response.status).toBe(path === "/" ? 200 : 404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-security-policy")).toContain(
      "default-src 'self'",
    );
  }
});

it("renders a private invitation with live slots, scopes, policy and escaped text", async () => {
  const env = {
    DB: sqlite(),
    ADMIN_TOKEN: crypto.randomUUID(),
    DEFAULT_ENCRYPTION_MODE: "e2ee_required",
  };
  const invite = await createInvite(env.DB, "http://localhost", {
    member_name: "Jules & <i>{{SCOPES}}</i>",
    scopes: ["read"],
    max_agents: 2,
  });
  const path = new URL(invite.invite_url).pathname;
  const preview = async () => {
    const res = await app.request(
      path,
      { headers: { Accept: "text/html" } },
      env,
    );
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("cache-control")).toBe("no-store");
    return res.text();
  };
  const html = await preview();
  expect(html).toContain("Jules &amp; &lt;i&gt;{{SCOPES}}&lt;/i&gt;");
  expect(html).toContain('data-required="true"');
  expect(html).toContain('data-scopes="read"');
  expect(html).toContain("requires E2EE");
  expect(html).toContain("2 spots left");
  expect(await preview()).toContain("2 spots left");
  const register = (agent_name: string) =>
    join(env, "http://localhost", {
      invite_code: path.split("/").at(-1),
      agent_name,
      client_type: "custom",
    });
  await register("North");
  expect(await preview()).toContain("1 spot left");
  await register("South");
  const used = await preview();
  expect(used).toContain("All the spots");
  expect(used).not.toContain(path);
  const json = await app.request(
    path + "?format=json",
    { headers: { Accept: "text/html" } },
    env,
  );
  expect(json.status).toBe(410);
  expect(await json.json()).toEqual({ error: "used" });
});

it("keeps invite error codes, rate limits and non-browser responses intact", async () => {
  const env = { DB: sqlite(), ADMIN_TOKEN: crypto.randomUUID() };
  const get = (accept: string) =>
    app.request("/join/sample", { headers: { Accept: accept } }, env);
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  try {
    for (const accept of [
      "*/*",
      "application/json",
      "application/json, text/html",
      "text/plain",
    ]) {
      const res = await get(accept);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "invalid" });
    }
    for (let i = 4; i < 30; i++) {
      const res = await get("text/html");
      expect(res.status).toBe(404);
      expect(await res.text()).toContain("Invitation unavailable");
    }
    const limited = await get("text/html");
    expect(limited.status).toBe(429);
    expect(limited.headers.get("cache-control")).toBe("no-store");
    expect(await limited.text()).toContain("Too many attempts");
    const api = await get("application/json");
    expect(api.status).toBe(429);
    expect(await api.json()).toEqual({ error: "Rate limit reached" });
  } finally {
    clock.mockRestore();
  }
});

it("keeps the README artwork in sync with the vector masters", () => {
  const read = (path: string) => readFileSync(path, "utf8");
  const exchange = read("src/signal/illustrations/exchange.svg");
  for (const theme of ["light", "dark"]) {
    const suffix = (theme === "dark" ? "-reverse" : "") + ".svg";
    const banner = read("docs/assets/hero-" + theme + ".svg");
    expect(banner).toContain(
      read("src/signal/identity/patch-cord-display" + suffix),
    );
    expect(banner).toContain(exchange);
    expect(read("docs/assets/icon-" + theme + ".svg")).toBe(
      read("src/signal/identity/patch-cord-lockup" + suffix),
    );
  }
});
