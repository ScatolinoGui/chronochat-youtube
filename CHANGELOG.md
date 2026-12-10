# Changelog

All notable changes to **ChronoChat for YouTube** are documented in this file.

## [3.0.0] - 2026-12-10

### Added
- **YouTube Live Chat Replay & Unified Hybrid Mode (`src/content/live-chat-fetcher.js`, `src/content/page-bridge.js`, `src/content/overlay-ui.js`):**
  - Added first-party sliding-window live chat replay collection via `POST /youtubei/v1/live_chat/get_live_chat_replay`, buffering `currentTime` to `currentTime + 180s` (capped at `3,000` active entries with automatic `90s` lookbehind eviction and fast `playerOffsetMs` recovery on seek).
  - Preserved structured `runs` and YouTube custom emojis (`youtubeEmojis`) across both live chat replay messages and regular comments (`src/content/comment-fetcher.js`), including glued shortcodes (`:_CellHmm::_CellHmm:`) plus owner, moderator, member, and Super Chat metadata.
  - Added `sourceMode` selector (`comments`, `live-chat`, `hybrid`) across Overlay/Popup/Radar, `liveChatOverlayMode` (`unified` default, `compact-stack`, `danmaku`), `liveChatMaxPerSec` density sampling, and `resolveUnifiedEviction` protecting active traditional comments and Super Chats against regular chat bursts.
- **Local Twitch VOD Chat Import & Sync Offset (`src/shared/twitch-chat-parser.js`, `src/content/radar-drawer.js`, `src/content/main.js`):**
  - Added 100% client-side `.json` file import supporting `TwitchDownloaderCLI` exports and simple chronological arrays, using `O(log n)` binary slicing (`sliceChatTimeWindow`) tested cleanly at `100,000` messages.
  - Added minute velocity bucket computation feeding Hype Heatmap and Cuts Editor peak detection, interactive sync offset controls (`-10s`, `-1s`, `+1s`, `+10s`, numeric input clamped at `>= 0`), and one-click removal.
- **Opt-In BTTV, FFZ & 7TV Emotes (`src/shared/emote-manager.js`, `src/options/options.js`):**
  - Added optional third-party emote rendering disabled by default (`emotesEnabled: false`), gating API/CDN network access behind synchronous user-gesture requests for `optional_host_permissions` (`api.betterttv.net`, `cdn.betterttv.net`, `api.frankerfacez.com`, `cdn.frankerfacez.com`, `7tv.io`, `cdn.7tv.app`).
  - Added 24-hour IndexedDB caching (`chronochat_emote_cache`), per-channel YouTube-to-Twitch mapping (`channelTwitchMap`), safe `createTextNode`/`img` rendering (`renderRichTextNodes`), and proportional multi-format emoji/emote drawing on `<canvas>` screenshots (video frame and Clean Card) with clean CORS failure fallback.

### Fixed & Changed
- Tightened IndexedDB `onsuccess` exception handling across `src/shared/bookmarks-store.js` and `src/content/comment-fetcher.js`, and added `activeVideoId` race guards to async comment tasks and Twitch chat imports in `src/content/main.js`.
- Added `PRIVACY.md` to release archives built by `scripts/pack.mjs` and shortened manifest descriptions within the 132-character Chrome Web Store limit.

## [2.1.0] - 2026-12-10

### Added
- **Clean Card Comment Screenshots:**
  - Added `card-only` mode in `src/content/screenshot-capture.js` (`renderCleanCommentCard`) rendering high-DPI 2x editorial comment cards in **Clean Dark**, **Clean Light**, and **Transparent PNG** themes, with optional video/channel context footer and full support for DRM-protected videos.
  - Added quick capture style selectors in the expand modal, a shared style popover inside Radar comment cards, and dedicated options under **Options > Extras**.
- **Private Bookmarks & Timestamped Notes (`src/shared/bookmarks-store.js`):**
  - Added a dedicated IndexedDB database (`chronochat_user_data`) isolated from comment cache cleanup, with cross-origin `storage.local` mirroring so Options and YouTube stay synchronized.
  - Added 1-click bookmark toggles on overlay bubbles, expand modal, and Radar cards, plus the **Saved** tab inside Radar with quick notes (including empty timestamp-only marks via `Enter`), quick/custom tags, inline editing, tag/text filtering, and `.md` Markdown export.
  - Added configurable diamond timeline markers (`bookmarkMarkersEnabled`, `bookmarkMarkerColor`), highlighted saved items at the top of the hover tooltip, `Alt + B` quick note shortcut, and JSON backup import/export with confirmation under **Options > Shortcuts and backup**.
- **On-Demand Video Transcripts & Copy Context for AI:**
  - Added multi-layer `MAIN`-world transcript extraction (`src/content/page-bridge.js`, `src/content/transcript-fetcher.js`) combining non-intrusive `pot` token reuse, deep `POST /youtubei/v1/get_transcript` (`transcriptSegmentRenderer` and `transcriptCueRenderer`), `captionTracks` (`json3`, `srv3`, classic XML, WebVTT), and silent player fallback, prioritizing active and manual tracks over ASR.
  - Added **Spoken in this segment** with manual/auto track badge inside the Peak Summary popover, plus 1-click **Copy context for AI** buttons in both the Peak Summary popover and every card of the **Cuts** tab, stripping redundant markdown timestamps from representative comments.

### Fixed
- Kept the 3 Radar tabs (`Comments`, `Cuts`, `Saved`) aligned on a single horizontal row and compact single-line card footers with a shared screenshot preset popover.
- Enlarged heatmap peak marker hit areas and centered the Peak Summary popover cleanly to the left when the Radar drawer is open.

## [2.0.0] - 2026-12-10

### Added
- **Firefox (Manifest V3 / Gecko 121+) Support:**
  - Added cross-browser WebExtension adapter (`src/shared/browser-compat.js`) normalizing `browser.*` and `chrome.*` Promises/callbacks across storage, runtime, tabs, and i18n.
  - Added `manifest.firefox.json` with `browser_specific_settings.gecko` (`strict_min_version: "121.0"`), eager same-origin `page-bridge.js` injection fallback, and zero-dependency `scripts/pack.mjs` to generate `chronochat-youtube-v2.0.0-chromium.zip` and `chronochat-youtube-v2.0.0-firefox.zip` inside `dist/`.
- **Comment Screenshot Capture (`Alt + S`):**
  - Renders the current `<video>` frame + styled comment card onto a local `<canvas>` (`src/content/screenshot-capture.js`) with CORS-safe avatar loading, monogram fallback, custom font family support, up to 8 wrapped lines, DRM/tainted error guard, optional video title/brand footer, and automatic download fallback if clipboard image writes are restricted.
- **Cuts Editor Mode (`src/shared/cut-exporter.js`):**
  - Added **Cuts** tab inside the Radar drawer detecting hype clusters with duration-adaptive minimum peak gap, pre/post-roll margin controls, inline title editing, and 100% client-side export to **YouTube Chapters (`.txt` / clipboard)**, **CMX 3600 EDL (`.edl`)** for DaVinci Resolve / Premiere Pro, **FCP7 XML (`.xml`)**, and **UTF-8 CSV (`.csv`)**.
- **Local Peak Summarizer (`src/shared/peak-summarizer.js`):**
  - Clicking any heatmap peak or cut card opens a deterministic local topic and highlight summary popover (with progressive optional support for Chrome Built-in AI `Summarizer` when available).
- **Synchronized Follow Mode in Radar (`Follow video`):**
  - Added `radarAutoSync` toggle using `O(log n)` binary search to highlight active comments with an inline `Now` badge, smooth scroll tracking, smart pause on manual scroll with a `Back to H:MM:SS` resume pill, live Anti-Spoiler blur updates, and immediate highlight when clicking an entry.
- **Real First-Party Likes, Direct Reply & Autoplay Guard:**
  - Authenticated `POST /youtubei/v1/next` and `/youtubei/v1/comment/perform_comment_action` requests using `SAPISIDHASH` / `SAPISID1PHASH` / `SAPISID3PHASH`, token refresh fallback, DOM `#like-button` fallback, and IndexedDB `schemaVersion: 2` invalidation so loaded comments retain like tokens.
  - Non-overlapping flexbox header and hover action bar (`Paused`, `View / reply to comment`, `Screenshot`) across overlay cards, expand modal, Danmaku, and Radar.
  - Opening external `watch?v=...&lc=...#cc-focus-comment` / `#cc-reply-comment` tabs neutralizes YouTube autoplay during the first 3 seconds, scrolls cleanly to the highlighted comment, focuses the reply box when requested, and cleans the URL hash.
- **Minimalist SVG UI & Support Area:**
  - Replaced UI emojis with inline monochrome SVG icons (`src/shared/icons.js`), standardized Sentence case labels, added a local pure-JS Pix BR Code EMV + SVG QR Code generator (`src/shared/pix-qr.js`), centralized support links (`src/shared/support-links.js`), `#hex` readouts, parent-toggle disabled states, shortcut clearing (`Backspace`/`Delete`), and IndexedDB cache count/clear tools in Options.

## [1.1.0] - 2026-12-09

### Added
- **Anti-Noise & Anti-Bookmark Comment Filters:**
  - Automatically discards timestamp-only comments (`47:29`, `1:12:04 -`) with fewer than `minCommentChars` real characters (configurable `0-30`, default `3`) across overlay, Hype Heatmap, and Radar Drawer.
  - Automatically filters short personal bookmark comments in PT-BR and EN (e.g., `"parei aqui"`, `"salvo"`, `"marcado"`, `"stopped here"`, `"saved"`, `"checkpoint"`) so they do not clutter playback or skew hype curves.
  - Strips redundant leading timestamps matching the card badge (`47:29 - melhor cena` -> `melhor cena`) when rendering overlay cards (`stripLeadingTimestamp`, enabled by default).
- **Configurable Top X Curation & Cooldown:**
  - Added `topCommentsLimit` (`0` = All, or Top N) to display only the highest-ranked timestamps during playback (sorted chronologically for `O(log n)` binary search), with configurable priority boost for pinned and creator-hearted comments (`alwaysIncludeCreatorAndPinned`).
  - Added optional `applyTopLimitToHeatmapAndRadar` toggle so Heatmap and Radar can either retain all valid timestamps (default) or mirror the Top X selection.
  - Added `minOverlayCooldownSec` (`0-120s`) to space overlay bubbles across scenes (automatically reset on manual seek).
- **Popup & Options Curation Controls:**
  - Added live **Top X** quick chips (`All`, `Top 25`, `Top 50`, `Top 100`) + custom numeric input in the popup, along with transparent filtered/displayed counts in the status bar.
  - Added dedicated **Top X Curation** and **Anti-Noise & Text Cleanup** controls in **Options > Filters** with PT-BR and EN localization.

## [1.0.0] - 2026-12-09

### Added
- **Manifest V3 Zero-Build Architecture:** Pure HTML5, CSS3, and ES6+ JavaScript ready for direct *Load Unpacked* installation across Chrome, Brave, Edge, and Opera.
- **First-Party InnerTube Comment Engine:** No API key required; collects comments via `page-bridge.js` (`MAIN` world `ytcfg` / `ytInitialData` / SPA payloads) and `/youtubei/v1/next` with support for both modern `commentEntityPayload` mutations and classic `commentRenderer`, plus safe DOM fallback.
- **Unlimited & Resumable Pagination:** Configurable auto-load limits (`200`, `400`, `1000`, `2000`, `5000`, `Unlimited`), `Top` / `Newest` sorting, experimental reply-thread timestamp fetching, **Load +500 / Load all / Stop** controls, HTTP `429` exponential backoff (`2s / 4s / 8s`), and 24-hour **IndexedDB** persistent cache.
- **Robust Timestamp Parser:** Supports `M:SS`, `MM:SS`, `H:MM:SS`, and `HH:MM:SS`, filters false positives (`24/25`, dates, `AM/PM`, decimals, out-of-range values), validates against `video.duration`, and extracts multi-timestamp lines with per-line context.
- **O(log n) Sync Engine & 4 Overlay Modes:** Binary-search playback synchronization with `seeked` window recovery, dynamic word-based reading duration, priority modes (`top-likes`, `chronological`, `random`), ad detection, and Shadow DOM isolated `Pill`, `Live Stack`, `Danmaku`, and `Spotlight` modes.
- **Timeline Hype Heatmap & Clean Bar Controls:** 100-bucket weighted SVG curve, interactive markers with density clustering, anti-collision hover tooltip positioned cleanly above YouTube's `.ytp-tooltip` preview, native YouTube heatmap toggle, and **Ultra Clean** hover-only mode.
- **Radar Drawer & `+ Time` Button:** Searchable Shadow DOM drawer (`Alt+R`) with filters and hype-peak navigation, plus theme-adaptive `Insert` button inside YouTube's comment box.
- **Popup & 5-Tab Settings Dashboard:** Quick popup with 3x3 position grid, theme chips, live controls, channel mute, and demo simulator, alongside a full options page featuring live interactive preview, custom colors/glass/typography, anti-spoiler keyword tags, shortcut recorder, Web Audio hype chime, and JSON import/export backup.
- **Player Shortcut Toasts & Brand Icons:** Isolated Shadow DOM toast notifications for all keyboard shortcuts plus original SVG/PNG brand icons (`16px`, `48px`, `128px`).
