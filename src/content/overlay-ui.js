/**
 * ChronoChat Overlay UI (Stage 2).
 *
 * - Mounted inside #movie_player (#chronochat-root) with isolated Shadow DOM.
 * - Supports 4 display modes: 'pill', 'stack', 'danmaku', 'spotlight'.
 * - Supports 3x3 position presets + free Drag & Drop persisted as player-relative %.
 * - Supports hoverToFreeze, spoiler blur (global + keywords), clickAction,
 *   hideOnControlsHover, hideOnPause, hideDuringAds, and Web Audio API hype sound.
 * - Strict XSS safety: zero innerHTML, all user strings via textContent.
 */

import { findMatchingCommentBookmark } from '../shared/bookmarks-store.js';
import { logger } from '../shared/defaults.js';
import { renderRichTextNodes } from '../shared/emote-manager.js';
import { t } from '../shared/i18n.js';
import { createSvgIcon, setIconAndText } from '../shared/icons.js';
import { sanitizeHttpsUrl, stripLeadingRedundantTimestamp } from '../shared/timestamp-parser.js';

const ROOT_ID = 'chronochat-root';
const DANMAKU_LANE_HEIGHT = 44;
const DANMAKU_TOP_MARGIN = 22;
const DANMAKU_MAX_VERTICAL_RATIO = 0.62;

function isRegularLiveChatEntry(entry) {
  return entry?.source === 'live-chat' && !entry?.superChatAmount;
}

function isProtectedActiveRecord(rec) {
  if (!rec || isRegularLiveChatEntry(rec.entry)) return false;
  if (!Number.isFinite(rec.totalMs) || rec.totalMs <= 0) return true;
  return rec.remainingMs > rec.totalMs * 0.5;
}

/**
 * Pure eviction planner for unified hybrid + primary stage overlays.
 * Protects traditional comments and Super Chats until they complete >50% of display time.
 *
 * @param {Array<{ key: string, entry: object, remainingMs: number, totalMs: number }>} records
 * @param {object} incomingEntry
 * @param {number} [maxSlots]
 * @param {string} [displayMode]
 * @returns {{ accept: boolean, evictKeys: string[] }}
 */
export function resolveUnifiedEviction(records, incomingEntry, maxSlots = 3, displayMode = 'stack') {
  const list = Array.isArray(records) ? records : [];
  const incomingIsRegularChat = isRegularLiveChatEntry(incomingEntry);

  if (displayMode === 'pill' || displayMode === 'spotlight') {
    if (list.length === 0) return { accept: true, evictKeys: [] };
    if (incomingIsRegularChat && isProtectedActiveRecord(list[0])) {
      return { accept: false, evictKeys: [] };
    }
    return { accept: true, evictKeys: list.map((r) => r.key) };
  }

  const cap = Math.max(1, Number(maxSlots) || 3);
  if (list.length < cap) {
    return { accept: true, evictKeys: [] };
  }

  const needed = list.length - (cap - 1);
  const regularChat = [];
  const elapsedProtected = [];
  const protectedActive = [];

  for (const rec of list) {
    if (isRegularLiveChatEntry(rec.entry)) {
      regularChat.push(rec);
    } else if (!isProtectedActiveRecord(rec)) {
      elapsedProtected.push(rec);
    } else {
      protectedActive.push(rec);
    }
  }

  const eligible = incomingIsRegularChat
    ? [...regularChat, ...elapsedProtected]
    : [...regularChat, ...elapsedProtected, ...protectedActive];

  if (eligible.length < needed) {
    return { accept: false, evictKeys: [] };
  }

  return {
    accept: true,
    evictKeys: eligible.slice(0, needed).map((r) => r.key)
  };
}

/**
 * Converts a hex color + opacity [0..1] into rgba(...) string.
 * @param {string} hexOrColor
 * @param {number} opacity
 * @returns {string}
 */
function toRgba(hexOrColor, opacity) {
  const alpha = Math.min(1, Math.max(0, Number(opacity) ?? 0.8));
  if (typeof hexOrColor !== 'string') return `rgba(15, 18, 29, ${alpha})`;
  const hex = hexOrColor.trim();
  const match3 = hex.match(/^#([0-9a-f]{3})$/i);
  if (match3) {
    const [r, g, b] = match3[1].split('').map((c) => parseInt(c + c, 16));
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  const match6 = hex.match(/^#([0-9a-f]{6})$/i);
  if (match6) {
    const num = parseInt(match6[1], 16);
    const r = (num >> 16) & 255;
    const g = (num >> 8) & 255;
    const b = num & 255;
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  return hex;
}

/**
 * Builds isolated stylesheet for the Shadow DOM.
 * @returns {string}
 */
function buildStylesheet() {
  return `
    :host {
      all: initial;
      position: absolute;
      inset: 0;
      z-index: 38;
      pointer-events: none;
      overflow: hidden;
      font-family: var(--cc-font-family, system-ui, -apple-system, sans-serif);
      color: var(--cc-text, #f8fafc);
      user-select: none;
      -webkit-font-smoothing: antialiased;
    }

    * {
      box-sizing: border-box;
    }

    .cc-viewport {
      position: relative;
      width: 100%;
      height: 100%;
      pointer-events: none;
      transition: opacity 200ms ease;
    }

    .cc-viewport.cc-hidden {
      opacity: 0 !important;
      visibility: hidden;
    }

    /* Positioned stage for pill, stack, and spotlight */
    .cc-stage {
      position: absolute;
      display: flex;
      flex-direction: column;
      gap: 8px;
      width: min(var(--cc-max-width, 360px), calc(100% - 28px));
      pointer-events: none;
      transition: transform 200ms ease, opacity 200ms ease;
    }

    .cc-stage[data-mode="stack"] {
      max-height: 54%;
      justify-content: flex-end;
      -webkit-mask-image: linear-gradient(to bottom, transparent 0%, black 18%, black 100%);
      mask-image: linear-gradient(to bottom, transparent 0%, black 18%, black 100%);
      padding-top: 18px;
    }

    .cc-stage[data-mode="spotlight"] {
      width: min(640px, calc(100% - 36px));
      left: 50%;
      bottom: 22px;
      transform: translateX(-50%);
      align-items: center;
    }

    /* 3x3 Grid presets (ignored in spotlight or custom mode) */
    .cc-stage[data-preset="top-left"] { top: 18px; left: 18px; align-items: flex-start; }
    .cc-stage[data-preset="top-center"] { top: 18px; left: 50%; transform: translateX(-50%); align-items: center; }
    .cc-stage[data-preset="top-right"] { top: 18px; right: 18px; align-items: flex-end; }
    .cc-stage[data-preset="middle-left"] { top: 50%; left: 18px; transform: translateY(-50%); align-items: flex-start; }
    .cc-stage[data-preset="middle-center"] { top: 50%; left: 50%; transform: translate(-50%, -50%); align-items: center; }
    .cc-stage[data-preset="middle-right"] { top: 50%; right: 18px; transform: translateY(-50%); align-items: flex-end; }
    .cc-stage[data-preset="bottom-left"] { bottom: 18px; left: 18px; align-items: flex-start; }
    .cc-stage[data-preset="bottom-center"] { bottom: 18px; left: 50%; transform: translateX(-50%); align-items: center; }
    .cc-stage[data-preset="bottom-right"] { bottom: 18px; right: 18px; align-items: flex-end; }

    /* Smoothly lift bottom-row overlays 60px when YouTube's bottom controls bar is visible */
    .cc-stage[data-preset^="bottom-"],
    .cc-stage[data-mode="spotlight"] {
      transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 200ms ease;
    }
    .cc-viewport.cc-controls-visible .cc-stage[data-preset="bottom-left"],
    .cc-viewport.cc-controls-visible .cc-stage[data-preset="bottom-right"] {
      transform: translateY(-60px);
    }
    .cc-viewport.cc-controls-visible .cc-stage[data-preset="bottom-center"],
    .cc-viewport.cc-controls-visible .cc-stage[data-mode="spotlight"] {
      transform: translateX(-50%) translateY(-60px);
    }
    .cc-viewport.cc-controls-visible.cc-hide-on-controls .cc-stage[data-preset^="bottom-"],
    .cc-viewport.cc-controls-visible.cc-hide-on-controls .cc-stage[data-mode="spotlight"] {
      opacity: 0.25;
    }

    /* Card base */
    .cc-card {
      position: relative;
      pointer-events: auto;
      width: 100%;
      background: var(--cc-bg, rgba(15, 18, 29, 0.78));
      color: var(--cc-text, #f8fafc);
      border: var(--cc-border-width, 1px) solid var(--cc-border-color, rgba(255, 255, 255, 0.16));
      border-radius: var(--cc-radius, 14px);
      backdrop-filter: blur(var(--cc-blur, 12px));
      -webkit-backdrop-filter: blur(var(--cc-blur, 12px));
      box-shadow: 0 8px 26px rgba(0, 0, 0, var(--cc-shadow, 0.45));
      padding: 10px 12px;
      font-size: var(--cc-font-size, 13px);
      line-height: 1.42;
      cursor: pointer;
      overflow: hidden;
      transition: transform 180ms ease, opacity 180ms ease, box-shadow 180ms ease;
    }

    .cc-card.cc-draggable {
      cursor: grab;
    }
    .cc-card.cc-draggable:active {
      cursor: grabbing;
    }

    /* Top Hype golden subtle aura */
    .cc-card.cc-hype {
      border-color: rgba(250, 204, 21, 0.65);
      box-shadow:
        0 8px 28px rgba(0, 0, 0, var(--cc-shadow, 0.45)),
        0 0 18px rgba(250, 204, 21, 0.24);
    }

    /* Pill mode compactness */
    .cc-stage[data-mode="pill"] .cc-card {
      width: auto;
      max-width: 100%;
      border-radius: 999px;
      padding: 8px 14px;
    }

    .cc-stage:hover {
      opacity: 1 !important;
    }

    /* Spotlight mode cinematic banner */
    .cc-stage[data-mode="spotlight"] .cc-card {
      text-align: center;
      padding: 12px 20px;
      border-radius: var(--cc-radius, 14px);
    }

    /* Card Header */
    .cc-card-header {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-bottom: 5px;
      flex-wrap: nowrap;
      min-width: 0;
    }

    .cc-avatar {
      width: 22px;
      height: 22px;
      border-radius: 50%;
      object-fit: cover;
      flex-shrink: 0;
      border: 1px solid rgba(255, 255, 255, 0.18);
    }

    .cc-avatar-fallback {
      width: 22px;
      height: 22px;
      border-radius: 50%;
      background: var(--cc-accent, #ff3b5c);
      color: #ffffff;
      font-size: 11px;
      font-weight: 700;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }

    .cc-ts-badge {
      background: var(--cc-accent, #ff3b5c);
      color: #ffffff;
      border: none;
      border-radius: 6px;
      padding: 1px 6px;
      font-size: 0.85em;
      font-weight: 700;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      line-height: 1.35;
      cursor: pointer;
      flex-shrink: 0;
    }
    .cc-ts-badge:hover {
      filter: brightness(1.12);
    }

    .cc-author {
      font-weight: 700;
      font-size: 0.92em;
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      opacity: 0.95;
      text-align: left;
    }

    .cc-meta-right {
      margin-left: auto;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 0.85em;
      opacity: 0.94;
      flex-shrink: 0;
    }

    .cc-badge-pill {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      padding: 1px 6px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.1);
      font-size: 0.82em;
      font-weight: 600;
      flex-shrink: 0;
    }

    .cc-like-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 7px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: rgba(255, 255, 255, 0.08);
      color: inherit;
      font: inherit;
      font-size: 0.82em;
      font-weight: 600;
      cursor: pointer;
      flex-shrink: 0;
      transition: background 140ms ease, border-color 140ms ease, color 140ms ease;
    }
    .cc-like-btn:hover {
      border-color: var(--cc-accent, #ff3b5c);
      background: color-mix(in srgb, var(--cc-accent, #ff3b5c) 14%, transparent);
    }
    .cc-like-btn.cc-liked {
      border-color: var(--cc-accent, #ff3b5c);
      background: color-mix(in srgb, var(--cc-accent, #ff3b5c) 22%, transparent);
      color: var(--cc-accent, #ff3b5c);
    }

    .cc-badge-hype {
      color: #fde047;
      background: rgba(250, 204, 21, 0.16);
    }

    .cc-badge-chat {
      color: var(--cc-accent, #ff3b5c);
      background: color-mix(in srgb, var(--cc-accent, #ff3b5c) 15%, transparent);
      border: 1px solid color-mix(in srgb, var(--cc-accent, #ff3b5c) 35%, transparent);
    }
    .cc-badge-owner {
      color: #111827;
      background: #facc15;
    }
    .cc-badge-mod {
      color: #93c5fd;
      background: rgba(59, 130, 246, 0.22);
    }
    .cc-badge-member {
      color: #86efac;
      background: rgba(34, 197, 94, 0.2);
    }
    .cc-badge-superchat {
      color: #fde047;
      background: rgba(234, 179, 8, 0.22);
      border: 1px solid rgba(250, 204, 21, 0.45);
    }

    .cc-emoji-inline {
      display: inline-block;
      width: 16px;
      height: 16px;
      vertical-align: -3px;
      margin: 0 1px;
      object-fit: contain;
    }

    .cc-livechat-stage {
      position: absolute;
      top: 18px;
      right: 18px;
      max-width: min(300px, calc(100% - 36px));
      display: flex;
      flex-direction: column;
      gap: 6px;
      align-items: flex-end;
      pointer-events: none;
      z-index: 4;
      transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 200ms ease;
    }
    .cc-livechat-stage[data-side="left"] {
      right: auto;
      left: 18px;
      align-items: flex-start;
    }
    .cc-card.cc-card--livechat-compact {
      padding: 7px 10px;
      font-size: max(11px, calc(var(--cc-font-size, 13px) - 1px));
      border-radius: 10px;
    }

    /* Card Text & Clamping */
    .cc-body-wrap {
      position: relative;
    }

    .cc-text {
      margin: 0;
      word-break: break-word;
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: var(--cc-max-lines, 4);
      overflow: hidden;
      transition: filter 180ms ease;
    }

    /* Anti-spoiler blur */
    .cc-body-wrap.cc-spoiler .cc-text {
      filter: blur(6px);
    }
    .cc-body-wrap.cc-spoiler:hover .cc-text,
    .cc-body-wrap.cc-spoiler.cc-revealed .cc-text {
      filter: blur(0);
    }
    .cc-spoiler-tag {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      pointer-events: none;
      font-size: 0.86em;
      font-weight: 600;
      text-shadow: 0 1px 6px rgba(0, 0, 0, 0.9);
      transition: opacity 160ms ease;
    }
    .cc-body-wrap.cc-spoiler:hover .cc-spoiler-tag,
    .cc-body-wrap.cc-spoiler.cc-revealed .cc-spoiler-tag {
      opacity: 0;
    }

    /* Hover-to-Freeze & inline action footer (non-overlapping flexbox) */
    .cc-freeze-bar {
      position: absolute;
      left: 0;
      right: 0;
      bottom: 0;
      height: 3px;
      background: rgba(255, 255, 255, 0.12);
      overflow: hidden;
      opacity: 0;
      transition: opacity 150ms ease;
    }
    .cc-card.cc-frozen .cc-freeze-bar {
      opacity: 1;
    }
    .cc-freeze-fill {
      height: 100%;
      background: var(--cc-accent, #ff3b5c);
      width: 100%;
      transform-origin: left center;
    }
    .cc-card-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      max-height: 0;
      opacity: 0;
      margin-top: 0;
      overflow: hidden;
      pointer-events: none;
      transition: max-height 150ms ease, opacity 150ms ease, margin-top 150ms ease;
    }
    .cc-card:hover .cc-card-actions,
    .cc-card.cc-frozen .cc-card-actions,
    .cc-card:focus-within .cc-card-actions {
      max-height: 28px;
      opacity: 1;
      margin-top: 6px;
      pointer-events: auto;
    }
    .cc-freeze-pill {
      display: none;
      align-items: center;
      gap: 4px;
      font-size: 10px;
      font-weight: 700;
      padding: 2px 7px;
      border-radius: 999px;
      background: rgba(0, 0, 0, 0.55);
      border: 1px solid rgba(255, 255, 255, 0.12);
      color: #eef2f8;
      pointer-events: none;
      flex-shrink: 0;
    }
    .cc-card.cc-frozen .cc-freeze-pill {
      display: inline-flex;
    }
    .cc-card-action-group {
      margin-left: auto;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      flex-shrink: 0;
    }
    .cc-card-action-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      height: 22px;
      padding: 0 7px;
      border: 1px solid rgba(255, 255, 255, 0.16);
      border-radius: 999px;
      background: rgba(13, 17, 26, 0.78);
      color: #eef2f8;
      font-family: inherit;
      font-size: 10.5px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      transition: border-color 140ms ease, background 140ms ease, color 140ms ease;
    }
    .cc-card-action-btn:hover {
      border-color: var(--cc-accent, #ff3b5c);
      background: var(--cc-accent, #ff3b5c);
      color: #ffffff;
    }
    .cc-card-action-btn.cc-bookmarked {
      border-color: var(--cc-accent, #ff3b5c);
      color: var(--cc-accent, #ff3b5c);
      background: color-mix(in srgb, var(--cc-accent, #ff3b5c) 16%, rgba(13, 17, 26, 0.86));
    }
    .cc-card-action-btn.cc-bookmarked:hover {
      background: var(--cc-accent, #ff3b5c);
      color: #ffffff;
    }
    .cc-dm-actions {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      max-width: 0;
      opacity: 0;
      overflow: hidden;
      transition: max-width 150ms ease, opacity 150ms ease;
    }
    .cc-danmaku-item:hover .cc-dm-actions,
    .cc-danmaku-item:focus-within .cc-dm-actions {
      max-width: 120px;
      opacity: 1;
    }

    /* Danmaku layer */
    .cc-danmaku-layer {
      position: absolute;
      inset: 0;
      pointer-events: none;
      overflow: hidden;
    }
    .cc-danmaku-item {
      position: absolute;
      left: 100%;
      pointer-events: auto;
      display: inline-flex;
      align-items: center;
      gap: 7px;
      white-space: nowrap;
      max-width: none;
      padding: 6px 12px;
      border-radius: 999px;
      background: var(--cc-bg, rgba(15, 18, 29, 0.72));
      color: var(--cc-text, #f8fafc);
      border: var(--cc-border-width, 1px) solid var(--cc-border-color, rgba(255, 255, 255, 0.14));
      backdrop-filter: blur(var(--cc-blur, 10px));
      -webkit-backdrop-filter: blur(var(--cc-blur, 10px));
      box-shadow: 0 4px 16px rgba(0, 0, 0, var(--cc-shadow, 0.4));
      font-size: var(--cc-font-size, 13px);
      cursor: pointer;
      will-change: transform;
    }
    .cc-danmaku-item.cc-hype {
      border-color: rgba(250, 204, 21, 0.72);
      box-shadow: 0 0 14px rgba(250, 204, 21, 0.35);
    }
    .cc-danmaku-text {
      white-space: nowrap;
      max-width: none;
    }
    .cc-danmaku-item.cc-spoiler .cc-danmaku-text {
      filter: blur(5px);
    }
    .cc-danmaku-item.cc-spoiler:hover .cc-danmaku-text {
      filter: blur(0);
    }

    /* Drag coordinate indicator */
    .cc-drag-hud {
      position: absolute;
      top: 14px;
      left: 50%;
      transform: translateX(-50%);
      background: rgba(0, 0, 0, 0.82);
      color: #ffffff;
      border: 1px solid rgba(255, 255, 255, 0.2);
      border-radius: 999px;
      padding: 4px 12px;
      font-size: 11px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      pointer-events: none;
      opacity: 0;
      transition: opacity 120ms ease;
    }
    .cc-drag-hud.cc-visible {
      opacity: 1;
    }

    /* Expand modal popover */
    .cc-popover-backdrop {
      position: absolute;
      inset: 0;
      background: rgba(0, 0, 0, 0.48);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
      pointer-events: auto;
      z-index: 10;
    }
    .cc-popover {
      width: min(480px, 100%);
      max-height: 80%;
      overflow-y: auto;
      background: var(--cc-bg, rgba(15, 18, 29, 0.94));
      color: var(--cc-text, #f8fafc);
      border: 1px solid var(--cc-border-color, rgba(255, 255, 255, 0.2));
      border-radius: var(--cc-radius, 14px);
      backdrop-filter: blur(16px);
      padding: 16px;
      box-shadow: 0 18px 48px rgba(0, 0, 0, 0.65);
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .cc-popover-fulltext {
      white-space: pre-wrap;
      word-break: break-word;
      font-size: 14px;
      line-height: 1.5;
    }
    .cc-popover-actions {
      display: flex;
      justify-content: flex-end;
      flex-wrap: wrap;
      gap: 8px;
    }
    .cc-shot-preset-select {
      background: rgba(13, 17, 26, 0.9);
      color: var(--cc-text, #f8fafc);
      border: 1px solid rgba(255, 255, 255, 0.2);
      border-radius: 8px;
      padding: 5px 8px;
      font-family: inherit;
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
      outline: none;
    }
    .cc-shot-preset-select:focus {
      border-color: var(--cc-accent, #ff3b5c);
    }
    .cc-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      border: 1px solid rgba(255, 255, 255, 0.2);
      background: rgba(255, 255, 255, 0.08);
      color: var(--cc-text, #f8fafc);
      border-radius: 8px;
      padding: 6px 12px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .cc-btn.cc-bookmarked {
      border-color: var(--cc-accent, #ff3b5c);
      color: var(--cc-accent, #ff3b5c);
      background: color-mix(in srgb, var(--cc-accent, #ff3b5c) 16%, rgba(255, 255, 255, 0.06));
    }
    .cc-btn-accent {
      background: var(--cc-accent, #ff3b5c);
      border-color: transparent;
      color: #ffffff;
    }

    /* Entry / Exit animations */
    @keyframes ccFadeIn { from { opacity: 0; } to { opacity: 1; } }
    @keyframes ccSlideUpIn { from { opacity: 0; transform: translateY(14px); } to { opacity: 1; transform: translateY(0); } }
    @keyframes ccSlideSideIn { from { opacity: 0; transform: translateX(18px); } to { opacity: 1; transform: translateX(0); } }
    @keyframes ccPopIn { from { opacity: 0; transform: scale(0.9); } to { opacity: 1; transform: scale(1); } }

    .cc-anim-fade { animation: ccFadeIn var(--cc-anim-speed, 240ms) ease both; }
    .cc-anim-slide-up { animation: ccSlideUpIn var(--cc-anim-speed, 240ms) cubic-bezier(0.22, 1, 0.36, 1) both; }
    .cc-anim-slide-side { animation: ccSlideSideIn var(--cc-anim-speed, 240ms) cubic-bezier(0.22, 1, 0.36, 1) both; }
    .cc-anim-pop { animation: ccPopIn var(--cc-anim-speed, 240ms) cubic-bezier(0.34, 1.56, 0.64, 1) both; }
    .cc-anim-none { animation: none; }

    .cc-leaving {
      opacity: 0 !important;
      transform: translateY(-8px) scale(0.97) !important;
      pointer-events: none !important;
    }
  `;
}

export class OverlayUI {
  /**
   * @param {object} options
   * @param {HTMLElement} options.playerEl
   * @param {HTMLVideoElement} options.videoEl
   * @param {object} options.settings
   * @param {(partial: object) => void} options.onSaveSettings
   */
  constructor({
    playerEl,
    videoEl,
    settings,
    onSaveSettings,
    onCaptureScreenshot,
    onToggleLike,
    onToggleBookmark,
    onOpenComment,
    onDemoAction
  }) {
    this.playerEl = playerEl;
    this.videoEl = videoEl;
    this.settings = settings;
    this.onSaveSettings = onSaveSettings;
    this.onCaptureScreenshot = onCaptureScreenshot;
    this.onToggleLike = onToggleLike;
    this.onToggleBookmark = onToggleBookmark;
    this.onOpenComment = onOpenComment;
    this.onDemoAction = onDemoAction;

    this.destroyed = false;
    this.bookmarks = [];
    this.emoteMap = null;
    this.isVideoPaused = Boolean(videoEl?.paused);
    this.isAdActive = false;
    this.areControlsVisible = !playerEl?.classList.contains('ytp-autohide');

    /** @type {Map<string, { el: HTMLElement, entry: object, remainingMs: number, totalMs: number, lastTickAt: number, frozen: boolean, timerId: number | null, animation?: Animation, laneIndex?: number }>} */
    this.activeItems = new Map();
    /** @type {Map<string, any>} */
    this.liveChatItems = new Map();
    this.lastShownEntry = null;
    this.lastShownAt = 0;
    this.danmakuLaneFreeAt = [];
    this.liveChatDanmakuLaneFreeAt = [];
    this.audioCtx = null;
    this._dragAbort = null;
    this._leavingTimers = new Set();

    this._mount();
    this._applyThemeAndPosition();
    this._bindPlayerObservers();
  }

  /**
   * Creates or replaces #chronochat-root inside #movie_player with an isolated Shadow DOM.
   */
  _mount() {
    const existing = this.playerEl.querySelector(`#${ROOT_ID}`);
    if (existing) {
      existing.remove();
    }

    this.hostEl = document.createElement('div');
    this.hostEl.id = ROOT_ID;
    this.shadow = this.hostEl.attachShadow({ mode: 'open' });

    const styleEl = document.createElement('style');
    styleEl.textContent = buildStylesheet();

    this.viewportEl = document.createElement('div');
    this.viewportEl.className = 'cc-viewport';

    this.stageEl = document.createElement('div');
    this.stageEl.className = 'cc-stage';

    this.liveChatStageEl = document.createElement('div');
    this.liveChatStageEl.className = 'cc-livechat-stage';

    this.danmakuLayerEl = document.createElement('div');
    this.danmakuLayerEl.className = 'cc-danmaku-layer';

    this.dragHudEl = document.createElement('div');
    this.dragHudEl.className = 'cc-drag-hud';

    this.viewportEl.appendChild(this.stageEl);
    this.viewportEl.appendChild(this.liveChatStageEl);
    this.viewportEl.appendChild(this.danmakuLayerEl);
    this.viewportEl.appendChild(this.dragHudEl);

    this.shadow.appendChild(styleEl);
    this.shadow.appendChild(this.viewportEl);

    this.playerEl.appendChild(this.hostEl);
  }

  /**
   * Observes player class changes (ytp-autohide) and size/fullscreen changes.
   */
  _bindPlayerObservers() {
    this._classObserver = new MutationObserver(() => {
      if (this.destroyed) return;
      const visible = !this.playerEl.classList.contains('ytp-autohide');
      if (visible !== this.areControlsVisible) {
        this.areControlsVisible = visible;
        this._syncViewportVisibility();
      }
    });
    this._classObserver.observe(this.playerEl, { attributes: true, attributeFilter: ['class'] });

    this._resizeObserver = new ResizeObserver(() => {
      if (this.destroyed) return;
      if (this.settings.positionPreset === 'custom') {
        this._applyPositionPreset();
      }
    });
    this._resizeObserver.observe(this.playerEl);

    this._onFullscreenChange = () => {
      if (this.destroyed) return;
      if (!this.hostEl.isConnected && this.playerEl.isConnected) {
        this.playerEl.appendChild(this.hostEl);
      }
      this._applyPositionPreset();
    };
    document.addEventListener('fullscreenchange', this._onFullscreenChange);
  }

  setEmoteMap(emoteMap) {
    this.emoteMap = emoteMap instanceof Map && emoteMap.size > 0 ? emoteMap : null;
  }

  /**
   * Updates settings immediately without re-mounting or losing active items unless mode changed.
   * @param {object} nextSettings
   */
  updateSettings(nextSettings) {
    if (this.destroyed) return;
    const prevMode = this.settings.displayMode;
    const prevSource = this.settings.sourceMode;
    const prevLiveMode = this.settings.liveChatOverlayMode;
    this.settings = nextSettings;
    this._applyThemeAndPosition();

    if (prevMode !== nextSettings.displayMode || prevSource !== nextSettings.sourceMode) {
      this.clearActive();
    }
    if (prevSource !== nextSettings.sourceMode || prevLiveMode !== nextSettings.liveChatOverlayMode) {
      this.clearLiveChatActive();
      this.clearLiveChatFromPrimary();
    }
    this._syncViewportVisibility();
  }

  /**
   * Updates video paused state (pauses danmaku animations and handles hideOnPause).
   * @param {boolean} paused
   */
  setVideoPaused(paused) {
    this.isVideoPaused = Boolean(paused);
    for (const mapRef of [this.activeItems, this.liveChatItems]) {
      for (const item of mapRef.values()) {
        if (item.animation) {
          if (this.isVideoPaused || item.frozen) {
            item.animation.pause();
          } else {
            item.animation.play();
          }
        }
      }
    }
    this._syncViewportVisibility();
  }

  /**
   * Updates ad playback state (hides overlay during ads when hideDuringAds is true).
   * @param {boolean} adActive
   */
  setAdActive(adActive) {
    this.isAdActive = Boolean(adActive);
    this._syncViewportVisibility();
  }

  /**
   * Returns current number of visible comment cards/danmaku items.
   * @returns {number}
   */
  getActiveCount() {
    return this.activeItems.size;
  }

  getLiveChatActiveCount() {
    return this.liveChatItems.size;
  }

  /**
   * Clears all currently displayed comments immediately.
   */
  clearActive() {
    for (const item of this.activeItems.values()) {
      if (item.timerId !== null) clearInterval(item.timerId);
      if (item.animation) item.animation.cancel();
      item.el.remove();
    }
    this.activeItems.clear();
    this.danmakuLaneFreeAt = [];
  }

  clearLiveChatActive() {
    for (const item of this.liveChatItems.values()) {
      if (item.timerId !== null) clearInterval(item.timerId);
      if (item.animation) item.animation.cancel();
      item.el.remove();
    }
    this.liveChatItems.clear();
    this.liveChatDanmakuLaneFreeAt = [];
  }

  clearLiveChatFromPrimary() {
    for (const [key, item] of Array.from(this.activeItems.entries())) {
      if (item?.entry?.source === 'live-chat') {
        this._removeItem(key, false, this.activeItems);
      }
    }
  }

  canAcceptUnifiedEntry(entry, maxSlots) {
    const mode = this.settings.displayMode || 'stack';
    if (mode === 'danmaku') return true;
    const snapshot = [];
    for (const [key, rec] of this.activeItems.entries()) {
      snapshot.push({
        key,
        entry: rec.entry,
        remainingMs: rec.remainingMs,
        totalMs: rec.totalMs
      });
    }
    return resolveUnifiedEviction(snapshot, entry, maxSlots, mode).accept;
  }

  /**
   * Applies CSS custom properties for theme, typography, opacity, and positioning.
   */
  _applyThemeAndPosition() {
    const s = this.settings;
    const hostStyle = this.hostEl.style;

    hostStyle.setProperty('--cc-bg', toRgba(s.bgColor, s.bgOpacity));
    hostStyle.setProperty('--cc-blur', `${Number(s.backdropBlur) || 0}px`);
    hostStyle.setProperty('--cc-text', s.textColor || '#f8fafc');
    hostStyle.setProperty('--cc-accent', s.accentColor || '#ff3b5c');
    hostStyle.setProperty('--cc-border-color', s.borderColor || 'rgba(255,255,255,0.16)');
    hostStyle.setProperty('--cc-border-width', `${Number(s.borderWidth) ?? 1}px`);
    hostStyle.setProperty('--cc-radius', `${Number(s.borderRadius) ?? 14}px`);
    hostStyle.setProperty('--cc-shadow', String(Number(s.shadowIntensity) ?? 0.45));
    hostStyle.setProperty('--cc-font-family', s.fontFamily || 'system-ui, sans-serif');
    hostStyle.setProperty('--cc-font-size', `${Number(s.fontSize) || 13}px`);
    hostStyle.setProperty('--cc-max-width', `${Number(s.maxWidth) || 360}px`);
    hostStyle.setProperty('--cc-max-lines', String(Number(s.maxLines) || 4));
    hostStyle.setProperty('--cc-anim-speed', `${Number(s.animationSpeedMs) || 240}ms`);

    this.stageEl.dataset.mode = s.displayMode || 'stack';
    const preset = s.positionPreset || 'bottom-left';
    if (this.liveChatStageEl) {
      this.liveChatStageEl.dataset.side = preset.endsWith('right') ? 'left' : 'right';
    }
    this._applyPositionPreset();
  }

  /**
   * Applies either 3x3 preset positioning or custom player-relative percentage coordinates.
   */
  _applyPositionPreset() {
    const mode = this.settings.displayMode || 'stack';
    if (mode === 'spotlight' || mode === 'danmaku') {
      this.stageEl.removeAttribute('data-preset');
      this.stageEl.style.left = '';
      this.stageEl.style.top = '';
      this.stageEl.style.right = '';
      this.stageEl.style.bottom = '';
      this.stageEl.style.transform = '';
      return;
    }

    const preset = this.settings.positionPreset || 'bottom-left';
    if (preset === 'custom') {
      this.stageEl.dataset.preset = 'custom';
      const rawX = Number(this.settings.customPosition?.xPercent);
      const rawY = Number(this.settings.customPosition?.yPercent);
      let x = Math.min(98, Math.max(2, Number.isFinite(rawX) ? rawX : 4));
      let y = Math.min(98, Math.max(2, Number.isFinite(rawY) ? rawY : 74));

      // Keep stage inside visible player bounds even when window shrinks.
      const playerRect = this.playerEl?.getBoundingClientRect?.();
      const stageRect = this.stageEl?.getBoundingClientRect?.();
      if (playerRect && playerRect.width > 0 && playerRect.height > 0 && stageRect && stageRect.width > 0) {
        const maxXPct = Math.max(2, Math.min(98, ((playerRect.width - stageRect.width) / playerRect.width) * 100));
        const maxYPct = Math.max(2, Math.min(98, ((playerRect.height - stageRect.height) / playerRect.height) * 100));
        x = Math.min(x, maxXPct);
        y = Math.min(y, maxYPct);
      }

      this.stageEl.style.top = `${y}%`;
      this.stageEl.style.left = `${x}%`;
      this.stageEl.style.right = 'auto';
      this.stageEl.style.bottom = 'auto';
      this.stageEl.style.transform = 'none';
    } else {
      this.stageEl.dataset.preset = preset;
      this.stageEl.style.left = '';
      this.stageEl.style.top = '';
      this.stageEl.style.right = '';
      this.stageEl.style.bottom = '';
      this.stageEl.style.transform = '';
    }
  }

  /**
   * Syncs viewport visibility classes for pause, ads, enabled, and controls hover.
   */
  _syncViewportVisibility() {
    const shouldHide =
      !this.settings.enabled ||
      (this.isAdActive && this.settings.hideDuringAds) ||
      (this.isVideoPaused && this.settings.hideOnPause);

    this.viewportEl.classList.toggle('cc-hidden', shouldHide);
    this.viewportEl.classList.toggle('cc-controls-visible', this.areControlsVisible);
    this.viewportEl.classList.toggle('cc-hide-on-controls', Boolean(this.settings.hideOnControlsHover));
  }

  /**
   * Checks whether an entry matches spoiler blur rules (global or keyword list).
   * @param {object} entry
   * @returns {boolean}
   */
  _isSpoiler(entry) {
    if (this.settings.spoilerBlurEnabled) return true;
    const keywords = this.settings.spoilerKeywords;
    if (!Array.isArray(keywords) || keywords.length === 0) return false;
    const hay = `${entry.text || ''} ${entry.fullText || ''}`.toLowerCase();
    return keywords.some((kw) => kw && hay.includes(String(kw).toLowerCase()));
  }

  /**
   * Plays a gentle Web Audio API "bloop" chime for Top Hype comments when enabled.
   */
  _playHypeSound() {
    if (!this.settings.hypeSoundEnabled) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;

      if (!this.audioCtx) {
        this.audioCtx = new AudioCtx();
      }
      if (this.audioCtx.state === 'suspended') {
        this.audioCtx.resume().catch(() => {});
      }

      const now = this.audioCtx.currentTime;
      const vol = Math.min(1, Math.max(0.02, Number(this.settings.hypeSoundVolume) || 0.35)) * 0.22;

      const osc = this.audioCtx.createOscillator();
      const gain = this.audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(523.25, now); // C5
      osc.frequency.exponentialRampToValueAtTime(783.99, now + 0.09); // G5

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(vol, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);

      osc.connect(gain);
      gain.connect(this.audioCtx.destination);
      osc.start(now);
      osc.stop(now + 0.19);
    } catch {
      // Ignore browser autoplay restrictions before user gesture.
    }
  }

  /**
   * Displays a comment entry in the active display mode.
   * @param {object} entry
   * @param {number} durationMs
   * @param {{ isHype?: boolean, isDemo?: boolean }} [meta]
   */
  showEntry(entry, durationMs, meta = {}) {
    if (this.destroyed || !this.settings.enabled) return false;

    const isSecondaryLiveChat = Boolean(meta.isSecondaryLiveChat);
    const targetMap = isSecondaryLiveChat ? this.liveChatItems : this.activeItems;
    const targetStage = isSecondaryLiveChat ? this.liveChatStageEl : this.stageEl;

    const mode = isSecondaryLiveChat
      ? this.settings.liveChatOverlayMode === 'danmaku'
        ? 'danmaku'
        : 'stack'
      : this.settings.displayMode || 'stack';
    const isHype = Boolean(meta.isHype);

    if (mode === 'danmaku') {
      if (!isSecondaryLiveChat || !this.lastShownEntry) {
        this.lastShownEntry = entry;
        this.lastShownAt = Date.now();
      }
      if (isHype) {
        this._playHypeSound();
      }
      this._showDanmaku(entry, durationMs, isHype, { isSecondaryLiveChat });
      return true;
    }

    const maxSlots = Math.max(1, Number(this.settings.maxSimultaneous) || 3);

    if (!isSecondaryLiveChat) {
      const snapshot = [];
      for (const [key, rec] of targetMap.entries()) {
        snapshot.push({
          key,
          entry: rec.entry,
          remainingMs: rec.remainingMs,
          totalMs: rec.totalMs
        });
      }
      const plan = resolveUnifiedEviction(snapshot, entry, maxSlots, mode);
      if (!plan.accept) {
        return false;
      }
      for (const key of plan.evictKeys) {
        this._removeItem(key, mode !== 'pill' && mode !== 'spotlight', targetMap);
      }
    } else {
      while (targetMap.size >= maxSlots) {
        const oldestKey = targetMap.keys().next().value;
        this._removeItem(oldestKey, true, targetMap);
      }
    }

    if (!isSecondaryLiveChat || !this.lastShownEntry) {
      this.lastShownEntry = entry;
      this.lastShownAt = Date.now();
    }
    if (isHype) {
      this._playHypeSound();
    }

    const card = this._buildCardElement(entry, isHype, mode, { isSecondaryLiveChat });
    targetStage.appendChild(card);

    const record = {
      el: card,
      entry,
      map: targetMap,
      totalMs: durationMs,
      remainingMs: durationMs,
      lastTickAt: performance.now(),
      frozen: false,
      timerId: null
    };

    const instanceKey = `${isSecondaryLiveChat ? 'lc_' : ''}${entry.id}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    targetMap.set(instanceKey, record);

    this._attachCardInteractions(instanceKey, record, mode, { isSecondaryLiveChat });
    this._startExpirationTicker(instanceKey, record);
    return true;
  }

  _renderSafeMessageBody(container, entry) {
    const s = this.settings;
    const activeEmotes = s.emotesEnabled && this.emoteMap?.size > 0 ? this.emoteMap : null;

    if (entry?.source === 'live-chat' && Array.isArray(entry.messageRuns) && entry.messageRuns.length > 0) {
      container.textContent = '';
      for (const run of entry.messageRuns) {
        if (!run) continue;
        if (run.type === 'emoji' && run.url) {
          const safeUrl = sanitizeHttpsUrl(run.url);
          if (safeUrl) {
            const img = document.createElement('img');
            img.className = 'cc-emoji-inline';
            img.src = safeUrl;
            img.alt = run.label || '';
            img.loading = 'lazy';
            img.referrerPolicy = 'no-referrer';
            img.addEventListener('error', () => img.replaceWith(document.createTextNode(run.label || '')));
            container.appendChild(img);
            continue;
          }
        }
        if (run.text) {
          if (activeEmotes) {
            renderRichTextNodes(container, run.text, activeEmotes, { height: '1.4em', append: true });
          } else {
            container.appendChild(document.createTextNode(run.text));
          }
        }
      }
      return;
    }

    const rawDisplay = s.stripLeadingTimestamp !== false
      ? stripLeadingRedundantTimestamp(entry.text || '', entry.timestampSec)
      : (entry.lineText || entry.text || '');

    const hasYoutubeEmojis =
      Boolean(entry?.youtubeEmojis && Object.keys(entry.youtubeEmojis).length > 0) ||
      Boolean(Array.isArray(entry?.runs) && entry.runs.some((r) => r?.type === 'emoji'));

    if (activeEmotes || hasYoutubeEmojis) {
      renderRichTextNodes(container, rawDisplay, activeEmotes, {
        height: '1.45em',
        runs: entry?.runs || null,
        youtubeEmojis: entry?.youtubeEmojis || null
      });
    } else {
      container.textContent = rawDisplay;
    }
  }

  /**
   * Builds a safe DOM card element for pill, stack, or spotlight modes (zero innerHTML).
   * @param {object} entry
   * @param {boolean} isHype
   * @param {string} mode
   * @param {{ isSecondaryLiveChat?: boolean }} [options]
   * @returns {HTMLElement}
   */
  _buildCardElement(entry, isHype, mode, options = {}) {
    const s = this.settings;
    const isLiveChat = entry?.source === 'live-chat';
    const isSecondary = Boolean(options.isSecondaryLiveChat);
    const card = document.createElement('article');
    const animClass = `cc-anim-${s.animationType || 'slide-up'}`;
    card.className = `cc-card ${animClass}`;
    if (isHype) card.classList.add('cc-hype');
    if (isSecondary) card.classList.add('cc-card--livechat-compact');
    if (!isSecondary && (mode === 'pill' || mode === 'stack')) card.classList.add('cc-draggable');

    const header = document.createElement('div');
    header.className = 'cc-card-header';

    if (s.showAvatar) {
      const safeAvatar = sanitizeHttpsUrl(entry.avatarUrl);
      if (safeAvatar) {
        const img = document.createElement('img');
        img.className = 'cc-avatar';
        img.src = safeAvatar;
        img.alt = '';
        img.referrerPolicy = 'no-referrer';
        img.addEventListener('error', () => img.replaceWith(this._createAvatarFallback(entry.author)));
        header.appendChild(img);
      } else {
        header.appendChild(this._createAvatarFallback(entry.author));
      }
    }

    if (s.showTimestampBadge) {
      const tsBtn = document.createElement('button');
      tsBtn.type = 'button';
      tsBtn.className = 'cc-ts-badge';
      tsBtn.textContent = entry.timestampFormatted || '0:00';
      tsBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (this.videoEl && Number.isFinite(entry.timestampSec)) {
          this.videoEl.currentTime = entry.timestampSec;
        }
      });
      header.appendChild(tsBtn);
    }

    if (s.showAuthor) {
      const authorEl = document.createElement('span');
      authorEl.className = 'cc-author';
      authorEl.textContent = entry.author || 'Anonymous';
      if (entry.authorColor) {
        authorEl.style.color = entry.authorColor;
      }
      header.appendChild(authorEl);
    }

    const metaRight = document.createElement('div');
    metaRight.className = 'cc-meta-right';

    if (isLiveChat) {
      const chatPill = document.createElement('span');
      chatPill.className = 'cc-badge-pill cc-badge-chat';
      chatPill.textContent = entry.origin === 'twitch-import'
        ? t('importedChatBadge', {}, s.language)
        : t('liveChatBadge', {}, s.language);
      metaRight.appendChild(chatPill);

      if (entry.superChatAmount) {
        const scPill = document.createElement('span');
        scPill.className = 'cc-badge-pill cc-badge-superchat';
        scPill.textContent = entry.superChatAmount;
        metaRight.appendChild(scPill);
      }
      if (entry.isOwner) {
        const ownerPill = document.createElement('span');
        ownerPill.className = 'cc-badge-pill cc-badge-owner';
        ownerPill.textContent = t('liveChatOwnerBadge', {}, s.language);
        metaRight.appendChild(ownerPill);
      } else if (entry.isModerator) {
        const modPill = document.createElement('span');
        modPill.className = 'cc-badge-pill cc-badge-mod';
        modPill.textContent = t('liveChatModBadge', {}, s.language);
        metaRight.appendChild(modPill);
      } else if (entry.isMember) {
        const memPill = document.createElement('span');
        memPill.className = 'cc-badge-pill cc-badge-member';
        memPill.textContent = t('liveChatMemberBadge', {}, s.language);
        metaRight.appendChild(memPill);
      }
    }

    if (s.showPinnedBadge && entry.isPinned) {
      const pin = document.createElement('span');
      pin.className = 'cc-badge-pill';
      setIconAndText(pin, 'pin', t('pinnedBadge', {}, s.language), { size: 12 });
      metaRight.appendChild(pin);
    }

    if (s.showCreatorHeart && entry.isCreatorHearted) {
      const heart = document.createElement('span');
      heart.className = 'cc-badge-pill';
      heart.title = t('creatorHeartTooltip', {}, s.language);
      heart.style.color = '#ff3b5c';
      const heartSvg = createSvgIcon('heart', { size: 12 });
      if (heartSvg) heart.appendChild(heartSvg);
      metaRight.appendChild(heart);
    }

    if (isHype && !isLiveChat) {
      const hypeBadge = document.createElement('span');
      hypeBadge.className = 'cc-badge-pill cc-badge-hype';
      setIconAndText(hypeBadge, 'flame', 'Hype', { size: 12 });
      metaRight.appendChild(hypeBadge);
    }

    if (s.showLikes && !isLiveChat) {
      metaRight.appendChild(this._createLikeButton(entry, s.language));
    }

    if (metaRight.childElementCount > 0) {
      header.appendChild(metaRight);
    }

    card.appendChild(header);

    const bodyWrap = document.createElement('div');
    bodyWrap.className = 'cc-body-wrap';

    const textEl = document.createElement('p');
    textEl.className = 'cc-text';
    this._renderSafeMessageBody(textEl, entry);
    bodyWrap.appendChild(textEl);

    if (this._isSpoiler(entry)) {
      bodyWrap.classList.add('cc-spoiler');
      const spoilerTag = document.createElement('span');
      spoilerTag.className = 'cc-spoiler-tag';
      setIconAndText(spoilerTag, 'shield', t('spoilerHiddenText', {}, s.language), { size: 13 });
      bodyWrap.appendChild(spoilerTag);
    }

    card.appendChild(bodyWrap);

    const actionsBar = document.createElement('div');
    actionsBar.className = 'cc-card-actions';

    const freezePill = document.createElement('span');
    freezePill.className = 'cc-freeze-pill';
    setIconAndText(freezePill, 'pause', t('pausedHoverBadge', {}, s.language), { size: 10 });
    actionsBar.appendChild(freezePill);

    const actionGroup = document.createElement('div');
    actionGroup.className = 'cc-card-action-group';

    if (typeof this.onToggleBookmark === 'function') {
      actionGroup.appendChild(this._createBookmarkButton(entry, s.language, { size: 12 }));
    }

    if (!isLiveChat) {
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'cc-card-action-btn';
      openBtn.title = t('openCommentBtn', {}, s.language);
      openBtn.setAttribute('aria-label', openBtn.title);
      const replySvg = createSvgIcon('reply', { size: 12 });
      if (replySvg) openBtn.appendChild(replySvg);
      const openLabel = document.createElement('span');
      openLabel.textContent = t('openCommentBtn', {}, s.language);
      openBtn.appendChild(openLabel);
      openBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
      openBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
        this.onOpenComment?.(entry, { reply: true });
      });
      actionGroup.appendChild(openBtn);
    }

    if (s.screenshotEnabled !== false) {
      const shotBtn = document.createElement('button');
      shotBtn.type = 'button';
      shotBtn.className = 'cc-card-action-btn cc-shot-btn';
      shotBtn.title = t('screenshotBtnTooltip', {}, s.language);
      shotBtn.setAttribute('aria-label', shotBtn.title);
      const camSvg = createSvgIcon('camera', { size: 12 });
      if (camSvg) shotBtn.appendChild(camSvg);
      shotBtn.addEventListener('pointerdown', (ev) => {
        ev.stopPropagation();
      });
      shotBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
        this.onCaptureScreenshot?.(entry);
      });
      actionGroup.appendChild(shotBtn);
    }

    actionsBar.appendChild(actionGroup);
    card.appendChild(actionsBar);

    const freezeBar = document.createElement('div');
    freezeBar.className = 'cc-freeze-bar';
    const freezeFill = document.createElement('div');
    freezeFill.className = 'cc-freeze-fill';
    freezeBar.appendChild(freezeFill);
    card.appendChild(freezeBar);

    return card;
  }

  _createLikeButton(entry, lang) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cc-like-btn';
    btn.dataset.commentId = entry.commentId || entry.id || '';
    this._renderLikeButtonState(btn, entry, lang);
    btn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
      this.onToggleLike?.(entry);
    });
    return btn;
  }

  _renderLikeButtonState(btn, entry, lang) {
    const liked = Boolean(entry.isLiked);
    btn.classList.toggle('cc-liked', liked);
    const label = liked ? t('unlikeBtnTooltip', {}, lang) : t('likeBtnTooltip', {}, lang);
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.setAttribute('aria-pressed', liked ? 'true' : 'false');
    const countText = Number(entry.likes) > 0 ? String(entry.likesFormatted || entry.likes) : '';
    setIconAndText(btn, 'thumbsUp', countText, { size: 12 });
  }

  syncCommentLikeState(commentId, state) {
    if (this.destroyed || !commentId || !this.shadow) return;
    const lang = this.settings.language || 'pt-BR';
    for (const btn of this.shadow.querySelectorAll('.cc-like-btn')) {
      if (btn.dataset.commentId !== commentId) continue;
      this._renderLikeButtonState(btn, state, lang);
    }
  }

  setBookmarks(bookmarks) {
    this.bookmarks = Array.isArray(bookmarks) ? bookmarks : [];
    if (this.destroyed || !this.shadow) return;
    const lang = this.settings.language || 'pt-BR';
    for (const btn of this.shadow.querySelectorAll('.cc-bookmark-btn')) {
      const entry = btn.__ccEntry;
      if (!entry) continue;
      this._renderBookmarkButtonState(btn, entry, lang, {
        size: Number(btn.dataset.iconSize) || 12,
        showText: btn.dataset.showText === '1'
      });
    }
  }

  _isEntryBookmarked(entry) {
    return Boolean(findMatchingCommentBookmark(this.bookmarks, entry));
  }

  _createBookmarkButton(entry, lang, options = {}) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = options.buttonClass || 'cc-card-action-btn cc-bookmark-btn';
    if (!btn.classList.contains('cc-bookmark-btn')) {
      btn.classList.add('cc-bookmark-btn');
    }
    btn.__ccEntry = entry;
    btn.dataset.iconSize = String(options.size || 12);
    btn.dataset.showText = options.showText ? '1' : '0';
    this._renderBookmarkButtonState(btn, entry, lang, options);
    btn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
      this.onToggleBookmark?.(entry);
    });
    return btn;
  }

  _renderBookmarkButtonState(btn, entry, lang, options = {}) {
    const saved = this._isEntryBookmarked(entry);
    btn.classList.toggle('cc-bookmarked', saved);
    const tooltip = saved ? t('bookmarkedBtnTooltip', {}, lang) : t('bookmarkBtnTooltip', {}, lang);
    btn.title = tooltip;
    btn.setAttribute('aria-label', tooltip);
    btn.setAttribute('aria-pressed', saved ? 'true' : 'false');
    btn.textContent = '';
    const svg = createSvgIcon('bookmark', {
      size: options.size || 12,
      fill: saved ? 'currentColor' : 'none'
    });
    if (svg) btn.appendChild(svg);
    if (options.showText) {
      const span = document.createElement('span');
      span.textContent = saved ? t('bookmarkedLabelShort', {}, lang) : t('bookmarkLabelShort', {}, lang);
      btn.appendChild(span);
    }
  }

  /**
   * Builds a monogram avatar fallback when no HTTPS avatar image is available.
   * @param {string} author
   * @returns {HTMLElement}
   */
  _createAvatarFallback(author) {
    const span = document.createElement('span');
    span.className = 'cc-avatar-fallback';
    const initial = String(author || 'C').trim().charAt(0).toUpperCase() || 'C';
    span.textContent = initial;
    return span;
  }

  /**
   * Launches a Danmaku comment gliding right-to-left on a collision-free lane.
   * @param {object} entry
   * @param {number} durationMs
   * @param {boolean} isHype
   */
  _showDanmaku(entry, durationMs, isHype, options = {}) {
    const isSecondaryLiveChat = Boolean(options.isSecondaryLiveChat);
    const isLiveChat = entry?.source === 'live-chat';
    const targetMap = isSecondaryLiveChat ? this.liveChatItems : this.activeItems;
    const laneTracker = isSecondaryLiveChat ? this.liveChatDanmakuLaneFreeAt : this.danmakuLaneFreeAt;

    const playerRect = this.playerEl.getBoundingClientRect();
    const usableHeight = Math.max(80, playerRect.height * DANMAKU_MAX_VERTICAL_RATIO);
    const maxLanes = Math.max(1, Math.floor((usableHeight - DANMAKU_TOP_MARGIN) / DANMAKU_LANE_HEIGHT));

    const now = performance.now();
    let chosenLane = 0;
    let foundFree = false;
    for (let i = 0; i < maxLanes; i += 1) {
      if ((laneTracker[i] || 0) <= now) {
        chosenLane = i;
        foundFree = true;
        break;
      }
    }
    if (!foundFree) {
      let earliestTime = Infinity;
      for (let i = 0; i < maxLanes; i += 1) {
        const freeAt = laneTracker[i] || 0;
        if (freeAt < earliestTime) {
          earliestTime = freeAt;
          chosenLane = i;
        }
      }
    }

    const itemEl = document.createElement('div');
    itemEl.className = 'cc-danmaku-item';
    if (isHype) itemEl.classList.add('cc-hype');
    if (this._isSpoiler(entry)) itemEl.classList.add('cc-spoiler');

    itemEl.style.top = `${DANMAKU_TOP_MARGIN + chosenLane * DANMAKU_LANE_HEIGHT}px`;

    if (isLiveChat && entry.superChatAmount) {
      const scPill = document.createElement('span');
      scPill.className = 'cc-badge-pill cc-badge-superchat';
      scPill.textContent = entry.superChatAmount;
      itemEl.appendChild(scPill);
    }

    if (this.settings.showTimestampBadge !== false) {
      const tsBtn = document.createElement('button');
      tsBtn.type = 'button';
      tsBtn.className = 'cc-ts-badge';
      tsBtn.textContent = entry.timestampFormatted || '0:00';
      tsBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (this.videoEl && Number.isFinite(entry.timestampSec)) {
          this.videoEl.currentTime = entry.timestampSec;
        }
      });
      itemEl.appendChild(tsBtn);
    }
    if (this.settings.showAuthor) {
      const auth = document.createElement('strong');
      auth.textContent = `${entry.author}:`;
      if (entry.authorColor) {
        auth.style.color = entry.authorColor;
      }
      itemEl.appendChild(auth);
    }
    const textSpan = document.createElement('span');
    textSpan.className = 'cc-danmaku-text';
    this._renderSafeMessageBody(textSpan, entry);
    itemEl.appendChild(textSpan);

    if (this.settings.showLikes && !isLiveChat) {
      itemEl.appendChild(this._createLikeButton(entry, this.settings.language));
    }

    const dmActions = document.createElement('span');
    dmActions.className = 'cc-dm-actions';

    if (typeof this.onToggleBookmark === 'function') {
      dmActions.appendChild(this._createBookmarkButton(entry, this.settings.language, { size: 11 }));
    }

    if (!isLiveChat) {
      const dmOpenBtn = document.createElement('button');
      dmOpenBtn.type = 'button';
      dmOpenBtn.className = 'cc-card-action-btn';
      dmOpenBtn.title = t('openCommentBtn', {}, this.settings.language);
      dmOpenBtn.setAttribute('aria-label', dmOpenBtn.title);
      const dmReplySvg = createSvgIcon('reply', { size: 11 });
      if (dmReplySvg) dmOpenBtn.appendChild(dmReplySvg);
      dmOpenBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
        this.onOpenComment?.(entry, { reply: true });
      });
      dmActions.appendChild(dmOpenBtn);
    }

    if (this.settings.screenshotEnabled !== false) {
      const dmShotBtn = document.createElement('button');
      dmShotBtn.type = 'button';
      dmShotBtn.className = 'cc-card-action-btn';
      dmShotBtn.title = t('screenshotBtnTooltip', {}, this.settings.language);
      dmShotBtn.setAttribute('aria-label', dmShotBtn.title);
      const dmCamSvg = createSvgIcon('camera', { size: 11 });
      if (dmCamSvg) dmShotBtn.appendChild(dmCamSvg);
      dmShotBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
        this.onCaptureScreenshot?.(entry);
      });
      dmActions.appendChild(dmShotBtn);
    }
    itemEl.appendChild(dmActions);

    this.danmakuLayerEl.appendChild(itemEl);

    const itemWidth = itemEl.getBoundingClientRect().width || 240;
    const travelPx = playerRect.width + itemWidth + 40;
    const travelMs = Math.max(5500, Math.min(13000, durationMs + 2800));

    const laneHoldMs = travelMs * ((itemWidth + 48) / Math.max(1, travelPx));
    laneTracker[chosenLane] = now + laneHoldMs;

    const animation = itemEl.animate(
      [
        { transform: 'translateX(0px)' },
        { transform: `translateX(-${travelPx}px)` }
      ],
      {
        duration: travelMs,
        easing: 'linear',
        fill: 'forwards'
      }
    );

    if (this.isVideoPaused) {
      animation.pause();
    }

    const instanceKey = `dm_${isSecondaryLiveChat ? 'lc_' : ''}${entry.id}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const record = {
      el: itemEl,
      entry,
      map: targetMap,
      totalMs: travelMs,
      remainingMs: travelMs,
      lastTickAt: now,
      frozen: false,
      timerId: null,
      animation,
      laneIndex: chosenLane
    };
    targetMap.set(instanceKey, record);

    animation.onfinish = () => {
      this._removeItem(instanceKey, false, targetMap);
    };

    itemEl.addEventListener('pointerenter', () => {
      if (!this.settings.hoverToFreeze) return;
      record.frozen = true;
      animation.pause();
    });
    itemEl.addEventListener('pointerleave', () => {
      record.frozen = false;
      if (!this.isVideoPaused) {
        animation.play();
      }
    });
    itemEl.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this._handleCardClick(entry);
    });
  }

  /**
   * Attaches hover-to-freeze, click actions, and Drag & Drop (for pill/stack) to a card.
   * @param {string} key
   * @param {object} record
   * @param {string} mode
   */
  _attachCardInteractions(key, record, mode, options = {}) {
    const card = record.el;
    const fillEl = card.querySelector('.cc-freeze-fill');
    const isSecondary = Boolean(options.isSecondaryLiveChat);

    card.addEventListener('pointerenter', () => {
      if (!this.settings.hoverToFreeze) return;
      record.frozen = true;
      card.classList.add('cc-frozen');
      if (fillEl) {
        const pct = Math.max(0, Math.min(100, (record.remainingMs / record.totalMs) * 100));
        fillEl.style.transform = `scaleX(${pct / 100})`;
      }
    });

    card.addEventListener('pointerleave', () => {
      record.frozen = false;
      record.lastTickAt = performance.now();
      card.classList.remove('cc-frozen');
    });

    // Drag & Drop for pill & stack, distinguishing drag (>5px) from click.
    let didDrag = false;
    if (!isSecondary && (mode === 'pill' || mode === 'stack')) {
      card.addEventListener('pointerdown', (downEv) => {
        if (downEv.button !== 0) return;
        if (
          downEv.target instanceof HTMLElement &&
          downEv.target.closest('.cc-ts-badge, .cc-like-btn, .cc-card-action-btn, .cc-card-actions')
        ) {
          return;
        }

        const startX = downEv.clientX;
        const startY = downEv.clientY;
        const playerRect = this.playerEl.getBoundingClientRect();
        const stageRect = this.stageEl.getBoundingClientRect();
        const originLeft = stageRect.left - playerRect.left;
        const originTop = stageRect.top - playerRect.top;
        let dragging = false;

        const onMove = (moveEv) => {
          const dx = moveEv.clientX - startX;
          const dy = moveEv.clientY - startY;
          if (!dragging && Math.hypot(dx, dy) > 6) {
            dragging = true;
            didDrag = true;
            record.frozen = true;
            this.dragHudEl.classList.add('cc-visible');
          }
          if (!dragging) return;

          const curStageRect = this.stageEl.getBoundingClientRect();
          const minLeftPx = playerRect.width * 0.02;
          const minTopPx = playerRect.height * 0.02;
          const maxLeft = Math.max(minLeftPx, Math.min(playerRect.width * 0.98, playerRect.width - curStageRect.width));
          const maxTop = Math.max(minTopPx, Math.min(playerRect.height * 0.98, playerRect.height - curStageRect.height));

          const clampedLeft = Math.min(maxLeft, Math.max(minLeftPx, originLeft + dx));
          const clampedTop = Math.min(maxTop, Math.max(minTopPx, originTop + dy));

          const xPct = Math.min(98, Math.max(2, Math.round((clampedLeft / Math.max(1, playerRect.width)) * 1000) / 10));
          const yPct = Math.min(98, Math.max(2, Math.round((clampedTop / Math.max(1, playerRect.height)) * 1000) / 10));

          this.stageEl.dataset.preset = 'custom';
          this.stageEl.style.left = `${xPct}%`;
          this.stageEl.style.top = `${yPct}%`;
          this.stageEl.style.right = 'auto';
          this.stageEl.style.bottom = 'auto';
          this.stageEl.style.transform = 'none';

          this.dragHudEl.textContent = `X: ${xPct.toFixed(1)}% | Y: ${yPct.toFixed(1)}%`;
        };

        const onUp = () => {
          this._dragAbort?.abort();
          this._dragAbort = null;
          if (this.destroyed) return;

          this.dragHudEl.classList.remove('cc-visible');
          record.frozen = false;
          record.lastTickAt = performance.now();

          if (dragging) {
            const xPercent = Number.parseFloat(this.stageEl.style.left) || 4;
            const yPercent = Number.parseFloat(this.stageEl.style.top) || 74;
            this.onSaveSettings?.({
              positionPreset: 'custom',
              customPosition: { xPercent, yPercent }
            });
            setTimeout(() => {
              didDrag = false;
            }, 50);
          }
        };

        this._dragAbort?.abort();
        this._dragAbort = new AbortController();
        const dragSig = this._dragAbort.signal;
        window.addEventListener('pointermove', onMove, { signal: dragSig });
        window.addEventListener('pointerup', onUp, { once: true, signal: dragSig });
        window.addEventListener('pointercancel', onUp, { once: true, signal: dragSig });
      });
    }

    card.addEventListener('click', () => {
      if (didDrag) return;
      this._handleCardClick(record.entry);
    });
  }

  /**
   * Drives per-card remaining time countdown, respecting hover-to-freeze and pause.
   * @param {string} key
   * @param {object} record
   */
  _startExpirationTicker(key, record) {
    const targetMap = record.map || this.activeItems;
    const fillEl = record.el.querySelector('.cc-freeze-fill');
    record.timerId = setInterval(() => {
      if (this.destroyed || !targetMap.has(key)) {
        clearInterval(record.timerId);
        return;
      }
      const now = performance.now();
      const elapsed = now - record.lastTickAt;
      record.lastTickAt = now;

      if (record.frozen) {
        return;
      }

      record.remainingMs -= elapsed;
      if (fillEl) {
        const pct = Math.max(0, Math.min(100, (record.remainingMs / record.totalMs) * 100));
        fillEl.style.transform = `scaleX(${pct / 100})`;
      }

      if (record.remainingMs <= 0) {
        this._removeItem(key, true, targetMap);
      }
    }, 100);
  }

  /**
   * Removes an item smoothly (with leave animation) or immediately.
   * @param {string} key
   * @param {boolean} animate
   * @param {Map<string, any>} [targetMap]
   */
  _removeItem(key, animate, targetMap = this.activeItems) {
    const record = targetMap.get(key);
    if (!record) return;

    if (record.timerId !== null) {
      clearInterval(record.timerId);
      record.timerId = null;
    }
    targetMap.delete(key);

    if (!animate || this.settings.animationType === 'none') {
      if (record.animation) record.animation.cancel();
      record.el.remove();
      return;
    }

    record.el.classList.add('cc-leaving');
    const tid = setTimeout(() => {
      this._leavingTimers.delete(tid);
      record.el.remove();
    }, 190);
    this._leavingTimers.add(tid);
  }

  /**
   * Executes configured clickAction when user clicks a comment card.
   * @param {object} entry
   */
  _handleCardClick(entry) {
    const action = this.settings.clickAction || 'scroll-to-comment';
    if (action === 'none') return;

    if (action === 'expand') {
      this._openExpandPopover(entry);
      return;
    }

    if (action === 'scroll-to-comment') {
      if (entry?.source === 'live-chat') {
        if (this.videoEl && Number.isFinite(entry.timestampSec)) {
          this.videoEl.currentTime = entry.timestampSec;
        }
        return;
      }
      const isDemo = Boolean(entry?.isDemo) || String(entry?.commentId || entry?.id || '').startsWith('demo_');
      if (isDemo) {
        this.onDemoAction?.(entry);
        return;
      }
      const scrollTarget = () => {
        const commentsSection =
          document.querySelector('ytd-comments#comments') ||
          document.querySelector('#comments');
        if (commentsSection) {
          commentsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      };

      if (document.fullscreenElement) {
        document.exitFullscreen().then(scrollTarget).catch(scrollTarget);
      } else {
        scrollTarget();
      }
    }
  }

  /**
   * Opens an isolated Shadow DOM popover displaying the full comment text.
   * @param {object} entry
   */
  _openExpandPopover(entry) {
    const prev = this.viewportEl.querySelector('.cc-popover-backdrop');
    if (prev) prev.remove();

    const backdrop = document.createElement('div');
    backdrop.className = 'cc-popover-backdrop';

    const box = document.createElement('div');
    box.className = 'cc-popover';

    const titleRow = document.createElement('div');
    titleRow.className = 'cc-card-header';

    const tsBtn = document.createElement('button');
    tsBtn.type = 'button';
    tsBtn.className = 'cc-ts-badge';
    tsBtn.textContent = entry.timestampFormatted || '0:00';
    tsBtn.addEventListener('click', () => {
      if (this.videoEl && Number.isFinite(entry.timestampSec)) {
        this.videoEl.currentTime = entry.timestampSec;
      }
    });

    const author = document.createElement('strong');
    author.className = 'cc-author';
    author.textContent = entry.author || 'Anonymous';

    const metaRight = document.createElement('span');
    metaRight.className = 'cc-meta-right';
    metaRight.appendChild(this._createLikeButton(entry, this.settings.language));

    titleRow.appendChild(tsBtn);
    titleRow.appendChild(author);
    titleRow.appendChild(metaRight);

    const rawFullText = entry.fullText || entry.text || '';
    const displayFullText =
      this.settings.stripLeadingTimestamp !== false
        ? stripLeadingRedundantTimestamp(rawFullText, entry.timestampSec) || rawFullText
        : rawFullText;

    const body = document.createElement('p');
    body.className = 'cc-popover-fulltext';
    const activeEmotes = this.settings.emotesEnabled && this.emoteMap?.size > 0 ? this.emoteMap : null;
    const hasYoutubeEmojis =
      Boolean(entry?.youtubeEmojis && Object.keys(entry.youtubeEmojis).length > 0) ||
      Boolean(Array.isArray(entry?.runs) && entry.runs.some((r) => r?.type === 'emoji'));
    if (activeEmotes || hasYoutubeEmojis) {
      renderRichTextNodes(body, displayFullText, activeEmotes, {
        height: '1.45em',
        runs: entry?.runs || entry?.messageRuns || null,
        youtubeEmojis: entry?.youtubeEmojis || null
      });
    } else {
      body.textContent = displayFullText;
    }

    const lang = this.settings.language || 'pt-BR';
    const actions = document.createElement('div');
    actions.className = 'cc-popover-actions';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'cc-btn';
    setIconAndText(copyBtn, 'copy', t('copyTextBtn', {}, lang), { size: 12 });
    let copyResetTimer = null;
    copyBtn.addEventListener('click', () => {
      navigator.clipboard?.writeText(displayFullText).then(() => {
        setIconAndText(copyBtn, 'check', t('copiedNotice', {}, lang), { size: 12 });
        clearTimeout(copyResetTimer);
        copyResetTimer = setTimeout(() => {
          setIconAndText(copyBtn, 'copy', t('copyTextBtn', {}, lang), { size: 12 });
        }, 1600);
      }).catch(() => {});
    });
    actions.appendChild(copyBtn);

    if (this.settings.screenshotEnabled !== false && typeof this.onCaptureScreenshot === 'function') {
      const presetSelect = document.createElement('select');
      presetSelect.className = 'cc-shot-preset-select';
      presetSelect.setAttribute('aria-label', t('screenshotModeLabel', {}, lang));
      const presets = [
        { val: 'video-frame', key: 'screenshotQuickVideo' },
        { val: 'dark', key: 'screenshotQuickDark' },
        { val: 'light', key: 'screenshotQuickLight' },
        { val: 'transparent', key: 'screenshotQuickTransparent' }
      ];
      for (const p of presets) {
        const opt = document.createElement('option');
        opt.value = p.val;
        opt.textContent = t(p.key, {}, lang);
        presetSelect.appendChild(opt);
      }
      presetSelect.value =
        this.settings.screenshotMode === 'card-only'
          ? (this.settings.screenshotCardTheme || 'dark')
          : 'video-frame';

      const resolveOverride = (val) =>
        val === 'video-frame'
          ? { screenshotMode: 'video-frame' }
          : { screenshotMode: 'card-only', screenshotCardTheme: val };

      presetSelect.addEventListener('change', () => {
        this.onSaveSettings?.(resolveOverride(presetSelect.value));
      });
      actions.appendChild(presetSelect);

      const shotBtn = document.createElement('button');
      shotBtn.type = 'button';
      shotBtn.className = 'cc-btn';
      setIconAndText(shotBtn, 'camera', t('capturePrintBtn', {}, lang), { size: 12 });
      shotBtn.addEventListener('click', () => {
        clearTimeout(copyResetTimer);
        const override = resolveOverride(presetSelect.value);
        backdrop.remove();
        this.onCaptureScreenshot(entry, override);
      });
      actions.appendChild(shotBtn);
    }

    const jumpBtn = document.createElement('button');
    jumpBtn.type = 'button';
    jumpBtn.className = 'cc-btn cc-btn-accent';
    setIconAndText(jumpBtn, 'play', entry.timestampFormatted || '0:00', { size: 12 });
    jumpBtn.addEventListener('click', () => {
      clearTimeout(copyResetTimer);
      if (this.videoEl && Number.isFinite(entry.timestampSec)) {
        this.videoEl.currentTime = entry.timestampSec;
      }
      backdrop.remove();
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'cc-btn';
    closeBtn.setAttribute('aria-label', 'Close');
    const closeSvg = createSvgIcon('close', { size: 14 });
    if (closeSvg) closeBtn.appendChild(closeSvg);
    closeBtn.addEventListener('click', () => {
      clearTimeout(copyResetTimer);
      backdrop.remove();
    });

    if (typeof this.onToggleBookmark === 'function') {
      actions.appendChild(
        this._createBookmarkButton(entry, lang, {
          size: 12,
          showText: true,
          buttonClass: 'cc-btn cc-bookmark-btn'
        })
      );
    }

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'cc-btn';
    setIconAndText(openBtn, 'reply', t('openCommentBtn', {}, lang), { size: 12 });
    openBtn.addEventListener('click', () => {
      clearTimeout(copyResetTimer);
      backdrop.remove();
      this.onOpenComment?.(entry, { reply: true });
    });
    actions.appendChild(openBtn);

    actions.appendChild(jumpBtn);
    actions.appendChild(closeBtn);

    box.appendChild(titleRow);
    box.appendChild(body);
    box.appendChild(actions);
    backdrop.appendChild(box);

    backdrop.addEventListener('click', (ev) => {
      if (ev.target === backdrop) backdrop.remove();
    });

    this.viewportEl.appendChild(backdrop);
    logger.debug('overlay', `Opened expanded comment popover for ${entry.id}`);
  }

  /**
   * Returns the latest visible entry, or the last entry shown within 10s.
   * @returns {object | null}
   */
  getCaptureTargetEntry() {
    if (this.activeItems.size > 0) {
      const records = Array.from(this.activeItems.values());
      const latest = records[records.length - 1];
      if (latest?.entry) return latest.entry;
    }
    if (this.liveChatItems.size > 0) {
      const records = Array.from(this.liveChatItems.values());
      const latest = records[records.length - 1];
      if (latest?.entry) return latest.entry;
    }
    if (this.lastShownEntry && Date.now() - this.lastShownAt <= 10000) {
      return this.lastShownEntry;
    }
    return null;
  }

  /**
   * Unmounts #chronochat-root and cleans up observers, listeners, timers, and AudioContext.
   */
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;

    this._dragAbort?.abort();
    this._dragAbort = null;
    for (const tid of this._leavingTimers) {
      clearTimeout(tid);
    }
    this._leavingTimers.clear();

    this.clearActive();
    this.clearLiveChatActive();
    this._classObserver?.disconnect();
    this._resizeObserver?.disconnect();
    document.removeEventListener('fullscreenchange', this._onFullscreenChange);

    if (this.audioCtx && this.audioCtx.state !== 'closed') {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }

    this.lastShownEntry = null;
    this.bookmarks = [];
    this.emoteMap = null;
    this.hostEl?.remove();
  }
}
