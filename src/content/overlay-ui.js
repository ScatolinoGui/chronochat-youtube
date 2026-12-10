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

import { logger } from '../shared/defaults.js';
import { t } from '../shared/i18n.js';
import { sanitizeHttpsUrl, stripLeadingRedundantTimestamp } from '../shared/timestamp-parser.js';

const ROOT_ID = 'chronochat-root';
const DANMAKU_LANE_HEIGHT = 44;
const DANMAKU_TOP_MARGIN = 22;
const DANMAKU_MAX_VERTICAL_RATIO = 0.62;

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
    .cc-stage[data-mode="spotlight"] .cc-card-header {
      justify-content: center;
    }

    /* Card Header */
    .cc-card-header {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-bottom: 5px;
      flex-wrap: wrap;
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
      max-width: min(150px, 44%);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      opacity: 0.95;
    }

    .cc-meta-right {
      margin-left: auto;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 0.85em;
      opacity: 0.9;
    }
    .cc-stage[data-mode="spotlight"] .cc-meta-right {
      margin-left: 8px;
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
    }

    .cc-badge-hype {
      color: #fde047;
      background: rgba(250, 204, 21, 0.16);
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

    /* Hover-to-Freeze timer bar */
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
    .cc-freeze-pill {
      position: absolute;
      top: 6px;
      right: 8px;
      font-size: 10px;
      font-weight: 700;
      padding: 1px 6px;
      border-radius: 999px;
      background: rgba(0, 0, 0, 0.65);
      color: #ffffff;
      opacity: 0;
      pointer-events: none;
      transition: opacity 140ms ease;
    }
    .cc-card.cc-frozen .cc-freeze-pill {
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
      max-width: 72vw;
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
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 420px;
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
      gap: 8px;
    }
    .cc-btn {
      border: 1px solid rgba(255, 255, 255, 0.2);
      background: rgba(255, 255, 255, 0.08);
      color: var(--cc-text, #f8fafc);
      border-radius: 8px;
      padding: 6px 12px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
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
  constructor({ playerEl, videoEl, settings, onSaveSettings }) {
    this.playerEl = playerEl;
    this.videoEl = videoEl;
    this.settings = settings;
    this.onSaveSettings = onSaveSettings;

    this.destroyed = false;
    this.isVideoPaused = Boolean(videoEl?.paused);
    this.isAdActive = false;
    this.areControlsVisible = !playerEl?.classList.contains('ytp-autohide');

    /** @type {Map<string, { el: HTMLElement, entry: object, remainingMs: number, totalMs: number, lastTickAt: number, frozen: boolean, timerId: number | null, animation?: Animation, laneIndex?: number }>} */
    this.activeItems = new Map();
    this.danmakuLaneFreeAt = [];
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

    this.danmakuLayerEl = document.createElement('div');
    this.danmakuLayerEl.className = 'cc-danmaku-layer';

    this.dragHudEl = document.createElement('div');
    this.dragHudEl.className = 'cc-drag-hud';

    this.viewportEl.appendChild(this.stageEl);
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

  /**
   * Updates settings immediately without re-mounting or losing active items unless mode changed.
   * @param {object} nextSettings
   */
  updateSettings(nextSettings) {
    if (this.destroyed) return;
    const prevMode = this.settings.displayMode;
    this.settings = nextSettings;
    this._applyThemeAndPosition();

    if (prevMode !== nextSettings.displayMode) {
      this.clearActive();
    }
    this._syncViewportVisibility();
  }

  /**
   * Updates video paused state (pauses danmaku animations and handles hideOnPause).
   * @param {boolean} paused
   */
  setVideoPaused(paused) {
    this.isVideoPaused = Boolean(paused);
    for (const item of this.activeItems.values()) {
      if (item.animation) {
        if (this.isVideoPaused || item.frozen) {
          item.animation.pause();
        } else {
          item.animation.play();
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
    if (this.destroyed || !this.settings.enabled) return;

    const mode = this.settings.displayMode || 'stack';
    const isHype = Boolean(meta.isHype);

    if (isHype) {
      this._playHypeSound();
    }

    if (mode === 'danmaku') {
      this._showDanmaku(entry, durationMs, isHype);
      return;
    }

    // Pill and Spotlight show 1 card at a time; Stack trims oldest if full.
    if (mode === 'pill' || mode === 'spotlight') {
      this.clearActive();
    } else if (mode === 'stack') {
      const maxSlots = Math.max(1, Number(this.settings.maxSimultaneous) || 3);
      while (this.activeItems.size >= maxSlots) {
        const oldestKey = this.activeItems.keys().next().value;
        this._removeItem(oldestKey, true);
      }
    }

    const card = this._buildCardElement(entry, isHype, mode);
    this.stageEl.appendChild(card);

    const record = {
      el: card,
      entry,
      totalMs: durationMs,
      remainingMs: durationMs,
      lastTickAt: performance.now(),
      frozen: false,
      timerId: null
    };

    const instanceKey = `${entry.id}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    this.activeItems.set(instanceKey, record);

    this._attachCardInteractions(instanceKey, record, mode);
    this._startExpirationTicker(instanceKey, record);
  }

  /**
   * Builds a safe DOM card element for pill, stack, or spotlight modes (zero innerHTML).
   * @param {object} entry
   * @param {boolean} isHype
   * @param {string} mode
   * @returns {HTMLElement}
   */
  _buildCardElement(entry, isHype, mode) {
    const s = this.settings;
    const card = document.createElement('article');
    const animClass = `cc-anim-${s.animationType || 'slide-up'}`;
    card.className = `cc-card ${animClass}`;
    if (isHype) card.classList.add('cc-hype');
    if (mode === 'pill' || mode === 'stack') card.classList.add('cc-draggable');

    const header = document.createElement('div');
    header.className = 'cc-card-header';

    // Avatar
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

    // Timestamp badge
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

    // Author
    if (s.showAuthor) {
      const authorEl = document.createElement('span');
      authorEl.className = 'cc-author';
      authorEl.textContent = entry.author || 'Anonymous';
      header.appendChild(authorEl);
    }

    // Right badges (pinned, creator heart, likes, hype)
    const metaRight = document.createElement('div');
    metaRight.className = 'cc-meta-right';

    if (s.showPinnedBadge && entry.isPinned) {
      const pin = document.createElement('span');
      pin.className = 'cc-badge-pill';
      pin.textContent = `📌 ${t('pinnedBadge', {}, s.language)}`;
      metaRight.appendChild(pin);
    }

    if (s.showCreatorHeart && entry.isCreatorHearted) {
      const heart = document.createElement('span');
      heart.className = 'cc-badge-pill';
      heart.title = t('creatorHeartTooltip', {}, s.language);
      heart.textContent = '❤️';
      metaRight.appendChild(heart);
    }

    if (isHype) {
      const hypeBadge = document.createElement('span');
      hypeBadge.className = 'cc-badge-pill cc-badge-hype';
      hypeBadge.textContent = '🔥 Hype';
      metaRight.appendChild(hypeBadge);
    }

    if (s.showLikes && entry.likes > 0) {
      const likes = document.createElement('span');
      likes.className = 'cc-badge-pill';
      likes.textContent = `👍 ${entry.likesFormatted || entry.likes}`;
      metaRight.appendChild(likes);
    }

    if (metaRight.childElementCount > 0) {
      header.appendChild(metaRight);
    }

    card.appendChild(header);

    // Body + Anti-Spoiler wrapper
    const bodyWrap = document.createElement('div');
    bodyWrap.className = 'cc-body-wrap';

    const textEl = document.createElement('p');
    textEl.className = 'cc-text';
    const rawDisplay = s.stripLeadingTimestamp !== false
      ? stripLeadingRedundantTimestamp(entry.text || '', entry.timestampSec)
      : (entry.lineText || entry.text || '');
    textEl.textContent = rawDisplay;
    bodyWrap.appendChild(textEl);

    if (this._isSpoiler(entry)) {
      bodyWrap.classList.add('cc-spoiler');
      const spoilerTag = document.createElement('span');
      spoilerTag.className = 'cc-spoiler-tag';
      spoilerTag.textContent = `🛡️ ${t('spoilerHiddenText', {}, s.language)}`;
      bodyWrap.appendChild(spoilerTag);
    }

    card.appendChild(bodyWrap);

    // Hover-to-freeze progress & pause indicator
    const freezePill = document.createElement('span');
    freezePill.className = 'cc-freeze-pill';
    freezePill.textContent = '⏸';
    card.appendChild(freezePill);

    const freezeBar = document.createElement('div');
    freezeBar.className = 'cc-freeze-bar';
    const freezeFill = document.createElement('div');
    freezeFill.className = 'cc-freeze-fill';
    freezeBar.appendChild(freezeFill);
    card.appendChild(freezeBar);

    return card;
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
  _showDanmaku(entry, durationMs, isHype) {
    const playerRect = this.playerEl.getBoundingClientRect();
    const usableHeight = Math.max(80, playerRect.height * DANMAKU_MAX_VERTICAL_RATIO);
    const maxLanes = Math.max(1, Math.floor((usableHeight - DANMAKU_TOP_MARGIN) / DANMAKU_LANE_HEIGHT));

    const now = performance.now();
    let chosenLane = 0;
    let foundFree = false;
    for (let i = 0; i < maxLanes; i += 1) {
      if ((this.danmakuLaneFreeAt[i] || 0) <= now) {
        chosenLane = i;
        foundFree = true;
        break;
      }
    }
    if (!foundFree) {
      // Pick the lane that frees up earliest.
      let earliestTime = Infinity;
      for (let i = 0; i < maxLanes; i += 1) {
        const freeAt = this.danmakuLaneFreeAt[i] || 0;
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

    if (this.settings.showTimestampBadge) {
      const ts = document.createElement('span');
      ts.className = 'cc-ts-badge';
      ts.textContent = entry.timestampFormatted || '0:00';
      itemEl.appendChild(ts);
    }
    if (this.settings.showAuthor) {
      const auth = document.createElement('strong');
      auth.textContent = `${entry.author}:`;
      itemEl.appendChild(auth);
    }
    const textSpan = document.createElement('span');
    textSpan.className = 'cc-danmaku-text';
    textSpan.textContent = this.settings.stripLeadingTimestamp !== false
      ? stripLeadingRedundantTimestamp(entry.text || '', entry.timestampSec)
      : (entry.lineText || entry.text || '');
    itemEl.appendChild(textSpan);

    if (this.settings.showLikes && entry.likes > 0) {
      const likes = document.createElement('span');
      likes.className = 'cc-badge-pill';
      likes.textContent = `👍 ${entry.likesFormatted || entry.likes}`;
      itemEl.appendChild(likes);
    }

    this.danmakuLayerEl.appendChild(itemEl);

    const itemWidth = itemEl.getBoundingClientRect().width || 240;
    const travelPx = playerRect.width + itemWidth + 40;
    const travelMs = Math.max(5500, Math.min(13000, durationMs + 2800));

    // Reserve lane until tail enters well past the right edge.
    const laneHoldMs = travelMs * ((itemWidth + 48) / Math.max(1, travelPx));
    this.danmakuLaneFreeAt[chosenLane] = now + laneHoldMs;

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

    const instanceKey = `dm_${entry.id}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const record = {
      el: itemEl,
      entry,
      totalMs: travelMs,
      remainingMs: travelMs,
      lastTickAt: now,
      frozen: false,
      timerId: null,
      animation,
      laneIndex: chosenLane
    };
    this.activeItems.set(instanceKey, record);

    animation.onfinish = () => {
      this._removeItem(instanceKey, false);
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
  _attachCardInteractions(key, record, mode) {
    const card = record.el;
    const fillEl = card.querySelector('.cc-freeze-fill');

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
    if (mode === 'pill' || mode === 'stack') {
      card.addEventListener('pointerdown', (downEv) => {
        if (downEv.button !== 0) return;
        if (downEv.target instanceof HTMLElement && downEv.target.closest('.cc-ts-badge')) {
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

          this.dragHudEl.textContent = `X: ${xPct.toFixed(1)}% • Y: ${yPct.toFixed(1)}%`;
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
    const fillEl = record.el.querySelector('.cc-freeze-fill');
    record.timerId = setInterval(() => {
      if (this.destroyed || !this.activeItems.has(key)) {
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
        this._removeItem(key, true);
      }
    }, 100);
  }

  /**
   * Removes an item smoothly (with leave animation) or immediately.
   * @param {string} key
   * @param {boolean} animate
   */
  _removeItem(key, animate) {
    const record = this.activeItems.get(key);
    if (!record) return;

    if (record.timerId !== null) {
      clearInterval(record.timerId);
      record.timerId = null;
    }
    this.activeItems.delete(key);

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
    author.textContent = entry.author || 'Anonymous';

    const likes = document.createElement('span');
    likes.className = 'cc-meta-right';
    likes.textContent = entry.likes > 0 ? `👍 ${entry.likesFormatted || entry.likes}` : '';

    titleRow.appendChild(tsBtn);
    titleRow.appendChild(author);
    titleRow.appendChild(likes);

    const body = document.createElement('p');
    body.className = 'cc-popover-fulltext';
    body.textContent = entry.fullText || entry.text || '';

    const actions = document.createElement('div');
    actions.className = 'cc-popover-actions';

    const jumpBtn = document.createElement('button');
    jumpBtn.type = 'button';
    jumpBtn.className = 'cc-btn cc-btn-accent';
    jumpBtn.textContent = `${entry.timestampFormatted || '0:00'} ▶`;
    jumpBtn.addEventListener('click', () => {
      if (this.videoEl && Number.isFinite(entry.timestampSec)) {
        this.videoEl.currentTime = entry.timestampSec;
      }
      backdrop.remove();
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'cc-btn';
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => backdrop.remove());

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
    this._classObserver?.disconnect();
    this._resizeObserver?.disconnect();
    document.removeEventListener('fullscreenchange', this._onFullscreenChange);

    if (this.audioCtx && this.audioCtx.state !== 'closed') {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }

    this.hostEl?.remove();
  }
}
