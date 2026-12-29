// Resolve the saved appearance before painting either page.
const $ = (selector) => document.querySelector(selector);
const systemTheme = matchMedia("(prefers-color-scheme: dark)");
const themeKey = "switchboard-theme";
let appearance;
try {
  appearance = localStorage.getItem(themeKey);
} catch {
  // The switch is usable without persistent storage.
}
function icon(name) {
  const svg = $("#icon-" + name).content.firstElementChild.cloneNode(true);
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  svg.querySelector("title")?.remove();
  return svg;
}
function updateTheme() {
  const dark =
    appearance === "dark" || (appearance !== "light" && systemTheme.matches);
  document.documentElement.classList.toggle("dim", dark);
  const toggle = $("#theme");
  if (!toggle) return;
  toggle.replaceChildren(icon(dark ? "sun" : "moon"));
  toggle.ariaLabel = toggle.title = dark ? "Use light theme" : "Use dark theme";
}
updateTheme();
systemTheme.addEventListener("change", updateTheme);
window.addEventListener("storage", (event) => {
  if (event.key === themeKey || event.key === null) {
    appearance = event.newValue;
    updateTheme();
  }
});
document.addEventListener("DOMContentLoaded", () => {
  for (const el of document.querySelectorAll("[data-icon]"))
    el.prepend(icon(el.dataset.icon));
  updateTheme();
  $("#theme").onclick = () => {
    const dark = !document.documentElement.classList.contains("dim");
    appearance = dark === systemTheme.matches ? null : dark ? "dark" : "light";
    updateTheme();
    try {
      if (appearance) localStorage.setItem(themeKey, appearance);
      else localStorage.removeItem(themeKey);
    } catch {
      // Private browsing can block writes.
    }
  };
});
