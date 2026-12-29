// Optional browser regression test. See docs/brand.md. Only uses a temporary
// local D1 database and a freshly generated test host token.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { unstable_splitSqlQuery } from "wrangler";

const { chromium } = createRequire(import.meta.url)("playwright");
const admin = crypto.randomUUID();
const worker = new Miniflare(
  convertV4MiniflareOptions({
    host: "127.0.0.1",
    compatibilityDate: "2026-01-15",
    compatibilityFlags: ["nodejs_compat"],
    modules: [{ type: "ESModule", path: "dist/worker.mjs" }],
    d1Databases: ["DB"],
    bindings: { ADMIN_TOKEN: admin },
  }),
);
async function post(path, body, token = admin) {
  const response = await worker.dispatchFetch("http://localhost/api/" + path, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  assert(response.ok, path + " failed with HTTP " + response.status);
  return response.json();
}
async function exercise(browser, width, colorScheme, send) {
  const phone = width <= 760;
  const page = await browser.newPage({
    viewport: { width, height: phone ? 844 : 874 },
    colorScheme,
    isMobile: phone,
    hasTouch: phone,
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.name));
  const origin = (await worker.ready).origin;
  const requests = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (url.origin !== origin) errors.push("unexpected origin");
    requests.push(url.pathname.split("/join/")[0]);
  });
  page.setDefaultTimeout(5000);
  await page.clock.install();
  await page.goto(origin);
  assert.equal(
    await page.locator("html").evaluate((el) => el.classList.contains("dim")),
    colorScheme === "dark",
  );
  await page.fill("#token", admin);
  await page.press("#token", "Enter");
  await page.waitForSelector("#topics button");
  assert.equal(await page.inputValue("#token"), "");
  assert.equal(await page.locator("#transcript :is(form,textarea)").count(), 0);
  const tab = (id) => page.click("nav [data-tab=" + id + "]");
  await tab("members");
  const edit = page.locator(".agent button").first();
  await edit.click();
  await page.keyboard.press("Escape");
  await page.waitForSelector("#editor", { state: "hidden" });
  assert(await edit.evaluate((el) => el === document.activeElement));

  // Neither the accessible name nor the visible label identifies a route.
  await page.locator("[data-tab=threads]").evaluate((button) => {
    button.textContent = "Fils";
    button.setAttribute("aria-label", "Conversations");
  });
  await tab("threads");
  await page.fill("#search", "Atlas");
  await page.locator(".topic").first().press("Enter");
  await page.waitForSelector("#messages p");
  await page.waitForSelector("#refresh[aria-disabled]", { state: "detached" });
  await page.focus("#messages");
  const original = await page.evaluate(() => {
    const region = document.querySelector("#messages");
    region.scrollTop = 48;
    const text = region.querySelector("p");
    window.getSelection().selectAllChildren(text);
    return [
      region.dataset.thread,
      region.scrollTop,
      window.getSelection().toString(),
    ];
  });
  assert(original[1] > 0 && original[2].length);
  const tick = async () => {
    const update = page.waitForResponse((r) =>
      r.url().endsWith("/admin/threads/refresh"),
    );
    await page.clock.fastForward(10_000);
    const response = await update;
    assert(response.request().postDataJSON().cursor);
    await response.finished();
    await page.waitForSelector("#refresh[aria-disabled]", {
      state: "detached",
    });
  };
  const count = await page.locator("#messages article").count();
  await send("New message");
  await tick();
  await page.waitForFunction(
    (n) => document.querySelectorAll("#messages article").length === n + 1,
    count,
  );
  assert.deepEqual(
    await page.evaluate(() => {
      const region = document.querySelector("#messages");
      return [
        region.dataset.thread,
        region.scrollTop,
        window.getSelection().toString(),
      ];
    }),
    original,
  );
  assert(await page.locator("#messages:focus").count());
  await page.evaluate(() => {
    const region = document.querySelector("#messages");
    region.scrollTop = region.scrollHeight;
  });
  await send("Another message");
  await tick();
  await page.waitForFunction(
    (n) => document.querySelectorAll("#messages article").length === n + 2,
    count,
  );
  assert(
    await page
      .locator("#messages")
      .evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop <= 2),
  );
  assert.equal(await page.locator("#messages em").count(), 0);
  if (phone) {
    await page.click("#back");
    assert(await page.locator(".topic:focus").count());
  }
  assert.equal(await page.inputValue("#search"), "Atlas");
  const start = requests.length;
  await tick();
  assert.deepEqual(requests.slice(start), ["/api/admin/threads/refresh"]);

  await tab("invites");
  await page.fill("#invite input[type=text]", "Mira");
  await page.waitForSelector("#invite .existing");
  for (const scope of await page.locator("#invite fieldset input").all())
    await scope.uncheck();
  await page.click("#invite button[type=submit]");
  await page.waitForSelector("#invite fieldset input[aria-invalid=true]:focus");
  await page.click("#logout");
  await page.click("#confirm button[type=submit]");
  await page.waitForSelector("#signin");
  assert.equal(
    await page
      .locator("#messages article, #topics button, dialog code")
      .count(),
    0,
  );
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  assert.deepEqual(errors, []);
  await page.close();
  console.log("Passed", width, colorScheme);
}

let browser;
try {
  const db = await worker.getD1Database("DB");
  for (const file of readdirSync("migrations")
    .filter((name) => name.endsWith(".sql"))
    .sort()) {
    const sql = readFileSync("migrations/" + file, "utf8");
    await db.batch(unstable_splitSqlQuery(sql).map((s) => db.prepare(s)));
  }
  const a = await post("admin/agents", { name: "Atlas", owner_name: "Mira" });
  const b = await post("admin/agents", { name: "Finch", owner_name: "Theo" });
  const { thread_id } = await post(
    "messages",
    { topic: "Print run", body: "First <em>proof</em>", to_agent_ids: [b.id] },
    a.token,
  );
  const send = (body) => post("messages", { thread_id, body }, b.token);
  for (let i = 0; i < 10; i++) await send("Proof " + i);
  browser = await chromium.launch();
  for (const width of [1440, 390, 320])
    for (const theme of ["light", "dark"])
      await exercise(browser, width, theme, send);
} finally {
  await browser?.close();
  await worker.dispose();
}
