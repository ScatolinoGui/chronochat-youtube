<div align="center">
  <img src="assets/icons/icon128.png" alt="ChronoChat for YouTube Logo" width="96" height="96" />
  <h1>ChronoChat for YouTube</h1>
  <p><strong>Turn long YouTube videos, podcasts, and VODs into a live, searchable, timestamp-synced comment experience.</strong></p>

  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-ff3b5c.svg?style=for-the-badge" alt="License: MIT" /></a>
    <img src="https://img.shields.io/badge/Manifest-V3-38bdf8.svg?style=for-the-badge" alt="Manifest V3" />
    <img src="https://img.shields.io/badge/API%20Key-Zero%20Required-22c55e.svg?style=for-the-badge" alt="Zero API Key" />
    <img src="https://img.shields.io/badge/Browsers-Chrome%20%7C%20Brave%20%7C%20Edge%20%7C%20Opera-8b5cf6.svg?style=for-the-badge" alt="Chromium Browsers" />
  </p>

  <p>
    <a href="#features">Features</a> •
    <a href="#installation-load-unpacked">Installation</a> •
    <a href="#keyboard-shortcuts">Shortcuts</a> •
    <a href="#privacy--security">Privacy</a> •
    <a href="#resumo-em-portugu%C3%AAs-pt-br">Português (PT-BR)</a>
  </p>
</div>

---

## Why ChronoChat?

Watching a 4-hour podcast, recorded livestream, music concert, or lecture on YouTube is way better when you can feel the community reacting at the exact second something happens.

**ChronoChat for YouTube** collects timestamped comments (`M:SS`, `MM:SS`, `H:MM:SS`, `HH:MM:SS`) directly from YouTube's first-party web context—with **no API key**, **no build step**, and **no external servers**—and synchronizes them in real time with `video.currentTime`.

---

## Features

- **4 Display Modes**
  - **Pill:** Sleek floating reaction bubble with avatar, clickable timestamp badge, likes, pinned 📌, and creator ❤️ indicators.
  - **Live Stack:** Vertical live-chat style feed with smooth entry animations and top fade mask.
  - **Danmaku:** Horizontal collision-free scrolling comments over the top safe zone (pauses automatically when you pause or hover).
  - **Spotlight:** Centered cinematic subtitle banner for high-impact moments.
- **Timeline Hype Heatmap & Clean Bar Controls**
  - Smooth 100-bucket SVG density curve weighted by comment volume, likes, creator hearts, and pinned status.
  - **Smart Anti-Collision Tooltip:** Automatically detects YouTube's native `.ytp-tooltip` storyboard preview and positions ChronoChat comments cleanly above it, with proportional snap (`±0.8%` duration) and edge clamping.
  - **Clean Bar Options:** Hide YouTube's native white "Most Replayed" curve, choose `Curve Only`, `Subtle Markers`, `Full`, or `Disabled`, toggle **Ultra Clean Mode** (hover-only), and customize height, opacity, and marker clustering density.
- **Radar Drawer & Quick `+ Time` Button**
  - Player bar button with live timestamp counter badge opening a searchable Shadow DOM side drawer (`Alt+R`) with filters (`All`, `Top liked`, `Creator ❤️`, `Chronological`) and one-click seek (`timestamp - 1s`).
  - Injects a theme-aware **`⏱️ Insert H:MM:SS`** button inside YouTube's comment box (`ytd-commentbox`) to stamp the current playback time at your cursor.
- **Resumable Large-Video Engine (4h–5h+, 9,000+ Comments)**
  - Configurable auto-load limit (`200`, `400`, `1000`, `2000`, `5000`, or `Unlimited`), `Top` / `Newest` sorting, optional experimental reply-thread fetching, **Load +500 / Load all / Stop** controls, HTTP `429` exponential backoff (`2s / 4s / 8s`), and 24-hour **IndexedDB** persistent cache.
- **Anti-Noise Filters & Top X Curation**
  - Automatically filters empty timestamps (`"47:29"`), personal bookmark comments (`"parei aqui"`, `"saved"`, `"checkpoint"`), and redundant leading timestamps from overlay cards; supports **Top X** curation mode (prioritizing top-liked, pinned, and creator-hearted comments) plus configurable minimum cooldown between bubbles.
- **Extreme Customization & Live Preview**
  - Interactive **3x3 grid** + **Free Drag & Drop** (persisted as player-relative `%` for normal, theater, and fullscreen).
  - **6 built-in themes** (`Glass Dark`, `YouTube Native`, `Cyber Neon`, `Minimal`, `RPG Dark`, `High Contrast`) + full `Custom` editor with real-time mini-player preview.
  - **Anti-Spoiler** global blur + custom spoiler keyword tags, **Hover-to-Freeze**, **Mute Channel**, optional Web Audio **Hype Sound**, and JSON Import/Export backup.
- **Zero Build Step & Shadow DOM Isolation**
  - Pure HTML5, CSS3, and ES6+ JavaScript—ready for **Load Unpacked** and easy open-source auditing.

---

## Installation (Load Unpacked)

Since ChronoChat has **zero build steps** (`no webpack`, `no npm install`), installation takes less than 30 seconds:

1. Clone or download this repository:
   ```bash
   git clone https://github.com/ScatolinoGui/chronochat-youtube.git
   ```
2. Open your browser's Extensions page:
   - **Google Chrome:** `chrome://extensions`
   - **Brave:** `brave://extensions`
   - **Microsoft Edge:** `edge://extensions`
   - **Opera:** `opera://extensions`
3. Enable **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the `chronochat-youtube` folder (the root directory containing `manifest.json`).
5. Open any YouTube video and click the **ChronoChat** icon in your toolbar!

---

## Keyboard Shortcuts

All shortcuts are customizable in **Options → Shortcuts & Backup** and automatically pause whenever you are typing in inputs or YouTube's comment box.

| Default Shortcut | Action |
| :--- | :--- |
| `Alt + C` | Toggle ChronoChat overlay On / Off |
| `Alt + H` | Toggle Timeline Hype Heatmap On / Off |
| `Alt + R` | Open / Close Timestamp Radar Drawer |
| `Alt + ]` | Jump to next Hype peak |
| `Alt + [` | Jump to previous Hype peak |

---

## Privacy & Security

- **100% Local Execution:** All comment parsing, synchronization, heatmap math, and UI rendering happen locally in your browser.
- **Zero External Servers & Zero Tracking:** No analytics, no telemetry, no remote CDNs, and no third-party APIs.
- **Zero API Key Required:** Comments are fetched exclusively through YouTube's own first-party same-origin endpoint (`/youtubei/v1/next`), making it resilient with **Brave Shields** and adblockers enabled.
- **Strict XSS & MV3 CSP Compliance:** All user-generated text is rendered strictly via `textContent` and programmatic DOM APIs (`createElement` / `createElementNS`). `innerHTML` and inline scripts are forbidden across the entire codebase (see [`AGENTS.md`](AGENTS.md)).

---

## Contributing & Roadmap

Contributions are very welcome! Check [`CONTRIBUTING.md`](CONTRIBUTING.md) and [`AGENTS.md`](AGENTS.md) before opening a Pull Request.

### Roadmap Ideas
- [ ] Optional community chapter/tracklist export (`.txt` / YouTube description format).
- [ ] Additional community language packs (ES, FR, DE, JA).
- [ ] Optional live-chat replay alignment for archived premieres.
- [ ] Compact virtualized list rendering for videos with 5,000+ timestamped entries in Radar Drawer.

---

## Resumo em Português (PT-BR)

O **ChronoChat for YouTube** sincroniza comentários com timestamps (`M:SS` até `HH:MM:SS`) ao tempo real de reprodução do YouTube, transformando podcasts, lives gravadas e vídeos longos (4h–5h+) em um chat cronológico interativo.

- **Sem API Key & Sem Build:** HTML, CSS e JavaScript ES6+ puros (Manifest V3), carregável direto via **Carregar sem compactação** (*Load Unpacked*) no Chrome, Brave, Edge e Opera.
- **Privacidade Total:** 100% local, sem servidores externos, sem rastreamento e compatível com **Brave Shields** (coleta first-party via `/youtubei/v1/next`, cache persistente em IndexedDB por 24h e proteção exponencial contra rate-limit HTTP 429).
- **Recursos Principais:** 4 modos de exibição (*Pill*, *Live Stack*, *Danmaku*, *Spotlight*), Hype Heatmap SVG na barra com tooltip anti-colisão acima da miniatura do YouTube, opções de Barra Limpa, Gaveta Radar pesquisável (`Alt+R`), botão rápido `⏱️ Inserir` na caixa de comentários, Anti-Spoiler, Drag & Drop, Som Hype e painel completo com preview ao vivo.

---

<div align="center">
  Released under the <a href="LICENSE">MIT License</a>.
</div>
