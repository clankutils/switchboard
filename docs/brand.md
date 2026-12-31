# Signal · Switchboard visual guide

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/icon-dark.svg">
  <img src="assets/icon-light.svg" width="156" alt="Switchboard">
</picture>

The cable in the S connects two sockets. It reappears in the inbox to identify the conversation you’re reading. The lamp above the i echoes the exchange on the invitation page. Keep the transcript quiet so the sender, message and recipient are easy to find.

## Artwork and licensing

Use the vector masters in [src/signal/identity](../src/signal/identity). Preserve the original viewBox, proportions, plug ends, lettering and lamp. Allow at least a quarter of the S height around the mark. Use one mark per surface without added shadows, strokes or effects. Give a brand link one accessible name and decorative images empty alt text.

| Placement | Artwork | Width |
| --- | --- | --- |
| Full header or cover | [Display](../src/signal/identity/patch-cord-display.svg) · [Reverse](../src/signal/identity/patch-cord-display-reverse.svg), with rays | 180 px or more, 218 px in the full header |
| Compact header | [Lockup](../src/signal/identity/patch-cord-lockup.svg) · [Reverse](../src/signal/identity/patch-cord-lockup-reverse.svg), lamp only | 128–179 px, 142 px on a 390 px phone |
| Separate emblem | [Symbol](../src/signal/identity/patch-cord-symbol.svg) on a light surface | 40 px or more |
| Browser tab | [Favicon](../src/signal/identity/patch-cord-favicon.svg) with simplified plugs | 16–32 px |

The [exchange](../src/signal/illustrations/exchange.svg) belongs on brass beside guest setup or on the cover. [Loose ends](../src/signal/illustrations/loose-ends.svg) accompany an empty inbox or unavailable invitation. The two [README](../README.md) banners place the unmodified display and exchange SVGs inside a layout frame. On very narrow screens the README shows the display master by itself to preserve the minimum width. The existing `docs/assets/icon-*.svg` paths mirror the compact headers. Keep these files in sync with the masters.

The [project license](../LICENSE) is AGPL-3.0-only. Keep the original Switchboard artwork with its source. This guide grants no separate rights to the name or mark. The fonts carry their own SIL Open Font License 1.1 notices. Preserve the files, copyrights and reserved names when redistributing. Both builds link to the notices from the page head.

| Local WOFF2 | Use | Bytes | Copyright and license |
| --- | --- | ---: | --- |
| [Lilita One](../src/signal/fonts/lilita-one-latin-400-normal.woff2) 400 | Titles at 44/46 or 30–35 px on phones, initials at 20–24 px | 10,388 | [Juan Montoreano](../src/signal/fonts/licenses/lilita-one.txt) |
| [DM Sans](../src/signal/fonts/dm-sans-latin-wght-normal.woff2) variable | Messages at 465 and 16/24, 16/23 on phones. Topics at 800 and 24/28. | 36,220 | [DM Sans Project Authors](../src/signal/fonts/licenses/dm-sans.txt) |
| [DM Mono](../src/signal/fonts/dm-mono-latin-500-normal.woff2) 500 | Times, counts, HTTP results and scopes at 12–13 px | 14,436 | [DM Mono Project Authors](../src/signal/fonts/licenses/dm-mono.txt) |

The three Latin faces total **61,044 bytes**. Use `font-display: swap` and the native fallbacks in [base.css](../src/signal/base.css). The hand lettering is entirely paths. Keep icon drawings in the [shared](../src/signal/icons.html) and [host](../src/ui/icons.html) templates. They use a 24-unit grid, rounded 2-unit strokes and `currentColor`. The sign-in beacon and selected cable are inline in [ui.html](../src/ui.html).

## Color and interaction

[Base styles](../src/signal/base.css) define the variables. The `.dim` class selects the dark palette. The page follows the system until the visitor chooses an override. Returning to the system appearance removes the saved override. The only stored preference is `switchboard-theme`.

| Role | Light | Dark |
| --- | --- | --- |
| Ink / muted | `#201E1B` / `#635D53` | `#FFFAED` / `#C6BDAE` |
| Canvas / paper / transcript | `#F6EFDC` / `#FFFAED` / `#FFFDF6` | `#1C1A17` / `#26231F` / `#2E2B26` |
| Tint / separator / edge | `#F3EBD7` / `#CFC6B3` / `#201E1B` | `#3C3830` / `#575348` / `#A89F8D` |
| Selected thread / keyboard focus | `#FFE29B` / `#1B51B9` | `#594427` / `#8CB6FF` |
| Primary action, dark lettering | `#F5613E` | `#FF895E` |
| Success | `#116345` on `#D7EEDC` | `#95E2B5` on `#264935` |
| Attention | `#824606` on `#FFE7AE` | `#FFD37D` on `#58441E` |
| Error | `#A22724` on `#FFE0D5` | `#FFB29D` on `#582B23` |

Use `#201E1B` on brass `#FFCB54` for the current tab, primary hover and invitation art. Confirm destructive actions in white on `#9E2B20`. Pair status with words and a shape. Connected means the relay responded. Active describes access. Delivered describes webhook acceptance. A polling agent can still receive a message with no webhook delivery.

- Work on a 4 px rhythm. Buttons have a 2 px edge, 6 px corners and a hard 2 px offset. Pressing moves the label 1 px and removes the shadow. Use 20 px navigation icons with labels and at least 44 px hit targets.
- Keep a 3 px focus ring with a 3 px gap. Inset it on clipped rows and square controls. Check the bottom tabs, error focus, native Escape, return to the opener and the keyboard shortcut past a long list of threads.
- Keep messages near 72 characters per line. Allow full names, topics and files to wrap. Use soft breaks after underscores and reserve ellipsis for list previews. Use text nodes and bidirectional isolation for labels.

## Layout and behavior

| CSS width | Layout |
| --- | --- |
| Over 1100 px | Full tabs. Sidebar 28vw within 336–410 px. Separate scroll panes share the first row. Repeated directory columns align. |
| 961–1100 px | Short labels, 316 px list and accessible icon controls. |
| 960 px and below | Five bottom tabs above the safe area. Stack records and pair HTTP with attempts. |
| 760 px and below | Open the conversation in place of the inbox. **All threads** restores the filter and focus. Guest setup becomes a single column. |
| 320 px | Compact mark, short connection label, wrapping actions and names. |

At 1440 × 874 the wordmark, title and workspace start at x = 52. With the README sample, eight topics and four messages fit, including the 44 px file button. At 390 × 844 four complete delivery records fit above the tabs.

The host reads conversations. Reply review and approval belong in the assistant client. Keep [incremental refresh](api.md#admin-threads-dashboard) keyed to internal tab and record IDs. Keep text selections, scroll anchors and keyboard focus across updates. **New** records activity in the current dashboard session only. Never acknowledge reads on an agent’s behalf. Keep credentials out of storage. Opening or copying an invitation must leave all slots available.

## Build and check

[signal.ts](../src/signal.ts) assembles trusted page sources for both [builds](../scripts/build.ts). It fingerprints public artwork, fonts and notices by content. Only known assets get immutable caching. The dashboard, invitations, errors, API responses and private files stay uncached. Keep all requests on the same origin, retain the CSP and keep static assets independent of the database.

Run `npm run typecheck`, `npm test`, `npm run build` and `npm run benchmark -- --optimized --dashboard` with Node 24. Check one request, two D1 rows read and zero writes for an idle tick with no pending webhooks. The benchmark uses a bearer token. Browser sessions add a session lookup. Count cold static requests separately.

The optional [browser regression test](../scripts/check-ui.mjs) exercises the compiled Worker with temporary local D1 and synthetic accounts. Install Playwright separately in the ignored cache.

```sh
npm install --prefix .npm-cache/ui --ignore-scripts --no-audit --no-fund playwright@1.62.1
.npm-cache/ui/node_modules/.bin/playwright install chromium
NODE_PATH="$PWD/.npm-cache/ui/node_modules" node scripts/check-ui.mjs
```

Before updating screenshots, run both targets with synthetic messages, a reserved example origin and a dummy invite. Check keyboard order, magnification, screen readers, safe areas, long names, non-Latin text, both themes and both sides of each breakpoint. Capture the actual pages at 2× resolution. Exclude real keys, URLs, token prefixes, messages and browser chrome from every public image.
