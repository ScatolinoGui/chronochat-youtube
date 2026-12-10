/**
 * ChronoChat Radar Drawer & Quick Timestamp Inserter (Stage 3).
 *
 * - Adds a discreet Radar button + timestamp counter badge in .ytp-right-controls.
 * - Renders a sliding Shadow DOM side drawer (#chronochat-radar-root) inside #movie_player
 *   with instant search, filters (All, Top liked, Creator ❤️, Chronological),
 *   click-to-seek (timestamp - 1s), and "Jump to next Hype moment".
 * - Observes YouTube comment boxes (ytd-commentbox #contenteditable-root) to add a
 *   "⏱️ Inserir H:MM:SS" button inserting current playback timestamp at the cursor.
 * - Strict XSS safety: zero innerHTML anywhere.
 */

import { t } from '../shared/i18n.js';
import { formatTimestamp, sanitizeHttpsUrl } from '../shared/timestamp-parser.js';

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
      z-index: 44;
      pointer-events: none;
      overflow: hidden;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      color: #f8fafc;
    }

    * {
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
      top: 0;
      right: 0;
      bottom: 0;
      width: min(370px, 92%);
      background: rgba(13, 16, 26, 0.94);
      border-left: 1px solid rgba(255, 255, 255, 0.14);
      backdrop-filter: blur(18px);
      -webkit-backdrop-filter: blur(18px);
      box-shadow: -12px 0 36px rgba(0, 0, 0, 0.65);
      display: flex;
      flex-direction: column;
      transform: translateX(100%);
      transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
      pointer-events: auto;
    }

    .cc-drawer.cc-open {
      transform: translateX(0);
    }

    .cc-drawer-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 14px 16px 10px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.1);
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
      background: rgba(255, 255, 255, 0.08);
      border: 1px solid rgba(255, 255, 255, 0.14);
      color: #f8fafc;
      border-radius: 8px;
      width: 28px;
      height: 28px;
      font-size: 16px;
      line-height: 1;
      cursor: pointer;
    }
    .cc-close-btn:hover {
      background: rgba(255, 255, 255, 0.16);
    }

    .cc-toolbar {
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
      background: rgba(255, 255, 255, 0.07);
      border: 1px solid rgba(255, 255, 255, 0.12);
      color: #cbd5e1;
      border-radius: 999px;
      padding: 4px 10px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
    }
    .cc-filter-btn.cc-active {
      background: var(--cc-accent, #ff3b5c);
      border-color: transparent;
      color: #ffffff;
    }

    .cc-hype-jump-btn {
      width: 100%;
      border: 1px solid rgba(250, 204, 21, 0.4);
      background: rgba(250, 204, 21, 0.14);
      color: #fde047;
      border-radius: 8px;
      padding: 7px 10px;
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
      text-align: center;
    }
    .cc-hype-jump-btn:hover {
      background: rgba(250, 204, 21, 0.24);
    }

    .cc-list {
      flex: 1;
      overflow-y: auto;
      padding: 10px 12px 18px;
      display: flex;
      flex-direction: column;
      gap: 8px;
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
      transition: background 140ms ease, border-color 140ms ease;
    }
    .cc-item:hover {
      background: rgba(255, 255, 255, 0.11);
      border-color: var(--cc-accent, #ff3b5c);
    }

    .cc-item-top {
      display: flex;
      align-items: center;
      gap: 7px;
      font-size: 11.5px;
    }

    .cc-item-avatar {
      width: 18px;
      height: 18px;
      border-radius: 50%;
      object-fit: cover;
      flex-shrink: 0;
    }

    .cc-item-time {
      background: var(--cc-accent, #ff3b5c);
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
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      flex: 1;
    }

    .cc-item-meta {
      font-size: 11px;
      color: #cbd5e1;
      flex-shrink: 0;
    }

    .cc-item-text {
      margin: 0;
      font-size: 12.5px;
      line-height: 1.4;
      color: #e2e8f0;
      word-break: break-word;
    }

    .cc-item-text.cc-blur {
      filter: blur(5px);
    }
    .cc-item:hover .cc-item-text.cc-blur {
      filter: blur(0);
    }

    .cc-empty {
      text-align: center;
      color: #94a3b8;
      font-size: 12.5px;
      padding: 28px 12px;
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
  constructor({ playerEl, videoEl, settings, onJumpNextHype }) {
    this.playerEl = playerEl;
    this.videoEl = videoEl;
    this.settings = settings;
    this.onJumpNextHype = onJumpNextHype;

    this.destroyed = false;
    this.drawerOpen = false;
    this.entries = [];
    this.searchQuery = '';
    this.activeFilter = 'all'; // 'all' | 'top' | 'hearted' | 'chrono'

    this.hostEl = null;
    this.shadow = null;
    this.playerBtnEl = null;
    this.playerBtnBadgeEl = null;
    this.quickButtons = new Set();

    this._controlsObserver = null;
    this._commentsObserver = null;
    this._quickTimerId = null;
    this._onFullscreenChange = () => {
      if (this.destroyed) return;
      if (this.hostEl && !this.hostEl.isConnected && this.playerEl?.isConnected) {
        this.playerEl.appendChild(this.hostEl);
      }
      this._ensurePlayerButton();
    };
    document.addEventListener('fullscreenchange', this._onFullscreenChange);

    this._mountDrawer();
    this._ensurePlayerButton();
    this._startCommentBoxObserver();
    this._applySettings();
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
    this.backdropEl.addEventListener('click', () => this.close());

    this.drawerEl = document.createElement('aside');
    this.drawerEl.className = 'cc-drawer';

    // Header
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
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => this.close());

    head.appendChild(titleWrap);
    head.appendChild(closeBtn);

    // Toolbar (Search + Filters + Hype Jump)
    const toolbar = document.createElement('div');
    toolbar.className = 'cc-toolbar';

    this.searchInputEl = document.createElement('input');
    this.searchInputEl.type = 'search';
    this.searchInputEl.className = 'cc-search';
    this.searchInputEl.addEventListener('input', () => {
      this.searchQuery = this.searchInputEl.value.trim().toLowerCase();
      this._renderList();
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
        this._syncFilterButtons();
        this._renderList();
      });
      this.filterButtons[filterKey] = btn;
      this.filtersWrapEl.appendChild(btn);
    }

    this.jumpHypeBtnEl = document.createElement('button');
    this.jumpHypeBtnEl.type = 'button';
    this.jumpHypeBtnEl.className = 'cc-hype-jump-btn';
    this.jumpHypeBtnEl.addEventListener('click', () => this.onJumpNextHype?.());

    toolbar.appendChild(this.searchInputEl);
    toolbar.appendChild(this.filtersWrapEl);
    toolbar.appendChild(this.jumpHypeBtnEl);

    this.listEl = document.createElement('div');
    this.listEl.className = 'cc-list';

    this.drawerEl.appendChild(head);
    this.drawerEl.appendChild(toolbar);
    this.drawerEl.appendChild(this.listEl);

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

    const updateLabel = () => {
      const timeStr = formatTimestamp(this.videoEl?.currentTime || 0);
      btn.textContent = t('quickInsertLabel', { time: timeStr }, this.settings.language);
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
    if (this.drawerOpen) {
      this._renderList();
    }
  }

  /**
   * Updates settings at runtime.
   * @param {object} nextSettings
   */
  updateSettings(nextSettings) {
    if (this.destroyed) return;
    this.settings = nextSettings;
    this._applySettings();
    if (!this.settings.quickTimestampBtnEnabled || !this.settings.enabled) {
      this._removeQuickButtons();
    }
    if (this.drawerOpen) {
      this._renderList();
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
    this.filterButtons.hearted.textContent = t('filterHearted', {}, lang);
    this.filterButtons.chrono.textContent = t('filterChrono', {}, lang);
    this.jumpHypeBtnEl.textContent = t('jumpNextHype', {}, lang);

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
    this.backdropEl.classList.add('cc-open');
    this.drawerEl.classList.add('cc-open');
    this._renderList();
    setTimeout(() => {
      if (!this.destroyed && this.drawerOpen) {
        this.searchInputEl?.focus();
      }
    }, 60);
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

  _shouldBlur(entry) {
    if (this.settings.spoilerBlurEnabled && entry.timestampSec > (this.videoEl?.currentTime || 0)) {
      return true;
    }
    const kws = this.settings.spoilerKeywords;
    if (!Array.isArray(kws) || kws.length === 0) return false;
    const text = `${entry.text || ''} ${entry.fullText || ''}`.toLowerCase();
    return kws.some((kw) => kw && text.includes(String(kw).toLowerCase()));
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
    if (items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cc-empty';
      empty.textContent = t('radarEmpty', {}, this.settings.language);
      this.listEl.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const entry of items) {
      const card = document.createElement('button');
      card.type = 'button';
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
      const metaParts = [];
      if (entry.isPinned) metaParts.push('📌');
      if (entry.isCreatorHearted) metaParts.push('❤️');
      if (entry.likes > 0) metaParts.push(`👍 ${entry.likesFormatted || entry.likes}`);
      meta.textContent = metaParts.join(' ');

      top.appendChild(time);
      top.appendChild(author);
      if (meta.textContent) top.appendChild(meta);

      const body = document.createElement('p');
      body.className = 'cc-item-text';
      if (this._shouldBlur(entry)) body.classList.add('cc-blur');
      body.textContent = entry.text || '';

      card.appendChild(top);
      card.appendChild(body);

      card.addEventListener('click', () => {
        if (this.videoEl && Number.isFinite(entry.timestampSec)) {
          this.videoEl.currentTime = Math.max(0, entry.timestampSec - 1);
        }
      });

      frag.appendChild(card);
    }

    this.listEl.appendChild(frag);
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
