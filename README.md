<div align="center">
  <img src="assets/icons/icon128.png" alt="ChronoChat for YouTube Logo" width="96" height="96" />
  <h1>ChronoChat for YouTube</h1>
  <p><strong>Turn long YouTube videos, podcasts, and VODs into a live, searchable, timestamp-synced comment experience.</strong></p>

  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-ff3b5c.svg?style=for-the-badge" alt="License: MIT" /></a>
    <img src="https://img.shields.io/badge/Manifest-V3-38bdf8.svg?style=for-the-badge" alt="Manifest V3" />
    <img src="https://img.shields.io/badge/API%20Key-Zero%20Required-22c55e.svg?style=for-the-badge" alt="Zero API Key" />
    <img src="https://img.shields.io/badge/Browsers-Chrome%20%7C%20Brave%20%7C%20Edge%20%7C%20Opera%20%7C%20Firefox-8b5cf6.svg?style=for-the-badge" alt="Supported Browsers" />
  </p>

  <p>
    <a href="#features">Features</a> |
    <a href="#installation">Installation</a> |
    <a href="#keyboard-shortcuts">Shortcuts</a> |
    <a href="#privacy--security">Privacy</a> |
    <a href="#resumo-em-portugu%C3%AAs-pt-br">Português (PT-BR)</a>
  </p>
</div>

---

## Why ChronoChat?

Watching a 4-hour podcast, recorded livestream, concert, or lecture on YouTube works better when you can see audience reactions at the exact second something happens.

**ChronoChat for YouTube** collects timestamped comments (`M:SS`, `MM:SS`, `H:MM:SS`, `HH:MM:SS`) directly from YouTube's first-party web context (no API key, no build step, and no external servers) and synchronizes them in real time with `video.currentTime`.

---

## Features

- **4 Display Modes & Unified Hybrid Feed**
  - **Pill:** Floating comment card with avatar, clickable timestamp badge, interactive Like button, pinned badge, and creator heart indicators.
  - **Live Stack:** Vertical live-chat style feed with entry animations and top fade mask.
  - **Danmaku:** Horizontal single-line comments gliding over the top safe zone without premature truncation (pauses when you pause or hover).
  - **Spotlight:** Centered subtitle banner for highlighted moments.
  - **Source Modes (`Comments` | `Live Chat` | `Hybrid`):** On archived livestreams and premieres, switch between timestamped comments, live chat replay, or a unified hybrid feed (with active comment and Super Chat eviction protection), plus separate-stack or Danmaku layouts in Options.
- **YouTube Live Chat Replay & Local Twitch VOD Chat Import**
  - **Sliding-Window Live Replay (`live-chat-fetcher.js`):** Buffers `currentTime` to `currentTime + 180s` (capped at `3,000` active messages) via `/youtubei/v1/live_chat/get_live_chat_replay`, preserves YouTube custom emojis, owner/moderator/member/Super Chat highlights, recovers within 1 second after seeks, and applies density limits (`liveChatMaxPerSec`).
  - **Local Twitch `.json` Import (`twitch-chat-parser.js`):** Load `TwitchDownloaderCLI` or array chat logs 100% locally in your browser with `O(log n)` binary slicing, minute velocity heatmap/cuts integration, and live sync offset controls (`-10s`, `-1s`, `+1s`, `+10s`, numeric input).
- **Opt-In BTTV, FFZ & 7TV Emotes (Disabled by Default)**
  - **Zero Background Requests Until Opt-In:** Starts with `emotesEnabled: false` and requests optional permissions (`optional_host_permissions`) only when enabled by user gesture in **Options > Extras**.
  - **24h Local Cache & Channel Mapping:** Caches public emote sets in `chronochat_emote_cache`, supports custom YouTube channel to Twitch streamer mappings, renders safe DOM `img` elements (`no-referrer`), and draws proportional emotes and YouTube custom emojis onto `<canvas>` screenshots with text fallback.
- **Interactive Actions & Screenshot Capture**
  - **Hover Actions (No Overlap):** Hovering any active bubble freezes its timer cleanly and reveals `View / reply to comment` and `Screenshot` actions below the text without covering the Like counter.
  - **First-Party Comment Likes:** Like or unlike comments directly from overlay cards, the expand modal, or the Radar drawer using YouTube's authenticated `SAPISIDHASH` first-party endpoint (with DOM fallback).
  - **Direct Reply & Focus:** Jump to the comment in the page DOM when loaded, or open `watch?v=...&lc=...` in a new tab with autoplay neutralized so audio never doubles over your active video.
  - **Comment Screenshot Capture (`Alt + S`):** Captures either the current `<video>` frame with the styled bubble or a standalone high-DPI 2x **Clean Card** (`Clean Dark`, `Clean Light`, or `Transparent PNG`, working even on DRM-protected videos), with quick preset selectors in the expand modal and Radar cards, clipboard copy with automatic download fallback, and optional footer.
- **Timeline Hype Heatmap, Bookmarks & Local Peak Summary**
  - Smooth 100-bucket SVG density curve weighted by comment volume, likes, creator hearts, and pinned status.
  - **Smart Anti-Collision Tooltip:** Detects YouTube's native `.ytp-tooltip` preview and positions ChronoChat comments and saved bookmarks cleanly above it with proportional snap and edge clamping.
  - **Clean Bar Options:** Hide YouTube's native white "Most Replayed" curve, choose `Curve Only`, `Subtle Markers`, `Full`, or `Disabled`, toggle **Ultra Clean Mode** (hover-only), and customize height, opacity, marker density, and saved bookmark marker colors.
  - **Local Peak Summarizer & Transcript Context:** Clicking a heatmap peak or cut opens a local topic + highlight summary card that lazily loads the video's manual or automatic transcript (`Spoken in this segment` with track source badge) and lets you copy a structured prompt (`Copy context for AI`) directly for Gemini, ChatGPT, or Claude.
- **Radar Drawer, Saved Notes, Follow Video Sync & Cuts Editor Mode**
  - Player bar button with live timestamp counter badge opening a searchable Shadow DOM side drawer (`Alt + R`) with 3 aligned tabs: **Comments** (filters and `Follow video` `O(log n)` sync), **Cuts** (highlight clustering, EDL/FCP7 XML/YouTube Chapters/CSV exports, and 1-click `Copy context for AI`), and **Saved**.
  - **Private Bookmarks & Notes (`Alt + B`):** Favorite comments in 1 click or save personal notes (including quick empty timestamp marks) with tags, chronological timeline markers, Markdown `.md` export, and a separate local `chronochat_user_data` IndexedDB database untouched by comment cache clears (with JSON backup import/export in Options).
  - Injects a theme-aware **`Insert H:MM:SS`** button inside YouTube's comment box (`ytd-commentbox`) to stamp the current playback time at your cursor.
- **Resumable Large-Video Engine (4h to 5h+, 9,000+ Comments)**
  - Configurable auto-load limit (`200`, `400`, `1000`, `2000`, `5000`, or `Unlimited`), `Top` / `Newest` sorting, optional experimental reply-thread fetching, **Load +500 / Load all / Stop** controls, HTTP `429` exponential backoff (`2s / 4s / 8s`), and 24-hour **IndexedDB** persistent cache (viewable and clearable from Options).
- **Anti-Noise Filters & Top X Curation**
  - Automatically filters empty timestamps (`"47:29"`), personal bookmark comments (`"parei aqui"`, `"saved"`, `"checkpoint"`), and redundant leading timestamps (including markdown wrappers); supports **Top X** curation mode plus configurable minimum cooldown between bubbles.
- **Display Customization & Live Preview**
  - Interactive **3x3 grid** + **Free Drag & Drop** (persisted as player-relative `%` for normal, theater, and fullscreen).
  - **6 built-in themes** (`Glass Dark`, `YouTube Native`, `Cyber Neon`, `Minimal`, `RPG Dark`, `High Contrast`) + `Custom` editor with live mini-player preview, hex color readouts, and animation replay.
  - **Anti-Spoiler** global blur + custom spoiler keyword tags, **Mute Channel**, optional Web Audio **Hype Sound**, and JSON Import/Export backup.

---

## Installation

Since ChronoChat has **zero build steps** (`no webpack`, `no npm install`), you can load it directly from source or generate clean release packages with `node scripts/pack.mjs`.

### Chromium (Chrome, Brave, Edge, Opera)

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
5. Open any YouTube video and click the **ChronoChat** icon in your toolbar.

### Mozilla Firefox (121+)

1. Generate the Firefox package (copies `manifest.firefox.json` as `manifest.json` inside `dist/chronochat-youtube-v3.0.0-firefox.zip`):
   ```bash
   node scripts/pack.mjs
   ```
   *(Or temporarily swap `manifest.firefox.json` into `manifest.json` if loading straight from a folder.)*
2. Open `about:debugging#/runtime/this-firefox` in Firefox.
3. Click **Load Temporary Add-on...** and select `dist/chronochat-youtube-v3.0.0-firefox.zip` (or the `manifest.json` from the extracted Firefox folder).
4. Open any YouTube video and test ChronoChat normally.

---

## Keyboard Shortcuts

All shortcuts are customizable in **Options > Shortcuts and backup** (press `Backspace` or `Delete` while recording to clear any shortcut) and automatically pause whenever you are typing in inputs or YouTube's comment box.

| Default Shortcut | Action |
| :--- | :--- |
| `Alt + C` | Toggle ChronoChat overlay On / Off |
| `Alt + H` | Toggle Timeline Hype Heatmap On / Off |
| `Alt + R` | Open / Close Timestamp Radar Drawer |
| `Alt + ]` | Jump to next Hype peak |
| `Alt + [` | Jump to previous Hype peak |
| `Alt + S` | Capture screenshot of active or recent comment |
| `Alt + B` | Open quick note / Saved tab at current playback time |

---

## Privacy & Security

- **100% Local Execution:** All comment parsing, synchronization, heatmap math, peak summarization, cut exports, Pix QR generation, and Canvas screenshot rendering happen locally in your browser.
- **Zero External Servers & Zero Telemetry:** No analytics, no tracking, no remote ads, and third-party BTTV/FFZ/7TV requests stay strictly off unless explicitly enabled via `optional_host_permissions`.
- **Zero API Key Required:** Comments, live chat replays, captions, and user-triggered likes run exclusively against YouTube's own first-party same-origin endpoints (`/youtubei/v1/next`, `/youtubei/v1/live_chat/get_live_chat_replay`, `/youtubei/v1/get_transcript`, and `/youtubei/v1/comment/perform_comment_action`), making it compatible with **Brave Shields** and adblockers.
- **Strict XSS & MV3 CSP Compliance:** All user-generated text is rendered strictly via `textContent` and programmatic DOM APIs (`createElement` / `createElementNS`). `innerHTML` and inline scripts are forbidden across the entire codebase (see [`AGENTS.md`](AGENTS.md)).

---

## Contributing & Roadmap

Contributions are welcome. Check [`CONTRIBUTING.md`](CONTRIBUTING.md) and [`AGENTS.md`](AGENTS.md) before opening a Pull Request.

### Roadmap Ideas
- [ ] Additional community language packs (ES, FR, DE, JA).
- [ ] Virtualized list rendering for videos with 5,000+ timestamped entries in Radar Drawer.
- [ ] Direct keyboard navigation between saved bookmarks across multi-part playlists.

---

## Resumo em Português (PT-BR)

O **ChronoChat for YouTube** sincroniza comentários com timestamps (`M:SS` até `HH:MM:SS`) ao tempo real de reprodução do YouTube, transformando podcasts, lives gravadas e vídeos longos (4h a 5h+) em uma experiência cronológica interativa.

- **Sem API Key e sem etapa de build:** HTML, CSS e JavaScript ES6+ puros (Manifest V3) com suporte a **Chrome, Brave, Edge, Opera e Firefox 121+** (via `manifest.firefox.json` e `node scripts/pack.mjs`).
- **Privacidade total:** processamento 100% local, sem servidores externos, sem rastreamento e compatível com **Brave Shields** (coleta first-party via `/youtubei/v1/next`, cache persistente em IndexedDB por 24h e proteção contra rate-limit HTTP 429).
- **Recursos principais (v3.0.0):** 4 modos de exibição (*Pill*, *Live Stack*, *Danmaku*, *Spotlight*), replay nativo do chat ao vivo do YouTube com janela deslizante e modo **Híbrido Unificado**, importação local de chat de VOD da Twitch (`.json`) com controle de offset e velocidade na timeline, suporte opcional (opt-in, desligado por padrão) a emotes BTTV, FFZ e 7TV, curtida real e resposta direta sem áudio duplicado, captura de print em cena do vídeo ou cartão **Clean Card** (`Escuro clean`, `Claro clean`, `Transparente PNG` em 2x com emojis/emotes no canvas), aba **Salvos** com favoritos e notas privadas (`Alt + B`, marcadores na timeline e exportação `.md`), aba **Cortes** para editores (capítulos YouTube, EDL para DaVinci Resolve/Premiere, FCP7 XML e CSV), Hype Heatmap SVG com resumo local de picos, transcrição sob demanda e botão **Copiar contexto para IA**.

---

## Support / Apoie o projeto

ChronoChat for YouTube is free, open source, and ad-free. If it helps your channel, podcast viewing, or editing workflow, you can support ongoing development through:

- **GitHub:** https://github.com/ScatolinoGui/chronochat-youtube
- **Ko-fi:** https://ko-fi.com/scatolinogui
- **Buy Me a Coffee:** https://buymeacoffee.com/scatolinogui
- **Pix (Brasil):** key and local QR Code available in **Options > About and support**

---

<div align="center">
  Released under the <a href="LICENSE">MIT License</a>.
</div>
