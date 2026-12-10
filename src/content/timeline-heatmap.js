/**
 * ChronoChat Timeline Hype Heatmap & Smart Anti-Collision Tooltip (Clean Timeline).
 *
 * - Renders an isolated Shadow DOM SVG curve + markers over .ytp-progress-bar-container.
 * - Mounts an independent Shadow DOM tooltip host directly inside #movie_player (z-index 200)
 *   so comments ALWAYS appear cleanly above YouTube's native .ytp-tooltip storyboard preview.
 * - Supports Clean Bar settings: hideYoutubeHeatmap, timelineStyle ('curve-only' | 'markers-only' | 'full' | 'disabled'),
 *   timelineUltraClean (show on hover only), heatmapHeightPx (14..48), heatmapOpacity (15..100),
 *   markerDensity (1..5), and heatmapTooltipEnabled.
 * - Zero innerHTML: uses document.createElementNS + textContent exclusively.
 */

import { t } from '../shared/i18n.js';
import { formatTimestamp } from '../shared/timestamp-parser.js';

const HEATMAP_ROOT_ID = 'chronochat-heatmap-root';
const TOOLTIP_ROOT_ID = 'chronochat-timeline-tooltip-root';
const CLEAN_STYLE_ID = 'chronochat-player-clean-style';
const HIDE_YT_HEATMAP_CLASS = 'chronochat-hide-yt-heatmap';
const SVG_NS = 'http://www.w3.org/2000/svg';
const BUCKET_COUNT = 100;

const DENSITY_CONFIG = {
  1: { minGapBuckets: 9, maxMarkers: 7 },
  2: { minGapBuckets: 6, maxMarkers: 11 },
  3: { minGapBuckets: 4, maxMarkers: 16 },
  4: { minGapBuckets: 2, maxMarkers: 24 },
  5: { minGapBuckets: 1, maxMarkers: 36 }
};

/**
 * Generates a smooth cubic Bezier SVG path string through [x, y] points.
 * @param {Array<[number, number]>} points
 * @returns {string}
 */
function buildSmoothPath(points) {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0][0]} ${points[0][1]}`;

  let d = `M ${points[0][0].toFixed(1)} ${points[0][1].toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];

    const cp1x = p1[0] + (p2[0] - p0[0]) / 6;
    const cp1y = p1[1] + (p2[1] - p0[1]) / 6;
    const cp2x = p2[0] - (p3[0] - p1[0]) / 6;
    const cp2y = p2[1] - (p3[1] - p1[1]) / 6;

    d += ` C ${cp1x.toFixed(1)} ${Math.min(100, Math.max(2, cp1y)).toFixed(1)}, ${cp2x.toFixed(1)} ${Math.min(100, Math.max(2, cp2y)).toFixed(1)}, ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
  }
  return d;
}

/**
 * Ensures the scoped player style rule for hiding YouTube's native "Most Replayed" heatmap exists.
 */
function ensurePlayerCleanStyle() {
  if (typeof document === 'undefined' || !document.head) return;
  if (document.getElementById(CLEAN_STYLE_ID)) return;

  const style = document.createElement('style');
  style.id = CLEAN_STYLE_ID;
  style.textContent = `
    #movie_player.${HIDE_YT_HEATMAP_CLASS} .ytp-heat-map-container,
    #movie_player.${HIDE_YT_HEATMAP_CLASS} .ytp-modern-heat-map,
    #movie_player.${HIDE_YT_HEATMAP_CLASS} .ytp-heat-map-chapter,
    #movie_player.${HIDE_YT_HEATMAP_CLASS} .ytp-heat-map-svg,
    .html5-video-player.${HIDE_YT_HEATMAP_CLASS} .ytp-heat-map-container,
    .html5-video-player.${HIDE_YT_HEATMAP_CLASS} .ytp-modern-heat-map {
      display: none !important;
      opacity: 0 !important;
      pointer-events: none !important;
    }
  `;
  document.head.appendChild(style);
}

function buildHeatmapStyles() {
  return `
    :host {
      all: initial;
      position: absolute;
      left: 0;
      right: 0;
      bottom: 100%;
      height: var(--cc-hm-height, 24px);
      pointer-events: none;
      z-index: 28;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }

    * {
      box-sizing: border-box;
    }

    .cc-hm-wrap {
      position: relative;
      width: 100%;
      height: 100%;
      pointer-events: none;
      opacity: var(--cc-hm-opacity, 0.55);
      transition: opacity 180ms ease;
    }

    .cc-hm-wrap.cc-hidden {
      display: none;
    }

    .cc-hm-wrap.cc-ultra-clean {
      opacity: 0;
    }

    .cc-hm-wrap.cc-ultra-clean.cc-bar-hovered {
      opacity: var(--cc-hm-opacity, 0.55);
    }

    .cc-hm-svg {
      display: block;
      width: 100%;
      height: 100%;
      overflow: visible;
      pointer-events: none;
    }

    .cc-hm-svg.cc-hidden {
      display: none;
    }

    .cc-hm-markers {
      position: absolute;
      left: 0;
      right: 0;
      bottom: -3px;
      height: 14px;
      pointer-events: none;
    }

    .cc-hm-markers.cc-hidden {
      display: none;
    }

    /* Full mode circular markers */
    .cc-hm-marker {
      position: absolute;
      bottom: 0;
      width: 8px;
      height: 8px;
      transform: translateX(-50%);
      border-radius: 50%;
      background: var(--cc-hm-color, #ff3b5c);
      border: 1.5px solid rgba(255, 255, 255, 0.92);
      box-shadow: 0 0 6px rgba(0, 0, 0, 0.7);
      cursor: pointer;
      pointer-events: auto;
      padding: 0;
      transition: transform 140ms ease, box-shadow 140ms ease;
    }

    .cc-hm-marker:hover,
    .cc-hm-marker:focus-visible {
      transform: translateX(-50%) scale(1.45);
      box-shadow: 0 0 10px var(--cc-hm-color, #ff3b5c);
      outline: none;
      z-index: 3;
    }

    /* Subtle markers-only mode: slim vertical ticks right on the progress bar line */
    .cc-hm-markers.cc-subtle {
      bottom: -5px;
      height: 10px;
    }

    .cc-hm-markers.cc-subtle .cc-hm-marker {
      width: 3px;
      height: 8px;
      border-radius: 2px;
      border: none;
      box-shadow: 0 0 4px rgba(0, 0, 0, 0.85);
      opacity: 0.9;
    }

    .cc-hm-markers.cc-subtle .cc-hm-marker:hover,
    .cc-hm-markers.cc-subtle .cc-hm-marker:focus-visible {
      transform: translateX(-50%) scaleY(1.45) scaleX(1.3);
      opacity: 1;
    }
  `;
}

function buildTooltipStyles() {
  return `
    :host {
      all: initial;
      position: absolute;
      inset: 0;
      z-index: 200;
      pointer-events: none;
      overflow: hidden;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }

    * {
      box-sizing: border-box;
    }

    .cc-hm-tooltip {
      position: absolute;
      left: 0;
      bottom: 60px;
      width: 290px;
      max-width: calc(100% - 20px);
      background: rgba(12, 15, 24, 0.95);
      color: #f8fafc;
      border: 1px solid rgba(255, 255, 255, 0.18);
      border-radius: 10px;
      padding: 9px 11px;
      box-shadow: 0 14px 32px rgba(0, 0, 0, 0.72);
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
      pointer-events: none;
      opacity: 0;
      transform: translateY(4px);
      transition: opacity 120ms ease, transform 120ms ease;
    }

    .cc-hm-tooltip.cc-visible {
      opacity: 1;
      transform: translateY(0);
    }

    .cc-hm-tt-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 6px;
      padding-bottom: 5px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.1);
      font-size: 11px;
    }

    .cc-hm-tt-time {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      font-weight: 700;
      color: var(--cc-hm-color, #ff3b5c);
    }

    .cc-hm-tt-count {
      color: #cbd5e1;
      font-weight: 600;
    }

    .cc-hm-tt-list {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .cc-hm-tt-item {
      font-size: 11.5px;
      line-height: 1.35;
      color: #f1f5f9;
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
      overflow: hidden;
      word-break: break-word;
    }

    .cc-hm-tt-item.cc-blur {
      filter: blur(4px);
    }

    .cc-hm-tt-ts {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      font-size: 10.5px;
      font-weight: 700;
      color: var(--cc-hm-color, #ff3b5c);
      margin-right: 5px;
    }

    .cc-hm-tt-author {
      font-weight: 700;
      color: #93c5fd;
      margin-right: 4px;
    }

    .cc-hm-tt-more {
      margin-top: 5px;
      padding-top: 4px;
      border-top: 1px dashed rgba(255, 255, 255, 0.12);
      font-size: 10.5px;
      font-weight: 600;
      color: #94a3b8;
      text-align: right;
    }
  `;
}

export class TimelineHeatmap {
  /**
   * @param {object} options
   * @param {HTMLElement} options.playerEl
   * @param {HTMLVideoElement} options.videoEl
   * @param {object} options.settings
   */
  constructor({ playerEl, videoEl, settings }) {
    this.playerEl = playerEl;
    this.videoEl = videoEl;
    this.settings = settings;

    this.destroyed = false;
    this.entries = [];
    this.sortedEntries = [];
    /** @type {Array<{ bucketIndex: number, timestampSec: number, count: number, score: number, topEntries: Array<object> }>} */
    this.peaks = [];

    this.hostEl = null;
    this.shadow = null;
    this.wrapEl = null;
    this.svgEl = null;
    this.markersEl = null;

    this.tooltipHostEl = null;
    this.tooltipShadow = null;
    this.tooltipEl = null;

    this.containerEl = null;
    this.chromeBottomEl = null;
    this.isBarHovered = false;
    this._rafId = null;
    this._lastPointerX = null;

    this._mountObserver = null;
    this._resizeObserver = null;
    this._onDurationChange = () => this.render();
    this._onBarPointerMove = this._handleBarPointerMove.bind(this);
    this._onBarPointerEnter = () => {
      this.isBarHovered = true;
      this._syncUltraCleanState();
    };
    this._onBarPointerLeave = () => {
      this.isBarHovered = false;
      this._lastPointerX = null;
      this._syncUltraCleanState();
      this._hideTooltip();
    };

    ensurePlayerCleanStyle();
    this.videoEl?.addEventListener('durationchange', this._onDurationChange);
    this._ensureMounted();
    this._syncNativeHeatmapVisibility();
  }

  /**
   * Mounts #chronochat-heatmap-root in .ytp-progress-bar-container AND
   * #chronochat-timeline-tooltip-root directly in #movie_player (above .ytp-tooltip).
   */
  _ensureMounted() {
    if (this.destroyed || !this.playerEl) return;

    // 1. Mount Tooltip host directly on playerEl so z-index beats .ytp-tooltip cleanly.
    if (!this.tooltipHostEl || this.tooltipHostEl.parentElement !== this.playerEl) {
      const existingTip = this.playerEl.querySelector(`#${TOOLTIP_ROOT_ID}`);
      if (existingTip) existingTip.remove();

      this.tooltipHostEl = document.createElement('div');
      this.tooltipHostEl.id = TOOLTIP_ROOT_ID;
      this.tooltipShadow = this.tooltipHostEl.attachShadow({ mode: 'open' });

      const tipStyle = document.createElement('style');
      tipStyle.textContent = buildTooltipStyles();

      this.tooltipEl = document.createElement('div');
      this.tooltipEl.className = 'cc-hm-tooltip';

      this.tooltipShadow.appendChild(tipStyle);
      this.tooltipShadow.appendChild(this.tooltipEl);
      this.playerEl.appendChild(this.tooltipHostEl);
    }

    // 2. Mount SVG heatmap & markers host inside .ytp-progress-bar-container.
    const barContainer = this.playerEl.querySelector('.ytp-progress-bar-container');
    if (!barContainer) {
      if (!this._mountObserver) {
        this._mountObserver = new MutationObserver(() => {
          if (this.destroyed) return;
          if (this.playerEl.querySelector('.ytp-progress-bar-container')) {
            this._mountObserver.disconnect();
            this._mountObserver = null;
            this._ensureMounted();
            this.render();
          }
        });
        this._mountObserver.observe(this.playerEl, { childList: true, subtree: true });
      }
      return;
    }

    if (this.hostEl && this.hostEl.parentElement === barContainer) {
      return;
    }

    this._unbindBarListeners();

    const existing = barContainer.querySelector(`#${HEATMAP_ROOT_ID}`);
    if (existing) existing.remove();

    this.containerEl = barContainer;
    this.chromeBottomEl = this.playerEl.querySelector('.ytp-chrome-bottom');

    this.hostEl = document.createElement('div');
    this.hostEl.id = HEATMAP_ROOT_ID;
    this.shadow = this.hostEl.attachShadow({ mode: 'open' });

    const styleEl = document.createElement('style');
    styleEl.textContent = buildHeatmapStyles();

    this.wrapEl = document.createElement('div');
    this.wrapEl.className = 'cc-hm-wrap';

    this.svgEl = document.createElementNS(SVG_NS, 'svg');
    this.svgEl.setAttribute('class', 'cc-hm-svg');
    this.svgEl.setAttribute('viewBox', '0 0 1000 100');
    this.svgEl.setAttribute('preserveAspectRatio', 'none');

    this.markersEl = document.createElement('div');
    this.markersEl.className = 'cc-hm-markers';

    this.wrapEl.appendChild(this.svgEl);
    this.wrapEl.appendChild(this.markersEl);

    this.shadow.appendChild(styleEl);
    this.shadow.appendChild(this.wrapEl);

    barContainer.appendChild(this.hostEl);

    // Passive pointer tracking on progress bar so we never interfere with scrubbing.
    barContainer.addEventListener('pointermove', this._onBarPointerMove, { passive: true });
    barContainer.addEventListener('pointerenter', this._onBarPointerEnter, { passive: true });
    barContainer.addEventListener('pointerleave', this._onBarPointerLeave, { passive: true });

    this._resizeObserver?.disconnect();
    this._resizeObserver = new ResizeObserver(() => {
      if (!this.destroyed) this._hideTooltip();
    });
    this._resizeObserver.observe(barContainer);
  }

  _unbindBarListeners() {
    if (this.containerEl) {
      this.containerEl.removeEventListener('pointermove', this._onBarPointerMove);
      this.containerEl.removeEventListener('pointerenter', this._onBarPointerEnter);
      this.containerEl.removeEventListener('pointerleave', this._onBarPointerLeave);
    }
  }

  setEntries(entries) {
    if (this.destroyed) return;
    this.entries = Array.isArray(entries) ? entries : [];
    this.sortedEntries = [...this.entries].sort(
      (a, b) => a.timestampSec - b.timestampSec || (b.likes || 0) - (a.likes || 0)
    );
    this.render();
  }

  updateSettings(nextSettings) {
    if (this.destroyed) return;
    this.settings = nextSettings;
    this._syncNativeHeatmapVisibility();
    this.render();
    if (!this.settings.enabled || this.settings.heatmapTooltipEnabled === false) {
      this._hideTooltip();
    }
  }

  getHypePeaks() {
    return this.peaks.map((p) => ({
      timestampSec: p.timestampSec,
      count: p.count,
      score: p.score
    }));
  }

  _syncNativeHeatmapVisibility() {
    if (!this.playerEl) return;
    const shouldHide = Boolean(this.settings.enabled && this.settings.hideYoutubeHeatmap);
    this.playerEl.classList.toggle(HIDE_YT_HEATMAP_CLASS, shouldHide);
  }

  _syncUltraCleanState() {
    if (!this.wrapEl) return;
    const ultra = Boolean(this.settings.timelineUltraClean);
    this.wrapEl.classList.toggle('cc-ultra-clean', ultra);
    this.wrapEl.classList.toggle('cc-bar-hovered', this.isBarHovered);
  }

  /**
   * Resolves effective visual style respecting timelineStyle + legacy heatmapEnabled/heatmapMarkersEnabled.
   * @returns {'curve-only' | 'markers-only' | 'full' | 'disabled'}
   */
  _resolveTimelineStyle() {
    if (!this.settings.enabled || !this.settings.heatmapEnabled) {
      return 'disabled';
    }
    const style = this.settings.timelineStyle || 'full';
    if (style === 'full' && this.settings.heatmapMarkersEnabled === false) {
      return 'curve-only';
    }
    return style;
  }

  render() {
    if (this.destroyed) return;
    this._ensureMounted();
    if (!this.hostEl || !this.wrapEl || !this.svgEl || !this.markersEl) return;

    const color = this.settings.heatmapColor || this.settings.accentColor || '#ff3b5c';
    const heightPx = Math.min(48, Math.max(14, Number(this.settings.heatmapHeightPx) || 24));
    const opacityRatio = Math.min(1, Math.max(0.15, (Number(this.settings.heatmapOpacity) || 55) / 100));

    this.hostEl.style.setProperty('--cc-hm-color', color);
    this.hostEl.style.setProperty('--cc-hm-height', `${heightPx}px`);
    this.hostEl.style.setProperty('--cc-hm-opacity', opacityRatio.toFixed(2));
    this.tooltipHostEl?.style.setProperty('--cc-hm-color', color);

    this._syncUltraCleanState();

    const duration = this.videoEl?.duration;
    const style = this._resolveTimelineStyle();

    if (!this.settings.enabled || !Number.isFinite(duration) || duration <= 0 || this.sortedEntries.length === 0) {
      this.wrapEl.classList.add('cc-hidden');
      this.peaks = [];
      return;
    }

    // 1. Aggregate into 100 weighted buckets (needed both for curve/markers and Alt+[/] hype peaks).
    const buckets = Array.from({ length: BUCKET_COUNT }, (_, idx) => ({
      idx,
      score: 0,
      count: 0,
      entries: []
    }));

    for (const entry of this.sortedEntries) {
      if (!entry || !Number.isFinite(entry.timestampSec)) continue;
      if (entry.timestampSec < 0 || entry.timestampSec > duration) continue;
      const bIdx = Math.min(BUCKET_COUNT - 1, Math.max(0, Math.floor((entry.timestampSec / duration) * BUCKET_COUNT)));
      const weight =
        1 +
        Math.log10(1 + Math.max(0, entry.likes || 0)) * 1.4 +
        (entry.isCreatorHearted ? 1.5 : 0) +
        (entry.isPinned ? 2.0 : 0);

      buckets[bIdx].score += weight;
      buckets[bIdx].count += 1;
      buckets[bIdx].entries.push(entry);
    }

    // 2. Cluster standout peak buckets according to markerDensity (1..5).
    const densityLevel = Math.min(5, Math.max(1, Math.round(Number(this.settings.markerDensity) || 3)));
    const { minGapBuckets, maxMarkers } = DENSITY_CONFIG[densityLevel];

    const candidates = buckets.filter((b) => b.count > 0).sort((a, b) => b.score - a.score);
    const selected = [];
    for (const cand of candidates) {
      if (selected.length >= maxMarkers) break;
      if (selected.some((s) => Math.abs(s.idx - cand.idx) < minGapBuckets)) continue;
      selected.push(cand);
    }

    this.peaks = selected
      .sort((a, b) => a.idx - b.idx)
      .map((b) => {
        const sortedBucket = [...b.entries].sort(
          (a, c) => (c.likes || 0) - (a.likes || 0) || a.timestampSec - c.timestampSec
        );
        const representativeSec =
          sortedBucket[0]?.timestampSec ?? ((b.idx + 0.5) / BUCKET_COUNT) * duration;
        return {
          bucketIndex: b.idx,
          timestampSec: representativeSec,
          count: b.count,
          score: b.score,
          topEntries: sortedBucket.slice(0, 3)
        };
      });

    if (style === 'disabled') {
      this.wrapEl.classList.add('cc-hidden');
      return;
    }

    this.wrapEl.classList.remove('cc-hidden');

    const showCurve = style === 'curve-only' || style === 'full';
    const showMarkers = (style === 'markers-only' || style === 'full') && this.settings.heatmapMarkersEnabled !== false;

    // 3. Render SVG curve if enabled.
    this.svgEl.classList.toggle('cc-hidden', !showCurve);
    if (showCurve) {
      this._renderSvgCurve(buckets, color);
    }

    // 4. Render markers if enabled.
    this.markersEl.classList.toggle('cc-hidden', !showMarkers);
    this.markersEl.classList.toggle('cc-subtle', style === 'markers-only');

    while (this.markersEl.firstChild) {
      this.markersEl.removeChild(this.markersEl.firstChild);
    }

    if (showMarkers) {
      for (const peak of this.peaks) {
        const pct = Math.min(99, Math.max(1, (peak.timestampSec / duration) * 100));
        const marker = document.createElement('button');
        marker.type = 'button';
        marker.className = 'cc-hm-marker';
        marker.style.left = `${pct.toFixed(2)}%`;
        marker.setAttribute('aria-label', `${formatTimestamp(peak.timestampSec)} (${peak.count})`);

        marker.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          if (this.videoEl && Number.isFinite(peak.timestampSec)) {
            this.videoEl.currentTime = Math.max(0, peak.timestampSec - 1);
          }
        });

        this.markersEl.appendChild(marker);
      }
    }
  }

  _renderSvgCurve(buckets, color) {
    const smoothed = buckets.map((b, i) => {
      const prev = buckets[Math.max(0, i - 1)].score;
      const next = buckets[Math.min(BUCKET_COUNT - 1, i + 1)].score;
      return prev * 0.22 + b.score * 0.56 + next * 0.22;
    });
    const maxVal = Math.max(0.001, ...smoothed);

    while (this.svgEl.firstChild) {
      this.svgEl.removeChild(this.svgEl.firstChild);
    }

    const gradId = 'cc-hm-grad';
    const defs = document.createElementNS(SVG_NS, 'defs');
    const grad = document.createElementNS(SVG_NS, 'linearGradient');
    grad.setAttribute('id', gradId);
    grad.setAttribute('x1', '0');
    grad.setAttribute('y1', '0');
    grad.setAttribute('x2', '0');
    grad.setAttribute('y2', '1');

    const stopTop = document.createElementNS(SVG_NS, 'stop');
    stopTop.setAttribute('offset', '0%');
    stopTop.setAttribute('stop-color', color);
    stopTop.setAttribute('stop-opacity', '0.78');

    const stopBot = document.createElementNS(SVG_NS, 'stop');
    stopBot.setAttribute('offset', '100%');
    stopBot.setAttribute('stop-color', color);
    stopBot.setAttribute('stop-opacity', '0.06');

    grad.appendChild(stopTop);
    grad.appendChild(stopBot);
    defs.appendChild(grad);
    this.svgEl.appendChild(defs);

    const points = smoothed.map((val, i) => {
      const x = ((i + 0.5) / BUCKET_COUNT) * 1000;
      const norm = val / maxVal;
      const y = 98 - norm * 88;
      return [x, y];
    });

    const curvePoints = [[0, 100], ...points, [1000, 100]];
    const strokeD = buildSmoothPath(curvePoints);
    const areaD = `${strokeD} L 1000 100 L 0 100 Z`;

    const areaPath = document.createElementNS(SVG_NS, 'path');
    areaPath.setAttribute('d', areaD);
    areaPath.setAttribute('fill', `url(#${gradId})`);

    const linePath = document.createElementNS(SVG_NS, 'path');
    linePath.setAttribute('d', strokeD);
    linePath.setAttribute('fill', 'none');
    linePath.setAttribute('stroke', color);
    linePath.setAttribute('stroke-width', '1.8');
    linePath.setAttribute('vector-effect', 'non-scaling-stroke');

    this.svgEl.appendChild(areaPath);
    this.svgEl.appendChild(linePath);
  }

  // ============================================================================
  // Smart Hover Snap + Anti-Collision Tooltip
  // ============================================================================

  _handleBarPointerMove(ev) {
    if (this.destroyed || !this.settings.enabled || this.settings.heatmapTooltipEnabled === false) {
      return;
    }
    if (!this.isBarHovered) {
      this.isBarHovered = true;
      this._syncUltraCleanState();
    }
    this._lastPointerX = ev.clientX;
    if (this._rafId !== null) return;

    // Defer to requestAnimationFrame so YouTube updates .ytp-tooltip position first.
    this._rafId = requestAnimationFrame(() => {
      this._rafId = null;
      if (this.destroyed || this._lastPointerX === null || !this.isBarHovered) return;
      this._updateTooltipAtClientX(this._lastPointerX);
    });
  }

  /**
   * Binary search over sortedEntries: returns first index with timestampSec >= targetSec.
   */
  _lowerBound(targetSec) {
    let lo = 0;
    let hi = this.sortedEntries.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.sortedEntries[mid].timestampSec < targetSec) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return lo;
  }

  /**
   * Finds comments near `cursorSec` using a friendly duration-proportional snap window:
   * +-0.8% of total duration (clamped between 5s and 45s).
   */
  _findNearbyComments(cursorSec, duration) {
    if (this.sortedEntries.length === 0) return [];
    const windowSec = Math.min(45, Math.max(5, duration * 0.008));
    const minSec = cursorSec - windowSec;
    const maxSec = cursorSec + windowSec;

    const matches = [];
    let idx = this._lowerBound(minSec);
    while (idx < this.sortedEntries.length) {
      const item = this.sortedEntries[idx];
      if (item.timestampSec > maxSec) break;
      matches.push(item);
      idx += 1;
    }

    if (matches.length === 0) return [];

    matches.sort((a, b) => {
      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
      if (a.isCreatorHearted !== b.isCreatorHearted) return a.isCreatorHearted ? -1 : 1;
      if ((b.likes || 0) !== (a.likes || 0)) return (b.likes || 0) - (a.likes || 0);
      return Math.abs(a.timestampSec - cursorSec) - Math.abs(b.timestampSec - cursorSec);
    });

    return matches;
  }

  /**
   * Finds YouTube's currently visible native .ytp-tooltip element (storyboard preview + timestamp).
   * @returns {DOMRect | null}
   */
  _getVisibleNativeTooltipRect() {
    if (!this.playerEl) return null;
    const candidates = this.playerEl.querySelectorAll('.ytp-tooltip');
    for (const el of candidates) {
      const style = window.getComputedStyle(el);
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        Number.parseFloat(style.opacity) <= 0.05
      ) {
        continue;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width > 12 && rect.height > 12) {
        return rect;
      }
    }
    return null;
  }

  _updateTooltipAtClientX(clientX) {
    const duration = this.videoEl?.duration;
    if (!this.containerEl || !this.playerEl || !this.tooltipEl || !Number.isFinite(duration) || duration <= 0) {
      this._hideTooltip();
      return;
    }

    const barEl = this.containerEl.querySelector('.ytp-progress-bar') || this.containerEl;
    const barRect = barEl.getBoundingClientRect();
    if (barRect.width <= 0) {
      this._hideTooltip();
      return;
    }

    const ratio = Math.min(1, Math.max(0, (clientX - barRect.left) / barRect.width));
    const cursorSec = ratio * duration;
    const matches = this._findNearbyComments(cursorSec, duration);

    if (matches.length === 0) {
      this._hideTooltip();
      return;
    }

    this._renderTooltipContent(cursorSec, matches);

    // Position above native .ytp-tooltip if visible, or 16px above progress bar, clamped to player bounds.
    const playerRect = this.playerEl.getBoundingClientRect();
    const nativeRect = this._getVisibleNativeTooltipRect();

    const cardWidth = this.tooltipEl.offsetWidth || 290;
    const cardHeight = this.tooltipEl.offsetHeight || 110;
    const margin = 10;

    const desiredCenterX = nativeRect
      ? nativeRect.left + nativeRect.width / 2 - playerRect.left
      : clientX - playerRect.left;

    const leftPx = Math.max(
      margin,
      Math.min(desiredCenterX - cardWidth / 2, playerRect.width - cardWidth - margin)
    );

    let bottomPx = nativeRect
      ? playerRect.bottom - nativeRect.top + 9
      : playerRect.bottom - barRect.top + 16;

    const maxBottom = Math.max(24, playerRect.height - cardHeight - 8);
    bottomPx = Math.min(maxBottom, Math.max(12, bottomPx));

    this.tooltipEl.style.left = `${leftPx.toFixed(1)}px`;
    this.tooltipEl.style.bottom = `${bottomPx.toFixed(1)}px`;
    this.tooltipEl.classList.add('cc-visible');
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

  _renderTooltipContent(cursorSec, matches) {
    if (!this.tooltipEl) return;
    while (this.tooltipEl.firstChild) {
      this.tooltipEl.removeChild(this.tooltipEl.firstChild);
    }

    const head = document.createElement('div');
    head.className = 'cc-hm-tt-head';

    const timeEl = document.createElement('span');
    timeEl.className = 'cc-hm-tt-time';
    timeEl.textContent = `💬 ${formatTimestamp(cursorSec)}`;

    const countEl = document.createElement('span');
    countEl.className = 'cc-hm-tt-count';
    countEl.textContent = t('heatmapTooltipCount', { count: matches.length }, this.settings.language);

    head.appendChild(timeEl);
    head.appendChild(countEl);
    this.tooltipEl.appendChild(head);

    const list = document.createElement('div');
    list.className = 'cc-hm-tt-list';

    const topItems = matches.slice(0, 3);
    for (const entry of topItems) {
      const item = document.createElement('div');
      item.className = 'cc-hm-tt-item';
      if (this._shouldBlur(entry)) {
        item.classList.add('cc-blur');
      }

      const tsSpan = document.createElement('span');
      tsSpan.className = 'cc-hm-tt-ts';
      tsSpan.textContent = entry.timestampFormatted || formatTimestamp(entry.timestampSec);

      const authorSpan = document.createElement('span');
      authorSpan.className = 'cc-hm-tt-author';
      authorSpan.textContent = `${entry.author}:`;

      item.appendChild(tsSpan);
      item.appendChild(authorSpan);
      item.appendChild(document.createTextNode(entry.text || ''));
      list.appendChild(item);
    }

    this.tooltipEl.appendChild(list);

    const remaining = matches.length - topItems.length;
    if (remaining > 0) {
      const moreEl = document.createElement('div');
      moreEl.className = 'cc-hm-tt-more';
      moreEl.textContent = t('heatmapTooltipMore', { more: remaining }, this.settings.language);
      this.tooltipEl.appendChild(moreEl);
    }
  }

  _hideTooltip() {
    this.tooltipEl?.classList.remove('cc-visible');
  }

  /**
   * Cleans up observers, listeners, RAF, player class, and Shadow DOM hosts.
   */
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;

    if (this._rafId !== null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }

    this._unbindBarListeners();
    this._mountObserver?.disconnect();
    this._resizeObserver?.disconnect();
    this.videoEl?.removeEventListener('durationchange', this._onDurationChange);
    this.playerEl?.classList.remove(HIDE_YT_HEATMAP_CLASS);

    this.hostEl?.remove();
    this.tooltipHostEl?.remove();

    this.entries = [];
    this.sortedEntries = [];
    this.peaks = [];
  }
}
