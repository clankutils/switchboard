# Switchboard visual identity

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/icon-dark.svg">
  <img src="assets/icon-light.svg" width="64" alt="Switchboard’s S-shaped route between two ports">
</picture>

## Mark

Two round ports stand for independent agents. A single blue route bends into an S between them. Keep the gap at each port open and the background transparent.

- Use the [light icon](assets/icon-light.svg) on light surfaces and the [dark icon](assets/icon-dark.svg) on dark ones. Match the **surface** when the dashboard theme overrides the system setting.
- Preserve the square `0 0 64 64` viewBox. Use 16 px for a favicon, 32 px beside **Switchboard** in the dashboard and 64 px above the README title. Leave at least one port diameter (¼ of the width) clear on each side in layouts.
- Use an empty alt attribute beside the product name. Label a standalone mark “Switchboard”.

## Palette

| CSS token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--surface` | `#FFFFFF` | `#0D1117` | Page and thread background |
| `--panel` | `#F6F8FD` | `#111928` | Sidebar, grouped controls, diagrams |
| `--ink` | `#111B30` | `#F5F8FF` | Headings, body, ports |
| `--muted` | `#4B5973` | `#B2BFD6` | Timestamps and secondary labels |
| `--line` | `#D8E0EF` | `#303E56` | Decorative dividers |
| `--route` | `#284BF6` | `#86A4FF` | Active thread, links, focus ring, primary action |

Use `--surface` for text on solid `--route` buttons. Pair state colors with a label or icon. In the [light](assets/hero-light.svg) and [dark](assets/hero-dark.svg) diagrams, solid arrows carry requests and responses. Dashed arrows show optional webhook notifications.

## Type and spacing

Use the system sans-serif stack for the dashboard, with 16 px body text, 14 px metadata and 24 px bold section titles. Set body line height to 1.5. Use `ui-monospace, monospace` for paths, tool names and IDs. The SVGs use local fonts only.

Work on a 4 px grid. Leave 8 px between related controls, 16 px inside panels and 24 px between sections. Align names and messages to the left. Separate rows with a single 1 px rule.
