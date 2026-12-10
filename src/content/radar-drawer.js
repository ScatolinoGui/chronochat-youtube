/**
 * ChronoChat Radar Drawer & Quick Timestamp Inserter.
 *
 * - Adds a Radar button + timestamp counter badge in .ytp-right-controls.
 * - Renders a sliding Shadow DOM side drawer (#chronochat-radar-root) inside #movie_player
 *   with instant search, filters, click-to-seek (timestamp - 1s), and peak jumping.
 * - Observes YouTube comment boxes (ytd-commentbox #contenteditable-root) to insert the
 *   current playback timestamp at the caret.
 * - Strict XSS safety: zero innerHTML anywhere.
 */

import {
  CUT_TOP_COUNT_OPTIONS,
  SUPPORTED_FPS,
  detectHighlightCuts,
  exportCmx3600Edl,
  exportCutsCsv,
  exportFcp7Xml,
  exportYouTubeChapters
} from '../shared/cut-exporter.js';
import { t } from '../shared/i18n.js';
import { createSvgIcon, setIconAndText } from '../shared/icons.js';
import {
  findActiveTimelineIndex,
  formatTimestamp,
  sanitizeHttpsUrl
} from '../shared/timestamp-parser.js';

const RADAR_ROOT_ID = 'chronochat-radar-root';
const RADAR_BTN_CLASS = 'chronochat-radar-btn';
const QUICK_TS_ATTR = 'data-chronochat-quick-ts';
const SVG_NS = 'http://www.w3.org/2000/svg';

function buildDrawerStyles() {
  return `
    :host {
      all: initial;
      position: absolute;
      inset: 0;
      z-index: 120;
      pointer-events: none;
      overflow: hidden;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      color: #f8fafc;
    }

    *,
    *::before,
    *::after {
      box-sizing: border-box;
    }

    .cc-drawer-backdrop {
      position: absolute;
      inset: 0;
      background: rgba(0, 0, 0, 0.35);
      opacity: 0;
      pointer-events: none;
      transition: opacity 200ms ease;
    }

    .cc-drawer-backdrop.cc-open {
      opacity: 1;
      pointer-events: auto;
    }

    .cc-drawer {
      position: absolute;
      top: 10px;
      right: 10px;
      bottom: var(--cc-drawer-bottom, 78px);
      width: min(370px, calc(100% - 20px));
      background: rgba(13, 17, 26, 0.96);
      border: 1px solid #1e2636;
      border-radius: 12px;
      overflow: hidden;
      backdrop-filter: blur(18px);
      -webkit-backdrop-filter: blur(18px);
      box-shadow: 0 12px 36px rgba(0, 0, 0, 0.72);
      display: flex;
      flex-direction: column;
      transform: translateX(calc(100% + 16px));
      transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
      pointer-events: auto;
    }

    .cc-drawer.cc-open {
      transform: translateX(0);
    }

    .cc-drawer-head {
      flex-shrink: 0;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 12px 14px 10px;
      border-bottom: 1px solid #1e2636;
    }

    .cc-title-wrap {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .cc-title {
      font-size: 14px;
      font-weight: 700;
      margin: 0;
    }

    .cc-count-pill {
      background: var(--cc-accent, #ff3b5c);
      color: #ffffff;
      font-size: 11px;
      font-weight: 700;
      padding: 2px 7px;
      border-radius: 999px;
    }

    .cc-close-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: rgba(255, 255, 255, 0.08);
      border: 1px solid rgba(255, 255, 255, 0.14);
      color: #f8fafc;
      border-radius: 8px;
      width: 28px;
      height: 28px;
      cursor: pointer;
    }
    .cc-close-btn:hover {
      background: rgba(255, 255, 255, 0.16);
    }

    .cc-toolbar {
      flex-shrink: 0;
      padding: 10px 14px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    }

    .cc-search {
      width: 100%;
      background: rgba(255, 255, 255, 0.07);
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 8px;
      padding: 8px 10px;
      color: #f8fafc;
      font-size: 12.5px;
      outline: none;
    }
    .cc-search:focus {
      border-color: var(--cc-accent, #ff3b5c);
    }

    .cc-filters {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }

    .cc-filter-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      min-height: 26px;
      background: rgba(255, 255, 255, 0.07);
      border: 1px solid rgba(255, 255, 255, 0.12);
      color: #cbd5e1;
      border-radius: 999px;
      padding: 4px 10px;
      font-size: 11px;
      font-weight: 600;
      line-height: 1.2;
      cursor: pointer;
      transition: background 140ms ease, border-color 140ms ease, color 140ms ease;
    }
    .cc-filter-btn:hover {
      border-color: rgba(255, 255, 255, 0.24);
      color: #eef2f8;
    }
    .cc-filter-btn.cc-active {
      background: var(--cc-accent);
      border-color: var(--cc-accent);
      color: #ffffff;
    }
    .cc-follow-btn.cc-active {
      background: color-mix(in srgb, var(--cc-accent) 18%, transparent);
      border-color: var(--cc-accent);
      color: #eef2f8;
    }

    .cc-hype-jump-btn {
      width: 100%;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      border: 1px solid color-mix(in srgb, var(--cc-accent) 40%, #1e2636);
      background: #131823;
      color: #eef2f8;
      border-radius: 8px;
      padding: 7px 10px;
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
      text-align: center;
      transition: background 140ms ease, border-color 140ms ease;
    }
    .cc-hype-jump-btn svg {
      color: var(--cc-accent);
    }
    .cc-hype-jump-btn:hover {
      background: color-mix(in srgb, var(--cc-accent) 16%, #131823);
      border-color: var(--cc-accent);
    }

    .cc-list {
      position: relative;
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: 8px 10px 24px 12px;
      scroll-padding-top: 8px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      scrollbar-width: thin;
      scrollbar-color: rgba(255, 255, 255, 0.2) transparent;
    }
    .cc-list::-webkit-scrollbar,
    .cc-cuts-list::-webkit-scrollbar {
      width: 6px;
    }
    .cc-list::-webkit-scrollbar-track,
    .cc-cuts-list::-webkit-scrollbar-track {
      background: transparent;
    }
    .cc-list::-webkit-scrollbar-thumb,
    .cc-cuts-list::-webkit-scrollbar-thumb {
      background: rgba(255, 255, 255, 0.2);
      border-radius: 999px;
    }
    .cc-list::-webkit-scrollbar-thumb:hover,
    .cc-cuts-list::-webkit-scrollbar-thumb:hover {
      background: rgba(255, 255, 255, 0.34);
    }
    .cc-list::-webkit-scrollbar-button,
    .cc-cuts-list::-webkit-scrollbar-button {
      display: none;
      width: 0;
      height: 0;
    }

    .cc-item {
      background: rgba(255, 255, 255, 0.05);
      border: 1px solid rgba(255, 255, 255, 0.09);
      border-radius: 10px;
      padding: 9px 11px;
      cursor: pointer;
      display: flex;
      flex-direction: column;
      gap: 5px;
      text-align: left;
      color: inherit;
      transition: background 160ms ease, border-color 160ms ease, box-shadow 160ms ease;
    }
    .cc-item:hover {
      background: rgba(255, 255, 255, 0.11);
      border-color: rgba(255, 255, 255, 0.22);
    }
    .cc-item.cc-radar-item--active {
      background: color-mix(in srgb, var(--cc-accent) 12%, transparent);
      border-color: color-mix(in srgb, var(--cc-accent) 45%, transparent);
      box-shadow: inset 3px 0 0 var(--cc-accent);
    }
    .cc-now-badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      background: color-mix(in srgb, var(--cc-accent) 16%, transparent);
      border: 1px solid color-mix(in srgb, var(--cc-accent) 42%, transparent);
      color: var(--cc-accent);
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 0.03em;
      padding: 1px 6px;
      border-radius: 999px;
      flex-shrink: 0;
      white-space: nowrap;
    }
    .cc-now-badge::before {
      content: '';
      width: 5px;
      height: 5px;
      border-radius: 50%;
      background: var(--cc-accent);
      flex-shrink: 0;
    }

    .cc-item-top {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 11.5px;
      min-width: 0;
    }

    .cc-item-avatar {
      width: 18px;
      height: 18px;
      border-radius: 50%;
      object-fit: cover;
      flex-shrink: 0;
    }

    .cc-item-time {
      background: var(--cc-accent);
      color: #ffffff;
      border-radius: 5px;
      padding: 1px 6px;
      font-weight: 700;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      font-size: 11px;
      flex-shrink: 0;
    }

    .cc-item-author {
      font-weight: 700;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      flex: 1;
    }

    .cc-item-meta {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      color: #cbd5e1;
      flex-shrink: 0;
    }
    .cc-meta-chip {
      display: inline-flex;
      align-items: center;
      gap: 3px;
    }
    .cc-meta-heart {
      color: #ff3b5c;
    }
    .cc-item-like-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 7px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: rgba(255, 255, 255, 0.06);
      color: #cbd5e1;
      font-family: inherit;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      flex-shrink: 0;
      transition: border-color 140ms ease, background 140ms ease, color 140ms ease;
    }
    .cc-item-like-btn:hover {
      border-color: var(--cc-accent);
      background: color-mix(in srgb, var(--cc-accent) 14%, transparent);
      color: #eef2f8;
    }
    .cc-item-like-btn.cc-liked {
      border-color: var(--cc-accent);
      background: color-mix(in srgb, var(--cc-accent) 22%, transparent);
      color: var(--cc-accent);
    }

    .cc-item-foot {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 6px;
      margin-top: 2px;
    }
    .cc-item-action-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.12);
      background: rgba(255, 255, 255, 0.04);
      color: #8f9bb3;
      font-family: inherit;
      font-size: 10.5px;
      font-weight: 600;
      cursor: pointer;
      transition: color 140ms ease, background 140ms ease, border-color 140ms ease;
    }
    .cc-item:hover .cc-item-action-btn {
      color: #cbd5e1;
    }
    .cc-item-action-btn:hover {
      background: var(--cc-accent, #ff3b5c);
      border-color: var(--cc-accent, #ff3b5c);
      color: #ffffff !important;
    }

    .cc-item-text {
      margin: 0;
      font-size: 12.5px;
      line-height: 1.4;
      color: #e2e8f0;
      word-break: break-word;
    }

    .cc-item-text.cc-blur {
      filter: blur(4px);
    }
    .cc-item:hover .cc-item-text.cc-blur {
      filter: blur(0);
    }

    .cc-resume-sync-btn {
      position: absolute;
      bottom: 12px;
      left: 50%;
      transform: translateX(-50%);
      z-index: 5;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      border: 1px solid var(--cc-accent, #ff3b5c);
      background: rgba(13, 17, 26, 0.94);
      color: #eef2f8;
      border-radius: 999px;
      padding: 6px 13px;
      font-size: 11.5px;
      font-weight: 700;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.72);
      cursor: pointer;
      white-space: nowrap;
      transition: background 140ms ease, transform 140ms ease;
    }
    .cc-resume-sync-btn:hover {
      background: var(--cc-accent, #ff3b5c);
      color: #ffffff;
    }
    .cc-resume-sync-btn[hidden] {
      display: none;
    }

    .cc-empty {
      text-align: center;
      color: #94a3b8;
      font-size: 12.5px;
      padding: 28px 12px;
    }

    .cc-tabs {
      flex-shrink: 0;
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 4px;
      padding: 6px 14px 0;
      border-bottom: 1px solid #1e2636;
      background: #0d111a;
    }
    .cc-tabs[hidden] {
      display: none;
    }
    .cc-tab-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      background: transparent;
      border: none;
      border-bottom: 2px solid transparent;
      color: #8f9bb3;
      padding: 7px 6px 9px;
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
      transition: color 140ms ease, border-color 140ms ease;
    }
    .cc-tab-btn:hover {
      color: #eef2f8;
    }
    .cc-tab-btn.cc-active {
      color: #eef2f8;
      border-bottom-color: var(--cc-accent, #ff3b5c);
    }

    .cc-view-panel {
      position: relative;
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
    }
    .cc-view-panel[hidden] {
      display: none;
    }

    .cc-editor-controls {
      flex-shrink: 0;
      min-width: 0;
      width: 100%;
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 7px;
      border-bottom: 1px solid #1e2636;
      background: #131823;
    }
    .cc-ed-row {
      display: grid;
      grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr) minmax(0, 0.9fr) minmax(0, 0.9fr);
      gap: 6px;
      width: 100%;
      min-width: 0;
    }
    .cc-ed-row-2 {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      width: 100%;
      min-width: 0;
    }
    .cc-ed-field {
      display: flex;
      flex-direction: column;
      gap: 3px;
      min-width: 0;
    }
    .cc-ed-field label {
      font-size: 10px;
      font-weight: 700;
      color: #8f9bb3;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .cc-ed-field select,
    .cc-ed-field input[type="number"],
    .cc-ed-sort-select {
      width: 100%;
      min-width: 0;
      box-sizing: border-box;
      background: #0d111a;
      color: #eef2f8;
      border: 1px solid #1e2636;
      border-radius: 6px;
      padding: 4px 5px;
      font-size: 11px;
      font-weight: 600;
      outline: none;
    }
    .cc-ed-sort-select {
      flex: 1 1 130px;
      width: auto;
    }
    .cc-ed-field select:focus,
    .cc-ed-field input[type="number"]:focus,
    .cc-ed-sort-select:focus {
      border-color: var(--cc-accent, #ff3b5c);
    }
    .cc-ed-intro-check {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 11px;
      color: #cbd5e1;
      cursor: pointer;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .cc-ed-intro-check input {
      accent-color: var(--cc-accent, #ff3b5c);
      margin: 0;
    }

    .cc-cuts-list {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: 8px 10px 14px 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      scrollbar-width: thin;
      scrollbar-color: rgba(255, 255, 255, 0.2) transparent;
    }
    .cc-cut-card {
      background: #131823;
      border: 1px solid #1e2636;
      border-radius: 9px;
      padding: 8px 10px;
      display: flex;
      flex-direction: column;
      gap: 6px;
      transition: border-color 140ms ease, opacity 140ms ease;
    }
    .cc-cut-card.cc-cut-unchecked {
      opacity: 0.48;
    }
    .cc-cut-top {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }
    .cc-cut-check {
      accent-color: var(--cc-accent, #ff3b5c);
      width: 14px;
      height: 14px;
      cursor: pointer;
      flex-shrink: 0;
    }
    .cc-cut-seek {
      border: none;
      background: var(--cc-accent, #ff3b5c);
      color: #ffffff;
      border-radius: 5px;
      padding: 2px 6px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      font-size: 11px;
      font-weight: 700;
      cursor: pointer;
      flex-shrink: 0;
    }
    .cc-cut-seek:hover {
      filter: brightness(1.12);
    }
    .cc-cut-range {
      font-size: 10px;
      color: #8f9bb3;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      flex: 1;
    }
    .cc-cut-stats {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      font-size: 10.5px;
      color: #cbd5e1;
      flex-shrink: 0;
    }
    .cc-cut-title-input {
      width: 100%;
      background: #0d111a;
      color: #eef2f8;
      border: 1px solid #1e2636;
      border-radius: 6px;
      padding: 5px 8px;
      font-size: 12px;
      font-weight: 600;
      outline: none;
    }
    .cc-cut-title-input:focus {
      border-color: var(--cc-accent, #ff3b5c);
    }
    .cc-cut-sub {
      font-size: 11px;
      color: #8f9bb3;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      flex: 1;
    }
    .cc-cut-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .cc-cut-summary-btn {
      border: 1px solid #1e2636;
      background: #0d111a;
      color: #eef2f8;
      border-radius: 6px;
      padding: 2px 7px;
      font-size: 10.5px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .cc-cut-summary-btn:hover {
      border-color: var(--cc-accent, #ff3b5c);
    }

    .cc-editor-footer {
      flex-shrink: 0;
      padding: 10px 12px 12px;
      border-top: 1px solid #1e2636;
      background: #0d111a;
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 6px;
    }
    .cc-export-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      border: 1px solid #1e2636;
      background: #131823;
      color: #eef2f8;
      border-radius: 7px;
      padding: 7px 8px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      transition: border-color 140ms ease, background 140ms ease;
    }
    .cc-export-btn:hover {
      border-color: var(--cc-accent, #ff3b5c);
      background: #1a2130;
    }
    .cc-export-btn.cc-primary {
      background: color-mix(in srgb, var(--cc-accent) 16%, transparent);
      border-color: color-mix(in srgb, var(--cc-accent) 45%, transparent);
    }
  `;
}

function buildPlayerButtonStyles() {
  return `
    :host {
      all: initial;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 100%;
      height: 100%;
      position: relative;
      cursor: pointer;
    }
    .cc-btn-inner {
      position: relative;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 28px;
      height: 28px;
      color: #ffffff;
    }
    .cc-btn-badge {
      position: absolute;
      top: -2px;
      right: -5px;
      min-width: 15px;
      height: 14px;
      padding: 0 3px;
      border-radius: 999px;
      background: var(--cc-accent, #ff3b5c);
      color: #ffffff;
      font-family: system-ui, sans-serif;
      font-size: 9px;
      font-weight: 800;
      line-height: 14px;
      text-align: center;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.7);
    }
    .cc-btn-badge.cc-zero {
      display: none;
    }
  `;
}

function buildQuickTsStyles() {
  return `
    :host {
      all: initial;
      display: inline-flex;
      align-items: center;
      margin-right: 8px;
    }
    /* High-contrast accessible pill for YouTube Light Mode (default) */
    .cc-quick-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      border: 1px solid rgba(190, 18, 60, 0.38);
      background: rgba(225, 29, 72, 0.1);
      color: #be123c;
      border-radius: 999px;
      padding: 5px 11px;
      font-family: system-ui, -apple-system, sans-serif;
      font-size: 12px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      cursor: pointer;
      white-space: nowrap;
      transition: background 140ms ease, color 140ms ease, border-color 140ms ease;
    }
    .cc-quick-btn:hover {
      background: rgba(225, 29, 72, 0.18);
    }

    /* YouTube Dark Mode adaptation */
    :host-context(html[dark]) .cc-quick-btn,
    :host-context(ytd-app[dark]) .cc-quick-btn {
      border-color: rgba(255, 77, 109, 0.52);
      background: rgba(255, 59, 92, 0.16);
      color: #ff6b85;
    }
    :host-context(html[dark]) .cc-quick-btn:hover,
    :host-context(ytd-app[dark]) .cc-quick-btn:hover {
      background: rgba(255, 59, 92, 0.28);
      color: #ffffff;
    }
  `;
}

export class RadarDrawer {
  /**
   * @param {object} options
   * @param {HTMLElement} options.playerEl
   * @param {HTMLVideoElement} options.videoEl
   * @param {object} options.settings
   * @param {() => void} options.onJumpNextHype
   */
  constructor({
    playerEl,
    videoEl,
    settings,
    videoId,
    onJumpNextHype,
    onCaptureScreenshot,
    onOpenPeakSummary,
    onSaveSettings,
    onToast,
    onToggleLike,
    onOpenComment
  }) {
    this.playerEl = playerEl;
    this.videoEl = videoEl;
    this.settings = settings;
    this.videoId = videoId || null;
    this.onJumpNextHype = onJumpNextHype;
    this.onCaptureScreenshot = onCaptureScreenshot;
    this.onOpenPeakSummary = onOpenPeakSummary;
    this.onSaveSettings = onSaveSettings;
    this.onToast = onToast;
    this.onToggleLike = onToggleLike;
    this.onOpenComment = onOpenComment;

    this.destroyed = false;
    this.drawerOpen = false;
    this.activeTab = 'comments'; // 'comments' | 'cuts'
    this.entries = [];
    this.renderedItems = [];
    this.renderedRows = [];
    this.activeRenderedIndex = -1;
    this.lastVideoTimeSec = Number(videoEl?.currentTime) || 0;
    this.autoSyncPausedByScroll = false;
    this._programmaticScrollUntil = 0;
    this.cuts = [];
    this.cutOverrides = new Map(); // timestampSec -> { selected, suggestedTitle }
    this.searchQuery = '';
    this.activeFilter = 'all'; // 'all' | 'top' | 'hearted' | 'chrono'

    this.hostEl = null;
    this.shadow = null;
    this.playerBtnEl = null;
    this.playerBtnBadgeEl = null;
    this.quickButtons = new Set();

    this._controlsObserver = null;
    this._commentsObserver = null;
    this._resizeObserver = null;
    this._quickTimerId = null;
    this._onFullscreenChange = () => {
      if (this.destroyed) return;
      if (this.hostEl && !this.hostEl.isConnected && this.playerEl?.isConnected) {
        this.playerEl.appendChild(this.hostEl);
      }
      this._ensurePlayerButton();
      this._updateDrawerBounds();
    };
    document.addEventListener('fullscreenchange', this._onFullscreenChange);

    this._mountDrawer();
    this._bindPlayerResizeObserver();
    this._updateDrawerBounds();
    this._ensurePlayerButton();
    this._startCommentBoxObserver();
    this._applySettings();
  }

  _bindPlayerResizeObserver() {
    if (typeof ResizeObserver !== 'function' || !this.playerEl) return;
    this._resizeObserver = new ResizeObserver(() => {
      if (!this.destroyed) this._updateDrawerBounds();
    });
    this._resizeObserver.observe(this.playerEl);
    const chromeBottom = this.playerEl.querySelector('.ytp-chrome-bottom');
    if (chromeBottom) {
      this._resizeObserver.observe(chromeBottom);
    }
  }

  /**
   * Keeps the floating drawer safely above .ytp-chrome-bottom and heatmap curve
   * across normal, theater, and fullscreen sizes.
   */
  _updateDrawerBounds() {
    if (!this.hostEl || !this.playerEl) return;
    const playerRect = this.playerEl.getBoundingClientRect();
    if (playerRect.height <= 0) return;

    const chromeBottom = this.playerEl.querySelector('.ytp-chrome-bottom');
    let chromeReserve = 64;
    if (chromeBottom) {
      const chromeRect = chromeBottom.getBoundingClientRect();
      if (chromeRect.height > 0 && chromeRect.top > 0) {
        chromeReserve = Math.max(54, Math.round(playerRect.bottom - chromeRect.top));
      }
    }

    const hmExtra =
      this.settings.heatmapEnabled && this.settings.timelineStyle !== 'disabled'
        ? Math.min(48, Math.max(14, Number(this.settings.heatmapHeightPx) || 24))
        : 12;

    const desiredBottom = Math.max(78, chromeReserve + Math.max(16, hmExtra - 4));
    const maxAllowedBottom = Math.max(48, Math.round(playerRect.height - 180));
    const bottomPx = Math.min(desiredBottom, maxAllowedBottom);

    this.hostEl.style.setProperty('--cc-drawer-bottom', `${bottomPx}px`);
  }

  /**
   * Mounts #chronochat-radar-root inside #movie_player with isolated Shadow DOM.
   */
  _mountDrawer() {
    const existing = this.playerEl.querySelector(`#${RADAR_ROOT_ID}`);
    if (existing) existing.remove();

    this.hostEl = document.createElement('div');
    this.hostEl.id = RADAR_ROOT_ID;
    this.shadow = this.hostEl.attachShadow({ mode: 'open' });

    const styleEl = document.createElement('style');
    styleEl.textContent = buildDrawerStyles();

    this.backdropEl = document.createElement('div');
    this.backdropEl.className = 'cc-drawer-backdrop';
    for (const evName of ['pointerdown', 'mousedown', 'wheel']) {
      this.backdropEl.addEventListener(evName, (ev) => ev.stopPropagation(), { passive: true });
    }
    this.backdropEl.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.close();
    });

    this.drawerEl = document.createElement('aside');
    this.drawerEl.className = 'cc-drawer';
    // Stop pointer/wheel/click propagation so drawer interactions never toggle/scrub YouTube's video.
    for (const evName of ['pointerdown', 'mousedown', 'click', 'wheel', 'mousemove']) {
      this.drawerEl.addEventListener(evName, (ev) => ev.stopPropagation(), {
        passive: evName === 'wheel' || evName === 'mousemove'
      });
    }

    const head = document.createElement('div');
    head.className = 'cc-drawer-head';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'cc-title-wrap';
    this.titleEl = document.createElement('h2');
    this.titleEl.className = 'cc-title';
    this.countPillEl = document.createElement('span');
    this.countPillEl.className = 'cc-count-pill';
    this.countPillEl.textContent = '0';
    titleWrap.appendChild(this.titleEl);
    titleWrap.appendChild(this.countPillEl);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'cc-close-btn';
    closeBtn.setAttribute('aria-label', 'Close');
    const closeSvg = createSvgIcon('close', { size: 15 });
    if (closeSvg) closeBtn.appendChild(closeSvg);
    closeBtn.addEventListener('click', () => this.close());

    head.appendChild(titleWrap);
    head.appendChild(closeBtn);

    // Tabs row (Comments | Cuts)
    this.tabsWrapEl = document.createElement('div');
    this.tabsWrapEl.className = 'cc-tabs';

    this.tabCommentsBtn = document.createElement('button');
    this.tabCommentsBtn.type = 'button';
    this.tabCommentsBtn.className = 'cc-tab-btn cc-active';
    this.tabCommentsBtn.addEventListener('click', () => this._switchTab('comments'));

    this.tabCutsBtn = document.createElement('button');
    this.tabCutsBtn.type = 'button';
    this.tabCutsBtn.className = 'cc-tab-btn';
    this.tabCutsBtn.addEventListener('click', () => this._switchTab('cuts'));

    this.tabsWrapEl.appendChild(this.tabCommentsBtn);
    this.tabsWrapEl.appendChild(this.tabCutsBtn);

    // Panel 1: Comments list
    this.commentsPanelEl = document.createElement('div');
    this.commentsPanelEl.className = 'cc-view-panel';

    const toolbar = document.createElement('div');
    toolbar.className = 'cc-toolbar';

    this.searchInputEl = document.createElement('input');
    this.searchInputEl.type = 'search';
    this.searchInputEl.className = 'cc-search';
    this.searchInputEl.addEventListener('input', () => {
      const prevQuery = this.searchQuery;
      this.searchQuery = this.searchInputEl.value.trim().toLowerCase();
      this._renderList();
      if (this.settings.radarAutoSync) {
        if (this.searchQuery) {
          this._syncResumeButton();
        } else if (prevQuery) {
          this.autoSyncPausedByScroll = false;
          this.syncToCurrentTime({ forceScroll: true, behavior: 'smooth' });
        }
      }
    });
    // Prevent YouTube player hotkeys (k, f, m, space, numbers) while typing.
    this.searchInputEl.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Escape') {
        this.close();
      }
    });

    this.filtersWrapEl = document.createElement('div');
    this.filtersWrapEl.className = 'cc-filters';

    this.filterButtons = {};
    for (const filterKey of ['all', 'top', 'hearted', 'chrono']) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cc-filter-btn';
      btn.dataset.filter = filterKey;
      btn.addEventListener('click', () => {
        this.activeFilter = filterKey;
        if (filterKey === 'top' && this.settings.radarAutoSync) {
          this.settings = { ...this.settings, radarAutoSync: false };
          this.autoSyncPausedByScroll = false;
          this.onSaveSettings?.({ radarAutoSync: false });
        }
        this._syncFilterButtons();
        this._renderList();
        if (this.settings.radarAutoSync && filterKey !== 'top') {
          this.syncToCurrentTime({ forceScroll: true, behavior: 'auto' });
        }
      });
      this.filterButtons[filterKey] = btn;
      this.filtersWrapEl.appendChild(btn);
    }

    this.followVideoBtnEl = document.createElement('button');
    this.followVideoBtnEl.type = 'button';
    this.followVideoBtnEl.className = 'cc-filter-btn cc-follow-btn';
    this.followVideoBtnEl.addEventListener('click', () => this._toggleAutoSync());
    this.filtersWrapEl.appendChild(this.followVideoBtnEl);

    this.jumpHypeBtnEl = document.createElement('button');
    this.jumpHypeBtnEl.type = 'button';
    this.jumpHypeBtnEl.className = 'cc-hype-jump-btn';
    this.jumpHypeBtnEl.addEventListener('click', () => this.onJumpNextHype?.());

    toolbar.appendChild(this.searchInputEl);
    toolbar.appendChild(this.filtersWrapEl);
    toolbar.appendChild(this.jumpHypeBtnEl);

    this.listEl = document.createElement('div');
    this.listEl.className = 'cc-list';

    const onManualScrollIntent = () => {
      if (!this.settings.radarAutoSync || this.searchQuery || this.activeFilter === 'top') return;
      if (this.autoSyncPausedByScroll) return;
      this.autoSyncPausedByScroll = true;
      this._syncResumeButton();
    };
    this.listEl.addEventListener('wheel', onManualScrollIntent, { passive: true });
    this.listEl.addEventListener('touchstart', onManualScrollIntent, { passive: true });
    this.listEl.addEventListener('pointerdown', (ev) => {
      // Detect scrollbar drag / manual interaction without catching click-to-seek cards unless dragging/scrolling.
      if (ev.target === this.listEl) {
        onManualScrollIntent();
      }
    }, { passive: true });
    this.listEl.addEventListener('scroll', () => {
      if (performance.now() < this._programmaticScrollUntil) return;
      if (this.settings.radarAutoSync && !this.searchQuery && this.activeFilter !== 'top' && !this.autoSyncPausedByScroll) {
        onManualScrollIntent();
      }
    }, { passive: true });

    this.resumeSyncBtnEl = document.createElement('button');
    this.resumeSyncBtnEl.type = 'button';
    this.resumeSyncBtnEl.className = 'cc-resume-sync-btn';
    this.resumeSyncBtnEl.hidden = true;
    this.resumeSyncBtnEl.addEventListener('click', () => {
      this.autoSyncPausedByScroll = false;
      this._syncResumeButton();
      this.syncToCurrentTime({ forceScroll: true, behavior: 'smooth' });
    });

    this.commentsPanelEl.appendChild(toolbar);
    this.commentsPanelEl.appendChild(this.listEl);
    this.commentsPanelEl.appendChild(this.resumeSyncBtnEl);

    // Panel 2: Editor Cuts Mode
    this.cutsPanelEl = document.createElement('div');
    this.cutsPanelEl.className = 'cc-view-panel';
    this.cutsPanelEl.hidden = true;

    const edControls = document.createElement('div');
    edControls.className = 'cc-editor-controls';

    const edRow1 = document.createElement('div');
    edRow1.className = 'cc-ed-row';

    this.edTopLabel = document.createElement('label');
    this.edTopSelect = document.createElement('select');
    for (const n of CUT_TOP_COUNT_OPTIONS) {
      const opt = document.createElement('option');
      opt.value = String(n);
      opt.textContent = `Top ${n}`;
      this.edTopSelect.appendChild(opt);
    }
    const topField = document.createElement('div');
    topField.className = 'cc-ed-field';
    topField.appendChild(this.edTopLabel);
    topField.appendChild(this.edTopSelect);

    this.edFpsLabel = document.createElement('label');
    this.edFpsSelect = document.createElement('select');
    for (const f of SUPPORTED_FPS) {
      const opt = document.createElement('option');
      opt.value = String(f);
      opt.textContent = String(f);
      this.edFpsSelect.appendChild(opt);
    }
    const fpsField = document.createElement('div');
    fpsField.className = 'cc-ed-field';
    fpsField.appendChild(this.edFpsLabel);
    fpsField.appendChild(this.edFpsSelect);

    this.edPreLabel = document.createElement('label');
    this.edPreInput = document.createElement('input');
    this.edPreInput.type = 'number';
    this.edPreInput.min = '0';
    this.edPreInput.max = '60';
    this.edPreInput.step = '1';
    const preField = document.createElement('div');
    preField.className = 'cc-ed-field';
    preField.appendChild(this.edPreLabel);
    preField.appendChild(this.edPreInput);

    this.edPostLabel = document.createElement('label');
    this.edPostInput = document.createElement('input');
    this.edPostInput.type = 'number';
    this.edPostInput.min = '5';
    this.edPostInput.max = '120';
    this.edPostInput.step = '1';
    const postField = document.createElement('div');
    postField.className = 'cc-ed-field';
    postField.appendChild(this.edPostLabel);
    postField.appendChild(this.edPostInput);

    edRow1.appendChild(topField);
    edRow1.appendChild(fpsField);
    edRow1.appendChild(preField);
    edRow1.appendChild(postField);

    const edRow2 = document.createElement('div');
    edRow2.className = 'cc-ed-row-2';

    this.edSortSelect = document.createElement('select');
    this.edSortSelect.className = 'cc-ed-sort-select';
    this.edSortOptChrono = document.createElement('option');
    this.edSortOptChrono.value = 'chrono';
    this.edSortOptHype = document.createElement('option');
    this.edSortOptHype.value = 'hype';
    this.edSortSelect.appendChild(this.edSortOptChrono);
    this.edSortSelect.appendChild(this.edSortOptHype);

    const introLabelWrap = document.createElement('label');
    introLabelWrap.className = 'cc-ed-intro-check';
    this.edIncludeIntroCheck = document.createElement('input');
    this.edIncludeIntroCheck.type = 'checkbox';
    this.edIncludeIntroText = document.createElement('span');
    introLabelWrap.appendChild(this.edIncludeIntroCheck);
    introLabelWrap.appendChild(this.edIncludeIntroText);

    edRow2.appendChild(this.edSortSelect);
    edRow2.appendChild(introLabelWrap);

    edControls.appendChild(edRow1);
    edControls.appendChild(edRow2);

    this.cutsListEl = document.createElement('div');
    this.cutsListEl.className = 'cc-cuts-list';

    const edFooter = document.createElement('div');
    edFooter.className = 'cc-editor-footer';

    this.btnCopyChapters = document.createElement('button');
    this.btnCopyChapters.type = 'button';
    this.btnCopyChapters.className = 'cc-export-btn cc-primary';
    this.btnCopyChapters.addEventListener('click', () => this._handleExport('chapters'));

    this.btnExportEdl = document.createElement('button');
    this.btnExportEdl.type = 'button';
    this.btnExportEdl.className = 'cc-export-btn';
    this.btnExportEdl.addEventListener('click', () => this._handleExport('edl'));

    this.btnExportXml = document.createElement('button');
    this.btnExportXml.type = 'button';
    this.btnExportXml.className = 'cc-export-btn';
    this.btnExportXml.addEventListener('click', () => this._handleExport('xml'));

    this.btnExportCsv = document.createElement('button');
    this.btnExportCsv.type = 'button';
    this.btnExportCsv.className = 'cc-export-btn';
    this.btnExportCsv.addEventListener('click', () => this._handleExport('csv'));

    edFooter.appendChild(this.btnCopyChapters);
    edFooter.appendChild(this.btnExportEdl);
    edFooter.appendChild(this.btnExportXml);
    edFooter.appendChild(this.btnExportCsv);

    this.cutsPanelEl.appendChild(edControls);
    this.cutsPanelEl.appendChild(this.cutsListEl);
    this.cutsPanelEl.appendChild(edFooter);

    // Keep typing/adjusting inside Cuts controls isolated from YouTube player hotkeys.
    for (const ctrl of [this.edTopSelect, this.edFpsSelect, this.edPreInput, this.edPostInput, this.edSortSelect]) {
      ctrl.addEventListener('keydown', (ev) => ev.stopPropagation());
    }
    this.edTopSelect.addEventListener('change', () => {
      const val = Number.parseInt(this.edTopSelect.value, 10) || 20;
      this.onSaveSettings?.({ editorTopCount: val });
      this._rebuildCuts();
    });
    this.edFpsSelect.addEventListener('change', () => {
      const val = Number.parseFloat(this.edFpsSelect.value) || 30;
      this.onSaveSettings?.({ editorFps: val });
    });
    this.edPreInput.addEventListener('change', () => {
      const val = Math.max(0, Math.min(60, Number.parseInt(this.edPreInput.value, 10) || 0));
      this.edPreInput.value = String(val);
      this.onSaveSettings?.({ editorPreRollSec: val });
      this._rebuildCuts();
    });
    this.edPostInput.addEventListener('change', () => {
      const val = Math.max(5, Math.min(120, Number.parseInt(this.edPostInput.value, 10) || 20));
      this.edPostInput.value = String(val);
      this.onSaveSettings?.({ editorPostRollSec: val });
      this._rebuildCuts();
    });
    this.edSortSelect.addEventListener('change', () => {
      const val = this.edSortSelect.value === 'hype' ? 'hype' : 'chrono';
      this.onSaveSettings?.({ editorSortBy: val });
      this._rebuildCuts();
    });
    this.edIncludeIntroCheck.addEventListener('change', () => {
      this.onSaveSettings?.({ editorIncludeIntroChapter: this.edIncludeIntroCheck.checked });
    });

    this.drawerEl.appendChild(head);
    this.drawerEl.appendChild(this.tabsWrapEl);
    this.drawerEl.appendChild(this.commentsPanelEl);
    this.drawerEl.appendChild(this.cutsPanelEl);

    this.shadow.appendChild(styleEl);
    this.shadow.appendChild(this.backdropEl);
    this.shadow.appendChild(this.drawerEl);

    this.playerEl.appendChild(this.hostEl);
  }

  /**
   * Inserts the Radar toggle button into YouTube's .ytp-right-controls bar.
   */
  _ensurePlayerButton() {
    if (this.destroyed) return;
    const rightControls = this.playerEl?.querySelector('.ytp-right-controls');
    if (!rightControls) {
      if (!this._controlsObserver && this.playerEl) {
        this._controlsObserver = new MutationObserver(() => {
          if (this.destroyed) return;
          if (this.playerEl.querySelector('.ytp-right-controls')) {
            this._controlsObserver.disconnect();
            this._controlsObserver = null;
            this._ensurePlayerButton();
          }
        });
        this._controlsObserver.observe(this.playerEl, { childList: true, subtree: true });
      }
      return;
    }

    const oldBtn = rightControls.querySelector(`.${RADAR_BTN_CLASS}`);
    if (oldBtn) oldBtn.remove();

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `ytp-button ${RADAR_BTN_CLASS}`;
    btn.setAttribute('aria-label', 'ChronoChat Radar');

    const shadowHost = document.createElement('span');
    const btnShadow = shadowHost.attachShadow({ mode: 'open' });

    const styleEl = document.createElement('style');
    styleEl.textContent = buildPlayerButtonStyles();

    const inner = document.createElement('span');
    inner.className = 'cc-btn-inner';

    // Crisp speech-bubble + clock radar SVG
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '20');
    svg.setAttribute('height', '20');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');

    const circle = document.createElementNS(SVG_NS, 'path');
    circle.setAttribute('d', 'M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z');

    const hand = document.createElementNS(SVG_NS, 'path');
    hand.setAttribute('d', 'M12 7v5l3 2');

    svg.appendChild(circle);
    svg.appendChild(hand);

    const badge = document.createElement('span');
    badge.className = 'cc-btn-badge cc-zero';
    badge.textContent = '0';

    inner.appendChild(svg);
    inner.appendChild(badge);
    btnShadow.appendChild(styleEl);
    btnShadow.appendChild(inner);
    btn.appendChild(shadowHost);

    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.toggle();
    });

    rightControls.prepend(btn);
    this.playerBtnEl = btn;
    this.playerBtnBadgeEl = badge;
    this.playerBtnShadowHost = shadowHost;
    this._syncButtonVisibility();
    this._updateCountBadges();
  }

  /**
   * Observes YouTube comment boxes and attaches the quick timestamp button.
   */
  _startCommentBoxObserver() {
    const scanCommentBoxes = () => {
      if (this.destroyed || !this.settings.enabled || !this.settings.quickTimestampBtnEnabled) {
        return;
      }
      const boxes = document.querySelectorAll('ytd-commentbox');
      for (const box of boxes) {
        this._attachQuickTimestampToBox(box);
      }
    };

    scanCommentBoxes();

    this._commentsObserver = new MutationObserver(() => {
      scanCommentBoxes();
    });
    const rootTarget = document.querySelector('ytd-comments#comments') || document.body;
    if (rootTarget) {
      this._commentsObserver.observe(rootTarget, { childList: true, subtree: true });
    }

    // Keep button label synced with video.currentTime every second.
    this._quickTimerId = setInterval(() => {
      if (this.destroyed) return;
      this._refreshQuickButtonLabels();
    }, 1000);
  }

  /**
   * Injects an isolated Shadow DOM quick-timestamp button into a ytd-commentbox footer.
   * @param {HTMLElement} boxEl
   */
  _attachQuickTimestampToBox(boxEl) {
    if (boxEl.hasAttribute(QUICK_TS_ATTR)) return;
    const editable = boxEl.querySelector('#contenteditable-root');
    const buttonsRow = boxEl.querySelector('#footer #buttons');
    if (!editable || !buttonsRow) return;

    boxEl.setAttribute(QUICK_TS_ATTR, '1');

    const host = document.createElement('span');
    const shadow = host.attachShadow({ mode: 'open' });

    const styleEl = document.createElement('style');
    styleEl.textContent = buildQuickTsStyles();

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cc-quick-btn';
    const clockSvg = createSvgIcon('clock', { size: 13 });
    if (clockSvg) btn.appendChild(clockSvg);
    const labelSpan = document.createElement('span');
    btn.appendChild(labelSpan);

    const updateLabel = () => {
      const timeStr = formatTimestamp(this.videoEl?.currentTime || 0);
      labelSpan.textContent = t('quickInsertLabel', { time: timeStr }, this.settings.language);
      btn.title = t('quickTimestampTooltip', {}, this.settings.language);
    };
    updateLabel();

    // Prevent stealing focus so caret selection inside #contenteditable-root stays intact.
    btn.addEventListener('mousedown', (ev) => {
      ev.preventDefault();
    });

    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const timeStr = formatTimestamp(this.videoEl?.currentTime || 0);
      this._insertTimestampIntoEditable(editable, `${timeStr} `);
    });

    shadow.appendChild(styleEl);
    shadow.appendChild(btn);
    buttonsRow.prepend(host);

    this.quickButtons.add({ host, updateLabel });
  }

  /**
   * Inserts text safely at the caret inside YouTube's contenteditable comment input.
   * @param {HTMLElement} editable
   * @param {string} textToInsert
   */
  _insertTimestampIntoEditable(editable, textToInsert) {
    editable.focus();
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && editable.contains(sel.anchorNode)) {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      const textNode = document.createTextNode(textToInsert);
      range.insertNode(textNode);
      range.setStartAfter(textNode);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    } else {
      const textNode = document.createTextNode(textToInsert);
      editable.appendChild(textNode);
    }

    editable.dispatchEvent(new Event('input', { bubbles: true }));
  }

  _refreshQuickButtonLabels() {
    for (const record of this.quickButtons) {
      if (!record.host.isConnected) {
        this.quickButtons.delete(record);
        continue;
      }
      record.updateLabel();
    }
  }

  _removeQuickButtons() {
    for (const record of this.quickButtons) {
      record.host.remove();
    }
    this.quickButtons.clear();
    document.querySelectorAll(`[${QUICK_TS_ATTR}]`).forEach((el) => el.removeAttribute(QUICK_TS_ATTR));
  }

  /**
   * Updates entries shown in the Radar Drawer and button badge.
   * @param {Array<object>} entries
   */
  setEntries(entries) {
    if (this.destroyed) return;
    this.entries = Array.isArray(entries) ? entries : [];
    this._updateCountBadges();
    this._rebuildCuts();
    if (this.drawerOpen && this.activeTab === 'comments') {
      this._renderList();
      if (this.settings.radarAutoSync) {
        this.syncToCurrentTime({ forceScroll: true, behavior: 'auto' });
      }
    }
  }

  /**
   * Updates settings at runtime.
   * @param {object} nextSettings
   */
  updateSettings(nextSettings) {
    if (this.destroyed) return;
    const prev = this.settings;
    this.settings = nextSettings;
    this._applySettings();
    if (!this.settings.quickTimestampBtnEnabled || !this.settings.enabled) {
      this._removeQuickButtons();
    }
    const cutsChanged =
      prev.editorTopCount !== nextSettings.editorTopCount ||
      prev.editorPreRollSec !== nextSettings.editorPreRollSec ||
      prev.editorPostRollSec !== nextSettings.editorPostRollSec ||
      prev.editorSortBy !== nextSettings.editorSortBy ||
      prev.editorPeakWindowSec !== nextSettings.editorPeakWindowSec ||
      prev.editorMinPeakGapSec !== nextSettings.editorMinPeakGapSec;
    if (cutsChanged) {
      this._rebuildCuts();
    }
    if (this.drawerOpen) {
      if (this.activeTab === 'cuts') {
        this._renderCutsList();
      } else {
        const needsRebuild =
          this.renderedRows.length === 0 ||
          prev.language !== nextSettings.language ||
          prev.screenshotEnabled !== nextSettings.screenshotEnabled;
        if (needsRebuild) {
          this._renderList();
        } else {
          this._updateSpoilerStates(this.lastVideoTimeSec);
        }
        if (this.settings.radarAutoSync && prev.radarAutoSync !== nextSettings.radarAutoSync) {
          this.syncToCurrentTime({ forceScroll: true, behavior: 'auto' });
        } else if (!this.settings.radarAutoSync) {
          this._clearActiveHighlight();
        }
      }
    }
  }

  _switchTab(tab) {
    const nextTab = tab === 'cuts' && this.settings.editorModeEnabled !== false ? 'cuts' : 'comments';
    this.activeTab = nextTab;
    this.tabCommentsBtn.classList.toggle('cc-active', nextTab === 'comments');
    this.tabCutsBtn.classList.toggle('cc-active', nextTab === 'cuts');
    this.commentsPanelEl.hidden = nextTab !== 'comments';
    this.cutsPanelEl.hidden = nextTab !== 'cuts';
    if (nextTab === 'cuts') {
      this._renderCutsList();
    } else {
      this._renderList();
      if (this.settings.radarAutoSync) {
        this.autoSyncPausedByScroll = false;
        this.syncToCurrentTime({ forceScroll: true, behavior: 'auto' });
      }
    }
  }

  _applySettings() {
    const lang = this.settings.language || 'pt-BR';
    const accent = this.settings.accentColor || '#ff3b5c';

    this.hostEl?.style.setProperty('--cc-accent', accent);
    this.playerBtnShadowHost?.style.setProperty('--cc-accent', accent);

    this.titleEl.textContent = t('radarTitle', {}, lang);
    this.searchInputEl.placeholder = t('radarSearchPlaceholder', {}, lang);
    this.filterButtons.all.textContent = t('filterAll', {}, lang);
    this.filterButtons.top.textContent = t('filterTop', {}, lang);
    setIconAndText(this.filterButtons.hearted, 'heart', t('filterHearted', {}, lang), { size: 12 });
    this.filterButtons.chrono.textContent = t('filterChrono', {}, lang);
    setIconAndText(this.followVideoBtnEl, 'crosshair', t('radarFollowVideoBtn', {}, lang), { size: 12 });
    setIconAndText(this.jumpHypeBtnEl, 'flame', t('jumpNextHype', {}, lang), { size: 14 });

    setIconAndText(this.tabCommentsBtn, 'messageSquare', t('radarTabComments', {}, lang), { size: 13 });
    setIconAndText(this.tabCutsBtn, 'scissors', t('radarTabCuts', {}, lang), { size: 13 });

    const editorEnabled = this.settings.editorModeEnabled !== false;
    this.tabsWrapEl.hidden = !editorEnabled;
    if (!editorEnabled && this.activeTab === 'cuts') {
      this._switchTab('comments');
    }

    this.edTopLabel.textContent = t('editorTopLabel', {}, lang);
    this.edFpsLabel.textContent = t('editorFpsLabel', {}, lang);
    this.edPreLabel.textContent = t('editorPreLabel', {}, lang);
    this.edPostLabel.textContent = t('editorPostLabel', {}, lang);
    this.edSortOptChrono.textContent = t('editorSortChrono', {}, lang);
    this.edSortOptHype.textContent = t('editorSortHype', {}, lang);
    this.edIncludeIntroText.textContent = t('editorIncludeIntroLabel', {}, lang);

    this.edTopSelect.value = String(this.settings.editorTopCount || 20);
    this.edFpsSelect.value = String(this.settings.editorFps || 30);
    this.edPreInput.value = String(this.settings.editorPreRollSec ?? 10);
    this.edPostInput.value = String(this.settings.editorPostRollSec ?? 20);
    this.edSortSelect.value = this.settings.editorSortBy === 'hype' ? 'hype' : 'chrono';
    this.edIncludeIntroCheck.checked = this.settings.editorIncludeIntroChapter !== false;

    setIconAndText(this.btnCopyChapters, 'copy', t('editorCopyChaptersBtn', {}, lang), { size: 13 });
    setIconAndText(this.btnExportEdl, 'scissors', t('editorEdlBtn', {}, lang), { size: 13 });
    setIconAndText(this.btnExportXml, 'download', t('editorXmlBtn', {}, lang), { size: 13 });
    setIconAndText(this.btnExportCsv, 'download', t('editorCsvBtn', {}, lang), { size: 13 });

    this._syncFilterButtons();
    this._syncButtonVisibility();
    this._refreshQuickButtonLabels();
  }

  _syncButtonVisibility() {
    if (!this.playerBtnEl) return;
    const visible = Boolean(this.settings.enabled && this.settings.radarButtonEnabled);
    this.playerBtnEl.style.display = visible ? '' : 'none';
  }

  _syncFilterButtons() {
    for (const [key, btn] of Object.entries(this.filterButtons)) {
      btn.classList.toggle('cc-active', key === this.activeFilter);
    }
    this.followVideoBtnEl?.classList.toggle('cc-active', Boolean(this.settings.radarAutoSync));
    this._syncResumeButton();
  }

  _toggleAutoSync() {
    const nextSync = !Boolean(this.settings.radarAutoSync);
    this.settings = { ...this.settings, radarAutoSync: nextSync };
    this.autoSyncPausedByScroll = false;

    if (nextSync && this.activeFilter === 'top') {
      this.activeFilter = 'chrono';
    }

    this._syncFilterButtons();
    this.onSaveSettings?.({ radarAutoSync: nextSync });

    if (this.drawerOpen && this.activeTab === 'comments') {
      if (this.activeFilter === 'chrono' && nextSync) {
        this._renderList();
      }
      if (nextSync) {
        this.syncToCurrentTime({ forceScroll: true, behavior: 'smooth' });
      } else {
        this._clearActiveHighlight();
      }
    }
  }

  _syncResumeButton() {
    if (!this.resumeSyncBtnEl) return;
    const shouldShow =
      this.drawerOpen &&
      this.activeTab === 'comments' &&
      Boolean(this.settings.radarAutoSync) &&
      this.autoSyncPausedByScroll &&
      !this.searchQuery &&
      this.activeFilter !== 'top';

    if (!shouldShow) {
      this.resumeSyncBtnEl.hidden = true;
      return;
    }

    const lang = this.settings.language || 'pt-BR';
    const timeStr = formatTimestamp(this.lastVideoTimeSec || 0);
    setIconAndText(
      this.resumeSyncBtnEl,
      'crosshair',
      t('radarResumeSyncBtn', { time: timeStr }, lang),
      { size: 13 }
    );
    this.resumeSyncBtnEl.hidden = false;
  }

  _updateCountBadges() {
    const count = this.entries.length;
    this.countPillEl.textContent = String(count);

    if (this.playerBtnBadgeEl) {
      this.playerBtnBadgeEl.textContent = count > 999 ? '999+' : String(count);
      this.playerBtnBadgeEl.classList.toggle('cc-zero', count === 0);
    }
  }

  open() {
    if (this.destroyed || !this.settings.enabled) return;
    if (this.hostEl && !this.hostEl.isConnected && this.playerEl?.isConnected) {
      this.playerEl.appendChild(this.hostEl);
    }
    this.drawerOpen = true;
    this._updateDrawerBounds();
    this.backdropEl.classList.add('cc-open');
    this.drawerEl.classList.add('cc-open');
    if (this.activeTab === 'cuts') {
      this._renderCutsList();
    } else {
      this._renderList();
      if (this.settings.radarAutoSync) {
        this.autoSyncPausedByScroll = false;
        this.syncToCurrentTime({ forceScroll: true, behavior: 'auto' });
      } else {
        this._syncResumeButton();
        setTimeout(() => {
          if (!this.destroyed && this.drawerOpen && this.activeTab === 'comments') {
            this.searchInputEl?.focus();
          }
        }, 60);
      }
    }
  }

  close() {
    if (this.destroyed) return;
    this.drawerOpen = false;
    this.backdropEl.classList.remove('cc-open');
    this.drawerEl.classList.remove('cc-open');
  }

  toggle() {
    if (this.drawerOpen) {
      this.close();
    } else {
      this.open();
    }
  }

  isOpen() {
    return this.drawerOpen;
  }

  _isKeywordSpoiler(entry) {
    const kws = this.settings.spoilerKeywords;
    if (!Array.isArray(kws) || kws.length === 0) return false;
    const text = `${entry.text || ''} ${entry.fullText || ''}`.toLowerCase();
    return kws.some((kw) => kw && text.includes(String(kw).toLowerCase()));
  }

  _shouldBlur(entry, currentTimeSec = this.lastVideoTimeSec) {
    if (this.settings.spoilerBlurEnabled && entry.timestampSec > (currentTimeSec || 0) + 1) {
      return true;
    }
    return this._isKeywordSpoiler(entry);
  }

  _clearActiveHighlight() {
    if (this.activeRenderedIndex >= 0 && this.renderedRows[this.activeRenderedIndex]) {
      const oldRow = this.renderedRows[this.activeRenderedIndex];
      oldRow.card.classList.remove('cc-radar-item--active');
      oldRow.nowBadge?.remove();
      oldRow.nowBadge = null;
    }
    this.activeRenderedIndex = -1;
  }

  /**
   * Receives throttled playback timeupdates (and immediate seeked events) from main.js.
   * Performs zero list DOM work when drawer is closed.
   * @param {number} currentTimeSec
   * @param {{ isSeek?: boolean }} [meta]
   */
  updatePlaybackTime(currentTimeSec, { isSeek = false } = {}) {
    if (this.destroyed || !Number.isFinite(currentTimeSec)) return;
    this.lastVideoTimeSec = currentTimeSec;

    if (isSeek && this.autoSyncPausedByScroll) {
      this.autoSyncPausedByScroll = false;
    }

    if (!this.drawerOpen || this.activeTab !== 'comments') {
      return;
    }

    this._updateSpoilerStates(currentTimeSec);
    if (this.autoSyncPausedByScroll) {
      this._syncResumeButton();
    }

    if (this.settings.radarAutoSync) {
      this.syncToCurrentTime({
        forceScroll: isSeek,
        behavior: isSeek ? 'smooth' : 'smooth'
      });
    }
  }

  _updateSpoilerStates(currentTimeSec) {
    if (!this.renderedRows || this.renderedRows.length === 0) return;
    const lang = this.settings.language || 'pt-BR';
    for (const row of this.renderedRows) {
      if (row.manuallyRevealed) continue;
      const shouldBlur = this._shouldBlur(row.entry, currentTimeSec);
      if (shouldBlur !== row.isBlurred) {
        row.isBlurred = shouldBlur;
        row.body.classList.toggle('cc-blur', shouldBlur);
        row.body.title = shouldBlur ? t('spoilerHiddenText', {}, lang) : '';
      }
    }
  }

  _setActiveHighlightIndex(nextIdx) {
    if (nextIdx === this.activeRenderedIndex) return;
    this._clearActiveHighlight();
    if (nextIdx >= 0 && this.renderedRows[nextIdx]) {
      const row = this.renderedRows[nextIdx];
      row.card.classList.add('cc-radar-item--active');
      const badge = document.createElement('span');
      badge.className = 'cc-now-badge';
      badge.textContent = t('radarNowBadge', {}, this.settings.language);
      row.timeWrap.insertAdjacentElement('afterend', badge);
      row.nowBadge = badge;
      this.activeRenderedIndex = nextIdx;
    }
  }

  syncToCurrentTime({ forceScroll = false, behavior = 'smooth' } = {}) {
    if (!this.drawerOpen || this.activeTab !== 'comments') return;
    if (!this.settings.radarAutoSync || this.activeFilter === 'top') return;
    if (this.renderedRows.length === 0) {
      this._clearActiveHighlight();
      return;
    }

    const nextIdx = findActiveTimelineIndex(this.renderedItems, this.lastVideoTimeSec, 1.5);
    const indexChanged = nextIdx !== this.activeRenderedIndex;

    if (indexChanged) {
      this._setActiveHighlightIndex(nextIdx);
    }

    if (
      nextIdx >= 0 &&
      !this.searchQuery &&
      !this.autoSyncPausedByScroll &&
      (indexChanged || forceScroll)
    ) {
      const targetRow = this.renderedRows[nextIdx];
      if (targetRow?.card) {
        const containerHeight = this.listEl.clientHeight || 300;
        const targetTop = Math.max(0, targetRow.card.offsetTop - Math.round(containerHeight * 0.28));
        this._programmaticScrollUntil = performance.now() + 600;
        this.listEl.scrollTo({ top: targetTop, behavior });
      }
    }

    this._syncResumeButton();
  }

  _getFilteredEntries() {
    let list = [...this.entries];

    if (this.activeFilter === 'hearted') {
      list = list.filter((e) => e.isCreatorHearted);
    }

    if (this.searchQuery) {
      list = list.filter((e) => {
        const hay = `${e.timestampFormatted} ${e.author} ${e.text} ${e.fullText}`.toLowerCase();
        return hay.includes(this.searchQuery);
      });
    }

    if (this.activeFilter === 'top') {
      list.sort((a, b) => (b.likes || 0) - (a.likes || 0) || a.timestampSec - b.timestampSec);
    } else {
      // 'all', 'hearted', 'chrono' keep chronological order
      list.sort((a, b) => a.timestampSec - b.timestampSec || (b.likes || 0) - (a.likes || 0));
    }

    return list;
  }

  /**
   * Renders filtered entries into the scrollable Radar list (zero innerHTML).
   */
  _renderList() {
    while (this.listEl.firstChild) {
      this.listEl.removeChild(this.listEl.firstChild);
    }

    const items = this._getFilteredEntries();
    this.renderedItems = items;
    this.renderedRows = [];
    this.activeRenderedIndex = -1;

    if (items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cc-empty';
      empty.textContent = t('radarEmpty', {}, this.settings.language);
      this.listEl.appendChild(empty);
      this._syncResumeButton();
      return;
    }

    const currentTimeSec = Number.isFinite(this.videoEl?.currentTime)
      ? this.videoEl.currentTime
      : this.lastVideoTimeSec;
    this.lastVideoTimeSec = currentTimeSec;
    const lang = this.settings.language || 'pt-BR';

    const frag = document.createDocumentFragment();
    for (const entry of items) {
      const card = document.createElement('div');
      card.setAttribute('role', 'button');
      card.tabIndex = 0;
      card.className = 'cc-item';

      const top = document.createElement('div');
      top.className = 'cc-item-top';

      const safeAvatar = sanitizeHttpsUrl(entry.avatarUrl);
      if (safeAvatar) {
        const img = document.createElement('img');
        img.className = 'cc-item-avatar';
        img.src = safeAvatar;
        img.alt = '';
        img.referrerPolicy = 'no-referrer';
        img.addEventListener('error', () => img.remove());
        top.appendChild(img);
      }

      const time = document.createElement('span');
      time.className = 'cc-item-time';
      time.textContent = entry.timestampFormatted || '0:00';

      const author = document.createElement('span');
      author.className = 'cc-item-author';
      author.textContent = entry.author || 'Anonymous';

      const meta = document.createElement('span');
      meta.className = 'cc-item-meta';
      if (entry.isPinned) {
        const pinSvg = createSvgIcon('pin', { size: 12 });
        if (pinSvg) meta.appendChild(pinSvg);
      }
      if (entry.isCreatorHearted) {
        const heartWrap = document.createElement('span');
        heartWrap.className = 'cc-meta-chip cc-meta-heart';
        const heartSvg = createSvgIcon('heart', { size: 12 });
        if (heartSvg) heartWrap.appendChild(heartSvg);
        meta.appendChild(heartWrap);
      }

      const likeBtn = this._createRadarLikeBtn(entry, lang);
      meta.appendChild(likeBtn);

      top.appendChild(time);
      top.appendChild(author);
      top.appendChild(meta);

      const isBlurred = this._shouldBlur(entry, currentTimeSec);
      const body = document.createElement('p');
      body.className = 'cc-item-text';
      if (isBlurred) {
        body.classList.add('cc-blur');
        body.title = t('spoilerHiddenText', {}, lang);
      }
      body.textContent = entry.text || '';

      const foot = document.createElement('div');
      foot.className = 'cc-item-foot';

      const replyBtn = document.createElement('button');
      replyBtn.type = 'button';
      replyBtn.className = 'cc-item-action-btn';
      replyBtn.title = t('openCommentBtn', {}, lang);
      setIconAndText(replyBtn, 'reply', t('openCommentBtn', {}, lang), { size: 11 });
      replyBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.onOpenComment?.(entry, { reply: true });
      });
      foot.appendChild(replyBtn);

      if (this.settings.screenshotEnabled !== false) {
        const shotBtn = document.createElement('button');
        shotBtn.type = 'button';
        shotBtn.className = 'cc-item-action-btn';
        shotBtn.title = t('screenshotBtnTooltip', {}, lang);
        setIconAndText(shotBtn, 'camera', t('capturePrintBtn', {}, lang), { size: 11 });
        shotBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          this.onCaptureScreenshot?.(entry);
        });
        foot.appendChild(shotBtn);
      }

      card.appendChild(top);
      card.appendChild(body);
      card.appendChild(foot);

      const rowRecord = {
        entry,
        card,
        body,
        timeWrap: time,
        nowBadge: null,
        isBlurred,
        manuallyRevealed: false
      };
      const rowIndex = this.renderedRows.length;
      this.renderedRows.push(rowRecord);

      const handleCardAction = () => {
        if (rowRecord.isBlurred && !rowRecord.manuallyRevealed) {
          rowRecord.manuallyRevealed = true;
          rowRecord.isBlurred = false;
          rowRecord.body.classList.remove('cc-blur');
          rowRecord.body.title = '';
          return;
        }
        if (this.videoEl && Number.isFinite(entry.timestampSec)) {
          const targetTime = Math.max(0, entry.timestampSec - 1);
          this.videoEl.currentTime = targetTime;
          this.lastVideoTimeSec = targetTime;
          this.autoSyncPausedByScroll = false;
          if (this.activeFilter !== 'top') {
            this._setActiveHighlightIndex(rowIndex);
          }
          this._syncResumeButton();
        }
      };
      card.addEventListener('click', handleCardAction);
      card.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          handleCardAction();
        }
      });

      frag.appendChild(card);
    }

    this.listEl.appendChild(frag);
    if (this.settings.radarAutoSync && this.activeFilter !== 'top') {
      this.syncToCurrentTime({ forceScroll: false });
    } else {
      this._syncResumeButton();
    }
  }

  _createRadarLikeBtn(entry, lang) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cc-item-like-btn';
    btn.dataset.commentId = entry.commentId || entry.id || '';
    this._renderRadarLikeBtnState(btn, entry, lang);
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.onToggleLike?.(entry);
    });
    return btn;
  }

  _renderRadarLikeBtnState(btn, state, lang) {
    const liked = Boolean(state.isLiked);
    btn.classList.toggle('cc-liked', liked);
    const label = liked ? t('unlikeBtnTooltip', {}, lang) : t('likeBtnTooltip', {}, lang);
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.setAttribute('aria-pressed', liked ? 'true' : 'false');
    const countText = Number(state.likes) > 0 ? String(state.likesFormatted || state.likes) : '';
    setIconAndText(btn, 'thumbsUp', countText, { size: 12 });
  }

  syncCommentLikeState(commentId, state) {
    if (this.destroyed || !commentId || !this.shadow) return;
    const lang = this.settings.language || 'pt-BR';
    for (const btn of this.shadow.querySelectorAll('.cc-item-like-btn')) {
      if (btn.dataset.commentId !== commentId) continue;
      this._renderRadarLikeBtnState(btn, state, lang);
    }
  }

  _rebuildCuts() {
    const duration = Number.isFinite(this.videoEl?.duration) && this.videoEl.duration > 0
      ? this.videoEl.duration
      : null;

    const detected = detectHighlightCuts(this.entries, {
      peakWindowSec: this.settings.editorPeakWindowSec || 25,
      minPeakGapSec: this.settings.editorMinPeakGapSec || 60,
      topCount: this.settings.editorTopCount || 20,
      sortBy: this.settings.editorSortBy || 'chrono',
      preRollSec: this.settings.editorPreRollSec ?? 10,
      postRollSec: this.settings.editorPostRollSec ?? 20,
      videoDuration: duration
    });

    this.cuts = detected.map((cut) => {
      const override = this.cutOverrides.get(Math.round(cut.timestampSec));
      if (!override) return cut;
      return {
        ...cut,
        selected: override.selected ?? cut.selected,
        suggestedTitle: override.suggestedTitle ?? cut.suggestedTitle
      };
    });

    if (this.drawerOpen && this.activeTab === 'cuts') {
      this._renderCutsList();
    }
  }

  _renderCutsList() {
    while (this.cutsListEl.firstChild) {
      this.cutsListEl.removeChild(this.cutsListEl.firstChild);
    }

    const lang = this.settings.language || 'pt-BR';
    if (!this.cuts || this.cuts.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cc-empty';
      empty.textContent = t('editorEmpty', {}, lang);
      this.cutsListEl.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const cut of this.cuts) {
      const card = document.createElement('div');
      card.className = 'cc-cut-card';
      if (cut.selected === false) {
        card.classList.add('cc-cut-unchecked');
      }

      const top = document.createElement('div');
      top.className = 'cc-cut-top';

      const check = document.createElement('input');
      check.type = 'checkbox';
      check.className = 'cc-cut-check';
      check.checked = cut.selected !== false;
      check.addEventListener('change', () => {
        cut.selected = check.checked;
        card.classList.toggle('cc-cut-unchecked', !cut.selected);
        const key = Math.round(cut.timestampSec);
        const prev = this.cutOverrides.get(key) || {};
        this.cutOverrides.set(key, { ...prev, selected: cut.selected });
      });

      const seekBtn = document.createElement('button');
      seekBtn.type = 'button';
      seekBtn.className = 'cc-cut-seek';
      seekBtn.textContent = cut.timestampFormatted;
      seekBtn.addEventListener('click', () => {
        if (this.videoEl && Number.isFinite(cut.timestampSec)) {
          this.videoEl.currentTime = Math.max(0, cut.timestampSec - 1);
        }
      });

      const rangeEl = document.createElement('span');
      rangeEl.className = 'cc-cut-range';
      rangeEl.textContent = t(
        'editorCutRange',
        { inTime: formatTimestamp(cut.inSec), outTime: formatTimestamp(cut.outSec) },
        lang
      );

      const statsEl = document.createElement('span');
      statsEl.className = 'cc-cut-stats';
      const cmtBadge = document.createElement('span');
      cmtBadge.className = 'cc-meta-chip';
      setIconAndText(cmtBadge, 'messageSquare', String(cut.commentCount), { size: 11 });
      statsEl.appendChild(cmtBadge);
      if (cut.totalLikes > 0) {
        const likesBadge = document.createElement('span');
        likesBadge.className = 'cc-meta-chip';
        setIconAndText(likesBadge, 'thumbsUp', String(cut.totalLikes), { size: 11 });
        statsEl.appendChild(likesBadge);
      }

      top.appendChild(check);
      top.appendChild(seekBtn);
      top.appendChild(rangeEl);
      top.appendChild(statsEl);

      const titleInput = document.createElement('input');
      titleInput.type = 'text';
      titleInput.className = 'cc-cut-title-input';
      titleInput.value = cut.suggestedTitle || '';
      titleInput.addEventListener('keydown', (ev) => ev.stopPropagation());
      titleInput.addEventListener('input', () => {
        cut.suggestedTitle = titleInput.value;
        const key = Math.round(cut.timestampSec);
        const prev = this.cutOverrides.get(key) || {};
        this.cutOverrides.set(key, { ...prev, suggestedTitle: cut.suggestedTitle });
      });

      card.appendChild(top);
      card.appendChild(titleInput);

      const topComment = cut.topComments?.[0];
      const showSummaryBtn = this.settings.peakSummaryEnabled !== false;
      if (topComment?.cleanText || showSummaryBtn) {
        const foot = document.createElement('div');
        foot.className = 'cc-cut-foot';

        const sub = document.createElement('div');
        sub.className = 'cc-cut-sub';
        sub.textContent = topComment?.cleanText ? `${topComment.author}: ${topComment.cleanText}` : '';
        foot.appendChild(sub);

        if (showSummaryBtn) {
          const sumBtn = document.createElement('button');
          sumBtn.type = 'button';
          sumBtn.className = 'cc-cut-summary-btn';
          sumBtn.textContent = t('viewSummaryBtn', {}, lang);
          sumBtn.addEventListener('click', () => {
            this.onOpenPeakSummary?.(cut);
          });
          foot.appendChild(sumBtn);
        }

        card.appendChild(foot);
      }

      frag.appendChild(card);
    }

    this.cutsListEl.appendChild(frag);
  }

  _downloadTextFile(content, filename, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  async _handleExport(kind) {
    const lang = this.settings.language || 'pt-BR';
    const selectedCuts = this.cuts.filter((c) => c.selected !== false);
    if (selectedCuts.length === 0) {
      this.onToast?.(t('toastNoCutsSelected', {}, lang));
      return;
    }

    const safeVid = String(this.videoId || 'video').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'video';
    const titleNode =
      document.querySelector('h1.ytd-watch-metadata yt-formatted-string') ||
      document.querySelector('#title h1 yt-formatted-string');
    const videoTitle =
      titleNode?.textContent?.trim() ||
      document.title.replace(/\s*-\s*YouTube$/i, '').trim() ||
      `ChronoChat ${safeVid}`;
    const fps = Number(this.settings.editorFps) || 30;
    const duration = Number.isFinite(this.videoEl?.duration) ? this.videoEl.duration : 0;

    if (kind === 'chapters') {
      const chapters = exportYouTubeChapters(selectedCuts, {
        includeIntro: this.settings.editorIncludeIntroChapter !== false,
        introLabel: t('editorIntroDefault', {}, lang)
      });
      try {
        await navigator.clipboard.writeText(chapters);
        this.onToast?.(t('toastChaptersCopied', {}, lang));
      } catch {
        this._downloadTextFile(chapters, `chronochat-${safeVid}-chapters.txt`, 'text/plain;charset=utf-8');
        this.onToast?.(t('toastCutExported', { format: 'TXT' }, lang));
      }
      return;
    }

    if (kind === 'edl') {
      const edl = exportCmx3600Edl(selectedCuts, { title: videoTitle, fps });
      this._downloadTextFile(edl, `chronochat-${safeVid}-cuts.edl`, 'text/plain;charset=utf-8');
      this.onToast?.(t('toastCutExported', { format: 'EDL' }, lang));
      return;
    }

    if (kind === 'xml') {
      const xml = exportFcp7Xml(selectedCuts, { title: videoTitle, fps, videoDuration: duration });
      this._downloadTextFile(xml, `chronochat-${safeVid}-cuts.xml`, 'application/xml;charset=utf-8');
      this.onToast?.(t('toastCutExported', { format: 'XML' }, lang));
      return;
    }

    if (kind === 'csv') {
      const csv = exportCutsCsv(selectedCuts);
      this._downloadTextFile(csv, `chronochat-${safeVid}-cuts.csv`, 'text/csv;charset=utf-8');
      this.onToast?.(t('toastCutExported', { format: 'CSV' }, lang));
    }
  }

  /**
   * Removes player button, quick timestamp buttons, drawer, observers, and timers.
   */
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;

    document.removeEventListener('fullscreenchange', this._onFullscreenChange);
    this._controlsObserver?.disconnect();
    this._commentsObserver?.disconnect();
    this._resizeObserver?.disconnect();
    if (this._quickTimerId !== null) {
      clearInterval(this._quickTimerId);
      this._quickTimerId = null;
    }

    this.playerBtnEl?.remove();
    this._removeQuickButtons();
    this.hostEl?.remove();
    this.entries = [];
  }
}
