# Changelog

All notable changes to **ChronoChat for YouTube** are documented in this file.

## [1.1.0] — 2026-12-09

### Added
- **Anti-Noise & Anti-Bookmark Comment Filters:**
  - Automatically discards timestamp-only comments (`47:29`, `1:12:04 -`) with fewer than `minCommentChars` real characters (configurable `0–30`, default `3`) across overlay, Hype Heatmap, and Radar Drawer.
  - Automatically filters short personal bookmark comments in PT-BR and EN (e.g., `"parei aqui"`, `"salvo"`, `"marcado"`, `"stopped here"`, `"saved"`, `"checkpoint"`) so they do not clutter playback or skew hype curves.
  - Strips redundant leading timestamps matching the card badge (`47:29 - melhor cena` -> `melhor cena`) when rendering overlay cards (`stripLeadingTimestamp`, enabled by default).
- **Configurable Top X Curation & Cooldown:**
  - Added `topCommentsLimit` (`0` = All, or Top N) to display only the highest-ranked timestamps during playback (sorted chronologically for `O(log n)` binary search), with configurable priority boost for pinned and creator-hearted comments (`alwaysIncludeCreatorAndPinned`).
  - Added optional `applyTopLimitToHeatmapAndRadar` toggle so Heatmap and Radar can either retain all valid timestamps (default) or mirror the Top X selection.
  - Added `minOverlayCooldownSec` (`0–120s`) to space overlay bubbles across scenes (automatically reset on manual seek).
- **Popup & Options Curation Controls:**
  - Added live **Top X** quick chips (`All`, `Top 25`, `Top 50`, `Top 100`) + custom numeric input in the popup, along with transparent filtered/displayed counts in the status bar.
  - Added dedicated **Top X Curation** and **Anti-Noise & Text Cleanup** controls in **Options → Filters** with full PT-BR / EN localization.

## [1.0.0] — 2026-12-09

### Added
- **Manifest V3 Zero-Build Architecture:** Pure HTML5, CSS3, and ES6+ JavaScript ready for direct *Load Unpacked* installation across Chrome, Brave, Edge, and Opera.
- **First-Party InnerTube Comment Engine:** No API key required; collects comments via `page-bridge.js` (`MAIN` world `ytcfg` / `ytInitialData` / SPA payloads) and `/youtubei/v1/next` with support for both modern `commentEntityPayload` mutations and classic `commentRenderer`, plus safe DOM fallback.
- **Unlimited & Resumable Pagination:** Configurable auto-load limits (`200`, `400`, `1000`, `2000`, `5000`, `Unlimited`), `Top` / `Newest` sorting, experimental reply-thread timestamp fetching, **Load +500 / Load all / Stop** controls, HTTP `429` exponential backoff (`2s / 4s / 8s`), and 24-hour **IndexedDB** persistent cache.
- **Robust Timestamp Parser:** Supports `M:SS`, `MM:SS`, `H:MM:SS`, and `HH:MM:SS`, filters false positives (`24/25`, dates, `AM/PM`, decimals, out-of-range values), validates against `video.duration`, and extracts multi-timestamp lines with per-line context.
- **O(log n) Sync Engine & 4 Overlay Modes:** Binary-search playback synchronization with `seeked` window recovery, dynamic word-based reading duration, priority modes (`top-likes`, `chronological`, `random`), ad detection, and Shadow DOM isolated `Pill`, `Live Stack`, `Danmaku`, and `Spotlight` modes.
- **Timeline Hype Heatmap & Clean Bar Controls:** 100-bucket weighted SVG curve, interactive markers with density clustering, anti-collision hover tooltip positioned cleanly above YouTube's `.ytp-tooltip` preview, native YouTube heatmap toggle, and **Ultra Clean** hover-only mode.
- **Radar Drawer & `+ Time` Button:** Searchable Shadow DOM drawer (`Alt+R`) with filters and hype-peak navigation, plus theme-adaptive `⏱️ Insert` button inside YouTube's comment box.
- **Popup & 5-Tab Customization Dashboard:** Quick popup with 3x3 position grid, theme chips, live controls, channel mute, and demo simulator (`🧪 Simular Balão Agora`), alongside a full options page featuring live interactive preview, custom colors/glass/typography, anti-spoiler keyword tags, shortcut recorder, Web Audio hype chime, and JSON import/export backup.
- **Player Shortcut Toasts & Brand Icons:** Isolated Shadow DOM toast notifications for all keyboard shortcuts plus original SVG/PNG brand icons (`16px`, `48px`, `128px`).
