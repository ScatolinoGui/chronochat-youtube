# Contributing to ChronoChat for YouTube

Thank you for considering contributing to **ChronoChat for YouTube**! Because the project uses **zero build tools** (pure HTML, CSS, and ES6+ JavaScript on Manifest V3), anyone can inspect, edit, and test changes within seconds.

---

## Ground Rules

Before writing code, please read [`AGENTS.md`](AGENTS.md) for the project's mandatory engineering standards:

1. **Zero Build Step:** Do not introduce `webpack`, `vite`, `typescript`, or runtime `npm` dependencies. The repo root must remain directly loadable via **Load Unpacked**.
2. **Strict XSS Prevention:** Never use `innerHTML`, `outerHTML`, `insertAdjacentHTML`, or `document.write` anywhere in `src/`. Render all user text via `textContent` / `createTextNode` and build DOM nodes with `document.createElement` / `document.createElementNS`.
3. **MV3 CSP Compliance:** Never add inline `<script>` tags, inline event attributes (`onclick="..."`), `eval()`, or `new Function()`.
4. **Shadow DOM Isolation:** Any UI injected into YouTube's player or comment box must live inside an isolated Shadow DOM or strictly scoped `chronochat-*` classes.
5. **SPA Lifecycle Hygiene:** Respect `AbortController` and clean up all timers, observers, and DOM nodes on `yt-navigate-finish` / `destroy()`.
6. **Observability:** Route all debug logs through `logger` from `src/shared/defaults.js` gated by `debugMode`.

---

## Local Development Workflow

1. Fork and clone the repository:
   ```bash
   git clone https://github.com/ScatolinoGui/chronochat-youtube.git
   ```
2. Open `chrome://extensions` (or `brave://extensions` / `edge://extensions`), enable **Developer mode**, and click **Load unpacked** pointing to the repository root.
3. Make your edits in `src/`.
4. Click **Reload** on the extension card in `chrome://extensions` and refresh your YouTube watch tab.
5. Enable **Debug Mode (Console F12)** in the popup or options page to inspect `[ChronoChat:*]` logs.
6. Verify syntax across all modules (if Node.js is installed):
   ```bash
   node --check src/content/main.js
   ```

---

## Reporting Bugs

Please open a [Bug Report](.github/ISSUE_TEMPLATE/bug_report.md) and include:
- Browser name & version (e.g., Brave 1.x, Chrome 13x, Edge 13x).
- Whether Brave Shields / third-party adblockers are active.
- Example YouTube video URL (or video length / comment count).
- Console logs captured with **Debug Mode** enabled (`[ChronoChat:*]`).

---

## Suggesting Features & Submitting Pull Requests

1. Open a [Feature Request](.github/ISSUE_TEMPLATE/feature_request.md) to discuss major architectural changes first.
2. Keep PRs focused, modular, and localized to a single feature or bug fix.
3. Update `src/shared/i18n.js` for both `pt-BR` and `en` whenever adding UI strings.
4. Test normal mode, theater mode, fullscreen mode, and YouTube Light/Dark themes before submitting.
