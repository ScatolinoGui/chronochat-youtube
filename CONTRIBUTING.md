# Contributing to ChronoChat for YouTube

Thank you for considering contributing to **ChronoChat for YouTube**. Because the project uses **zero build tools** (pure HTML, CSS, and ES6+ JavaScript on Manifest V3), anyone can inspect, edit, and test changes within seconds.

---

## Ground Rules

Before writing code, please read [`AGENTS.md`](AGENTS.md) for the project's mandatory engineering standards:

1. **Zero Build Step:** Do not introduce `webpack`, `vite`, `typescript`, or runtime `npm` dependencies. The repo root must remain directly loadable via **Load Unpacked** (Chromium) or packaged cleanly via `node scripts/pack.mjs` (Chromium and Firefox).
2. **Strict XSS Prevention:** Never use `innerHTML`, `outerHTML`, `insertAdjacentHTML`, or `document.write` anywhere in `src/`. Render all user text via `textContent` / `createTextNode` and build DOM nodes with `document.createElement` / `document.createElementNS`.
3. **MV3 CSP Compliance:** Never add inline `<script>` tags, inline event attributes (`onclick="..."`), `eval()`, or `new Function()`.
4. **Shadow DOM Isolation:** Any UI injected into YouTube's player or comment box must live inside an isolated Shadow DOM or strictly scoped `chronochat-*` classes.
5. **Cross-Browser Compatibility:** Route extension API calls (`storage`, `runtime`, `tabs`, `i18n`) through `src/shared/browser-compat.js` so code runs cleanly on both Chromium (`chrome.*`) and Firefox (`browser.*`).
6. **SPA Lifecycle Hygiene:** Respect `AbortController` and clean up all timers, observers, and DOM nodes on `yt-navigate-finish` / `destroy()`.
7. **Observability:** Route all debug logs through `logger` from `src/shared/defaults.js` gated by `debugMode`.

---

## Local Development Workflow

1. Fork and clone the repository:
   ```bash
   git clone https://github.com/ScatolinoGui/chronochat-youtube.git
   ```
2. **Chromium:** Open `chrome://extensions` (or `brave://extensions` / `edge://extensions`), enable **Developer mode**, and click **Load unpacked** pointing to the repository root.
3. **Firefox:** Run `node scripts/pack.mjs`, open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on...**, and select `dist/chronochat-youtube-v3.0.0-firefox.zip` (generated from `manifest.firefox.json`).
4. Make your edits in `src/`.
5. Reload the extension and refresh your YouTube watch tab.
6. Enable **Debug Mode (Console F12)** in the popup or options page to inspect `[ChronoChat:*]` logs.
7. Verify syntax across modules (if Node.js is installed):
   ```bash
   node --check src/content/main.js
   ```

---

## Reporting Bugs

Please open a [Bug Report](.github/ISSUE_TEMPLATE/bug_report.md) and include:
- Browser name & version (e.g., Brave 1.x, Chrome 13x, Edge 13x, Firefox 140+).
- Whether Brave Shields / third-party adblockers are active.
- Example YouTube video URL (or video length / comment count).
- Console logs captured with **Debug Mode** enabled (`[ChronoChat:*]`).

---

## Suggesting Features & Submitting Pull Requests

1. Open a [Feature Request](.github/ISSUE_TEMPLATE/feature_request.md) to discuss major architectural changes first.
2. Keep PRs focused, modular, and localized to a single feature or bug fix.
3. Update `src/shared/i18n.js` for both `pt-BR` and `en` whenever adding UI strings, using plain text and inline SVG icons from `src/shared/icons.js` (avoid decorative emojis and em/en dashes).
4. Test normal mode, theater mode, fullscreen mode, and YouTube Light/Dark themes on both Chromium and Firefox before submitting.
