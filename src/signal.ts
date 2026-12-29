import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import display from "./signal/identity/patch-cord-display.svg?raw";
import displayReverse from "./signal/identity/patch-cord-display-reverse.svg?raw";
import lockup from "./signal/identity/patch-cord-lockup.svg?raw";
import lockupReverse from "./signal/identity/patch-cord-lockup-reverse.svg?raw";
import favicon from "./signal/identity/patch-cord-favicon.svg?raw";
import exchange from "./signal/illustrations/exchange.svg?raw";
import looseEnds from "./signal/illustrations/loose-ends.svg?raw";
import sans from "./signal/fonts/dm-sans-latin-wght-normal.woff2?inline";
import mono from "./signal/fonts/dm-mono-latin-500-normal.woff2?inline";
import lilita from "./signal/fonts/lilita-one-latin-400-normal.woff2?inline";
import sansLicense from "./signal/fonts/licenses/dm-sans.txt?raw";
import monoLicense from "./signal/fonts/licenses/dm-mono.txt?raw";
import lilitaLicense from "./signal/fonts/licenses/lilita-one.txt?raw";
import base from "./signal/base.css?raw";
import theme from "./signal/theme.js?raw";
import icons from "./signal/icons.html?raw";

// Both single-file builds carry the same closed set of public assets. There is
// no filesystem lookup or database access on a request for a font or drawing.
export const assets = new Map<
  string,
  { body: Uint8Array<ArrayBuffer>; type: string }
>();
function asset(name: string, data: string, type = "image/svg+xml") {
  const body =
    type === "font/woff2"
      ? Buffer.from(data.slice(data.indexOf(",") + 1), "base64")
      : Buffer.from(data);
  const hash = createHash("sha256").update(body).digest("hex").slice(0, 16);
  const file = hash + "-" + name;
  assets.set(file, { body, type });
  return "/assets/" + file;
}

const urls: Record<string, string> = {
  display: asset("patch-cord-display.svg", display),
  displayReverse: asset("patch-cord-display-reverse.svg", displayReverse),
  lockup: asset("patch-cord-lockup.svg", lockup),
  lockupReverse: asset("patch-cord-lockup-reverse.svg", lockupReverse),
  favicon: asset("patch-cord-favicon.svg", favicon),
  exchange: asset("exchange.svg", exchange),
  looseEnds: asset("loose-ends.svg", looseEnds),
  sans: asset("dm-sans.woff2", sans, "font/woff2"),
  mono: asset("dm-mono.woff2", mono, "font/woff2"),
  lilita: asset("lilita-one.woff2", lilita, "font/woff2"),
  licenses: asset(
    "font-licenses.txt",
    [sansLicense, monoLicense, lilitaLicense].join("\n\n"),
    "text/plain; charset=utf-8",
  ),
};

// Resolve only bundled sources, once at module load. The invitation's escaped
// {{fields}} are substituted separately, after this step. Keep the inline CSP.
export function page(
  html: string,
  css: string,
  scripts: string[] = [],
  extraIcons = "",
) {
  const head = `<link rel="icon" type="image/svg+xml" href="${urls.favicon}">
    <link rel="license" href="${urls.licenses}">
    <script>${theme}</script>
    <style>${base}\n${css}</style>`;
  const client = scripts.length
    ? `<script>\n${scripts.join("\n")}\n</script>`
    : "";
  return html
    .replace("<!-- signal -->", () => head)
    .replace("<!-- controls -->", () => icons + extraIcons + client)
    .replace(/__asset_(\w+)__/g, (_, name) => urls[name]);
}
