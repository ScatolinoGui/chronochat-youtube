/**
 * ChronoChat Sync Engine (Stage 2).
 *
 * - Binary search O(log n) lookup over sorted timestamped comments.
 * - Fine-grained playback tracking (timeupdate + 150ms ticker + seeked + ratechange).
 * - Priority queue with flood control (maxSimultaneous, top-likes / chronological / random).
 * - Dynamic reading duration, ad detection (.ad-showing), and live demo trigger.
 */

import { logger } from '../shared/defaults.js';
import { curateEntries, formatTimestamp } from '../shared/timestamp-parser.js';

const TICK_INTERVAL_MS = 150;
const SEEK_WINDOW_BACK_SEC = 1.5;
const SEEK_WINDOW_AHEAD_SEC = 0.5;
const MAX_FORWARD_STEP_SEC = 2.5;
const MAX_PENDING_QUEUE = 20;
const MAX_DYNAMIC_DURATION_SEC = 22;

export class SyncEngine {
  /**
   * @param {object} options
   * @param {HTMLVideoElement} options.videoEl
   * @param {HTMLElement | null} options.playerEl
   * @param {import('./overlay-ui.js').OverlayUI} options.overlayUI
   * @param {object} options.settings
   */
  constructor({ videoEl, playerEl, overlayUI, settings, channel = 'primary', active = true }) {
    this.videoEl = videoEl;
    this.playerEl = playerEl;
    this.overlayUI = overlayUI;
    this.settings = settings;
    this.channel = channel === 'live-chat' ? 'live-chat' : 'primary';
    this.active = active !== false;

    /** @type {Array<object>} */
    this.rawEntries = [];
    /** @type {Array<object>} */
    this.filteredEntries = [];
    /** @type {Set<string>} */
    this.dispatchedIds = new Set();
    /** @type {Array<object>} */
    this.pendingQueue = [];

    this.lastEffectiveTime = this.getEffectiveTime();
    this.lastShownVideoSec = null;
    this.lastChatDispatchedWallMs = 0;
    this.tickTimerId = null;
    this.destroyed = false;
    this.isAdShowing = false;

    this._onTimeUpdate = this._handleTimeUpdate.bind(this);
    this._onSeeked = this._handleSeeked.bind(this);
    this._onPlay = this._handlePlayStateChange.bind(this);
    this._onPause = this._handlePlayStateChange.bind(this);
    this._onRateChange = this._handleTimeUpdate.bind(this);

    this._bindVideoListeners();
    this._startTicker();
    this._handlePlayStateChange();
  }

  /**
   * Binds playback listeners to the HTML5 video element.
   */
  _bindVideoListeners() {
    if (!this.videoEl) return;
    this.videoEl.addEventListener('timeupdate', this._onTimeUpdate);
    this.videoEl.addEventListener('seeked', this._onSeeked);
    this.videoEl.addEventListener('play', this._onPlay);
    this.videoEl.addEventListener('pause', this._onPause);
    this.videoEl.addEventListener('ratechange', this._onRateChange);
  }

  /**
   * Starts a 150ms interval ticker so 2x playback never misses a 1-second timestamp window.
   */
  _startTicker() {
    if (this.tickTimerId !== null) return;
    this.tickTimerId = setInterval(() => {
      if (this.destroyed) return;
      this._syncAdState();
      if (this.videoEl && !this.videoEl.paused && !this.videoEl.ended) {
        this._processPlaybackTick();
      }
      this._drainPendingQueue();
    }, TICK_INTERVAL_MS);
  }

  /**
   * Returns current playback time shifted by user timeOffsetSec.
   * @returns {number}
   */
  getEffectiveTime() {
    const raw = this.videoEl && Number.isFinite(this.videoEl.currentTime) ? this.videoEl.currentTime : 0;
    const offset = Number(this.settings?.timeOffsetSec) || 0;
    return Math.max(0, raw + offset);
  }

  /**
   * Checks whether YouTube player is currently showing an ad.
   */
  _syncAdState() {
    const adActive = Boolean(
      this.playerEl &&
        (this.playerEl.classList.contains('ad-showing') ||
          this.playerEl.classList.contains('ad-interrupting'))
    );
    if (adActive !== this.isAdShowing) {
      this.isAdShowing = adActive;
      this.overlayUI?.setAdActive(adActive);
    }
  }

  /**
   * Updates settings at runtime without reloading comments.
   * @param {object} nextSettings
   */
  updateSettings(nextSettings) {
    if (this.destroyed) return;
    const prev = this.settings;
    this.settings = nextSettings;

    const filterChanged =
      prev.minLikes !== nextSettings.minLikes ||
      prev.minTextLength !== nextSettings.minTextLength ||
      prev.maxTextLength !== nextSettings.maxTextLength ||
      prev.filterEmptyTimestamps !== nextSettings.filterEmptyTimestamps ||
      prev.minCommentChars !== nextSettings.minCommentChars ||
      prev.filterBookmarkComments !== nextSettings.filterBookmarkComments ||
      prev.topCommentsLimit !== nextSettings.topCommentsLimit ||
      prev.alwaysIncludeCreatorAndPinned !== nextSettings.alwaysIncludeCreatorAndPinned ||
      JSON.stringify(prev.blockedChannels) !== JSON.stringify(nextSettings.blockedChannels);

    if (filterChanged) {
      this._rebuildFilteredEntries();
      if (prev.topCommentsLimit !== nextSettings.topCommentsLimit) {
        this.pendingQueue = [];
      }
    }

    if (prev.sourceMode !== nextSettings.sourceMode && this.channel === 'live-chat') {
      this.pendingQueue = [];
    }

    this._handlePlayStateChange();
    this._syncAdState();
  }

  setActive(nextActive) {
    const flag = Boolean(nextActive);
    if (this.active === flag) return;
    this.active = flag;
    if (!flag) {
      this.pendingQueue = [];
      this.lastChatDispatchedWallMs = 0;
      if (this.channel === 'live-chat') {
        this.overlayUI?.clearLiveChatActive?.();
        this.overlayUI?.clearLiveChatFromPrimary?.();
      } else {
        this.overlayUI?.clearActive?.();
      }
      return;
    }
    const now = this.getEffectiveTime();
    this.lastEffectiveTime = now;
    this.dispatchedIds.clear();
    this._dispatchWindow(
      Math.max(0, now - SEEK_WINDOW_BACK_SEC),
      now + SEEK_WINDOW_AHEAD_SEC
    );
    this._drainPendingQueue();
  }

  /**
   * Updates sliding-window live chat messages incrementally without dropping already-dispatched IDs.
   */
  setLiveChatWindow(entries, { isSeek = false } = {}) {
    if (this.destroyed) return;
    this.rawEntries = Array.isArray(entries) ? entries : [];
    this._rebuildFilteredEntries();

    const activeIds = new Set(this.filteredEntries.map((e) => e.id));
    for (const id of this.dispatchedIds) {
      if (!activeIds.has(id)) {
        this.dispatchedIds.delete(id);
      }
    }

    const now = this.getEffectiveTime();
    if (isSeek) {
      this.pendingQueue = [];
      this.dispatchedIds.clear();
      this.lastEffectiveTime = now;
      this.lastShownVideoSec = null;
      this.lastChatDispatchedWallMs = 0;
      if ((this.settings.liveChatOverlayMode || 'unified') === 'unified' || this.settings.sourceMode === 'live-chat') {
        this.overlayUI?.clearLiveChatFromPrimary?.();
      }
      this.overlayUI?.clearLiveChatActive?.();
    }

    if (this.active) {
      this._dispatchWindow(
        Math.max(0, now - SEEK_WINDOW_BACK_SEC),
        now + SEEK_WINDOW_AHEAD_SEC
      );
      this._drainPendingQueue();
    }
  }

  /**
   * Sets the full list of timestamped comment entries for the current video.
   * @param {Array<object>} entries
   */
  setEntries(entries) {
    if (this.destroyed) return;
    this.rawEntries = Array.isArray(entries) ? entries : [];
    this._rebuildFilteredEntries();
    this.dispatchedIds.clear();
    this.pendingQueue = [];
    this.lastShownVideoSec = null;
    this.lastEffectiveTime = this.getEffectiveTime();

    // Immediately show any matching comments near the current playhead on initial load.
    this._dispatchWindow(
      Math.max(0, this.lastEffectiveTime - SEEK_WINDOW_BACK_SEC),
      this.lastEffectiveTime + SEEK_WINDOW_AHEAD_SEC
    );
  }

  /**
   * Incrementally appends newly fetched entries during pagination without resetting
   * already-dispatched IDs, and shows any that match the current playhead window.
   * @param {Array<object>} newEntries
   */
  addEntries(newEntries) {
    if (this.destroyed || !Array.isArray(newEntries) || newEntries.length === 0) return;

    const existingIds = new Set(this.rawEntries.map((e) => e.id));
    let added = false;
    for (const entry of newEntries) {
      if (entry && !existingIds.has(entry.id)) {
        this.rawEntries.push(entry);
        existingIds.add(entry.id);
        added = true;
      }
    }
    if (!added) return;

    this._rebuildFilteredEntries();
    const now = this.getEffectiveTime();
    this._dispatchWindow(
      Math.max(0, now - SEEK_WINDOW_BACK_SEC),
      now + SEEK_WINDOW_AHEAD_SEC
    );
  }

  /**
   * Filters and sorts entries according to user preferences.
   */
  _rebuildFilteredEntries() {
    if (this.channel === 'live-chat') {
      const blockedSet = new Set(
        (this.settings.blockedChannels || []).map((b) => String(b).toLowerCase())
      );
      const valid = this.rawEntries
        .filter((entry) => {
          if (!entry) return false;
          if (blockedSet.size > 0 && blockedSet.has(String(entry.author || '').toLowerCase())) {
            return false;
          }
          return true;
        })
        .sort((a, b) => a.timestampSec - b.timestampSec);
      this.validEntries = valid;
      this.filteredEntries = valid;
      this.filteredNoiseCount = 0;
      return;
    }

    const { validEntries, overlayEntries, filteredNoiseCount } = curateEntries(
      this.rawEntries,
      this.settings
    );
    this.validEntries = validEntries;
    this.filteredEntries = overlayEntries;
    this.filteredNoiseCount = filteredNoiseCount;
  }

  /**
   * Binary search: returns first index in filteredEntries with timestampSec >= targetSec.
   * @param {number} targetSec
   * @returns {number}
   */
  _lowerBound(targetSec) {
    let lo = 0;
    let hi = this.filteredEntries.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.filteredEntries[mid].timestampSec < targetSec) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return lo;
  }

  /**
   * Collects entries whose timestampSec is within [startSec, endSec].
   * @param {number} startSec
   * @param {number} endSec
   * @returns {Array<object>}
   */
  _queryRange(startSec, endSec) {
    if (this.filteredEntries.length === 0 || endSec < startSec) return [];
    const results = [];
    let idx = this._lowerBound(startSec);
    while (idx < this.filteredEntries.length) {
      const item = this.filteredEntries[idx];
      if (item.timestampSec > endSec) break;
      results.push(item);
      idx += 1;
    }
    return results;
  }

  /**
   * Orders candidate entries according to settings.priorityMode.
   * @param {Array<object>} candidates
   * @returns {Array<object>}
   */
  _prioritize(candidates) {
    if (candidates.length <= 1) return candidates;
    if (this.channel === 'live-chat') {
      return [...candidates].sort(
        (a, b) =>
          a.timestampSec - b.timestampSec ||
          (b.priorityScore || 0) - (a.priorityScore || 0)
      );
    }

    const mode = this.settings.priorityMode || 'top-likes';

    if (mode === 'chronological') {
      return [...candidates].sort((a, b) => a.timestampSec - b.timestampSec || b.likes - a.likes);
    }

    if (mode === 'random') {
      const copy = [...candidates];
      for (let i = copy.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
      }
      return copy;
    }

    // Default: 'top-likes' (pinned -> creator hearted -> likes -> timestamp)
    return [...candidates].sort((a, b) => {
      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
      if (a.isCreatorHearted !== b.isCreatorHearted) return a.isCreatorHearted ? -1 : 1;
      if (b.likes !== a.likes) return b.likes - a.likes;
      return a.timestampSec - b.timestampSec;
    });
  }

  /**
   * Computes display duration in ms based on baseDurationSec and dynamic word reading time.
   * @param {object} entry
   * @returns {number}
   */
  computeDurationMs(entry) {
    const baseSec = Math.max(1.5, Number(this.settings.baseDurationSec) || 5.5);
    let totalSec = baseSec;

    if (this.settings.dynamicReadingTime) {
      const words = String(entry.text || '')
        .trim()
        .split(/\s+/)
        .filter(Boolean).length;
      const wps = Math.max(1, Number(this.settings.wordsPerSecond) || 3.2);
      const readingExtra = words / wps;
      totalSec = Math.min(MAX_DYNAMIC_DURATION_SEC, baseSec + readingExtra);
    }

    return Math.round(totalSec * 1000);
  }

  /**
   * Handles native play/pause events on the video element.
   */
  _handlePlayStateChange() {
    const paused = Boolean(this.videoEl?.paused);
    this.overlayUI?.setVideoPaused(paused);
  }

  /**
   * Handles native timeupdate / ratechange events.
   */
  _handleTimeUpdate() {
    if (this.destroyed) return;
    this._syncAdState();
    this._processPlaybackTick();
    this._drainPendingQueue();
  }

  /**
   * Handles seeked event: clears active cards and immediately shows comments around the new timestamp.
   */
  _handleSeeked() {
    if (this.destroyed) return;
    this._syncAdState();
    const now = this.getEffectiveTime();
    this.lastEffectiveTime = now;
    this.lastShownVideoSec = null;
    this.lastChatDispatchedWallMs = 0;
    this.dispatchedIds.clear();
    this.pendingQueue = [];
    if (this.channel === 'live-chat') {
      if ((this.settings.liveChatOverlayMode || 'unified') === 'unified' || this.settings.sourceMode === 'live-chat') {
        this.overlayUI?.clearLiveChatFromPrimary?.();
      }
      this.overlayUI?.clearLiveChatActive?.();
    } else {
      this.overlayUI?.clearActive();
    }

    logger.debug('sync', `Seeked to ${formatTimestamp(now)} (${now.toFixed(1)}s)`);
    this._dispatchWindow(
      Math.max(0, now - SEEK_WINDOW_BACK_SEC),
      now + SEEK_WINDOW_AHEAD_SEC
    );
  }

  /**
   * Scans the newly crossed playback interval since last tick.
   */
  _processPlaybackTick() {
    if (!this.settings.enabled) return;
    if (this.isAdShowing && this.settings.hideDuringAds) return;

    const now = this.getEffectiveTime();
    const delta = now - this.lastEffectiveTime;

    // Ignore tiny backward jitter or paused state.
    if (delta <= 0) {
      if (delta < -1.0) {
        this.lastEffectiveTime = now;
      }
      return;
    }

    // Large forward jump without a seeked event (e.g. chapter skip or buffering jump).
    if (delta > MAX_FORWARD_STEP_SEC) {
      this.lastEffectiveTime = now;
      this.pendingQueue = [];
      this._dispatchWindow(
        Math.max(0, now - SEEK_WINDOW_BACK_SEC),
        now + SEEK_WINDOW_AHEAD_SEC
      );
      return;
    }

    const from = this.lastEffectiveTime;
    this.lastEffectiveTime = now;
    this._dispatchWindow(from, now);
  }

  /**
   * Queries entries in [startSec, endSec], prioritizes them, and queues/displays them.
   * @param {number} startSec
   * @param {number} endSec
   */
  _dispatchWindow(startSec, endSec) {
    if (!this.active || !this.settings.enabled || !this.overlayUI) return;
    if (this.isAdShowing && this.settings.hideDuringAds) return;

    const rawMatches = this._queryRange(startSec, endSec).filter(
      (entry) => !this.dispatchedIds.has(entry.id)
    );

    if (rawMatches.length === 0) return;

    const ordered = this._prioritize(rawMatches);
    for (const entry of ordered) {
      this.dispatchedIds.add(entry.id);
      if (this.pendingQueue.length < MAX_PENDING_QUEUE) {
        this.pendingQueue.push(entry);
      }
    }

    this._drainPendingQueue();
  }

  /**
   * Sends queued entries to overlayUI while respecting maxSimultaneous.
   */
  _drainPendingQueue() {
    if (!this.active || !this.settings.enabled || !this.overlayUI || this.pendingQueue.length === 0) return;
    if (this.isAdShowing && this.settings.hideDuringAds) return;
    if (this.settings.hideOnPause && this.videoEl?.paused) return;

    const now = this.getEffectiveTime();
    // Prune stale queued entries if playback moved far ahead.
    this.pendingQueue = this.pendingQueue.filter(
      (entry) => now - entry.timestampSec <= 10
    );

    const isHybrid = this.settings.sourceMode === 'hybrid';
    const liveMode = this.settings.liveChatOverlayMode || 'unified';
    const isSecondaryLiveChat =
      this.channel === 'live-chat' && isHybrid && liveMode !== 'unified';
    const isUnifiedLiveChat =
      this.channel === 'live-chat' && isHybrid && liveMode === 'unified';

    const cooldownSec = isSecondaryLiveChat || isUnifiedLiveChat
      ? 0
      : Math.max(0, Number(this.settings.minOverlayCooldownSec) || 0);

    const maxSlots = isSecondaryLiveChat
      ? liveMode === 'danmaku'
        ? 12
        : Math.max(2, Number(this.settings.maxSimultaneous) || 3)
      : this.settings.displayMode === 'pill' || this.settings.displayMode === 'spotlight'
        ? 1
        : Math.max(1, Number(this.settings.maxSimultaneous) || 3);

    const minChatGapMs = this.channel === 'live-chat' && !isSecondaryLiveChat
      ? Math.max(200, Math.round(1000 / Math.max(1, Number(this.settings.liveChatMaxPerSec) || 3)))
      : 0;

    while (this.pendingQueue.length > 0) {
      if (cooldownSec > 0 && this.lastShownVideoSec !== null && (now - this.lastShownVideoSec) < cooldownSec) {
        break;
      }

      const candidate = this.pendingQueue[0];
      const isRegularChat = this.channel === 'live-chat' && !candidate.superChatAmount;
      const nowWall = Date.now();

      if (
        isRegularChat &&
        minChatGapMs > 0 &&
        this.lastChatDispatchedWallMs > 0 &&
        nowWall - this.lastChatDispatchedWallMs < minChatGapMs
      ) {
        break;
      }

      if (isSecondaryLiveChat) {
        if ((this.overlayUI.getLiveChatActiveCount?.() || 0) >= maxSlots) {
          break;
        }
      } else if (this.overlayUI.getActiveCount() >= maxSlots) {
        const canAccept = this.overlayUI.canAcceptUnifiedEntry
          ? this.overlayUI.canAcceptUnifiedEntry(candidate, maxSlots)
          : false;
        if (!canAccept) {
          // Drop stale or excess regular chat so protected comments are never stomped.
          if (isRegularChat && (this.pendingQueue.length > 4 || now - candidate.timestampSec > 2.5)) {
            this.pendingQueue.shift();
            continue;
          }
          break;
        }
      }

      const next = this.pendingQueue.shift();
      const durationMs = this.computeDurationMs(next);
      const isHype =
        Boolean(next.superChatAmount) ||
        next.likes >= (Number(this.settings.hypeLikeThreshold) || 50);

      logger.debug('sync', `Show [${next.timestampFormatted}] ${next.author}: ${next.text}`);
      const shown = this.overlayUI.showEntry(next, durationMs, {
        isHype,
        isDemo: false,
        isSecondaryLiveChat
      });
      if (shown !== false) {
        this.lastShownVideoSec = now;
        if (isRegularChat) {
          this.lastChatDispatchedWallMs = nowWall;
        }
      }

      if (cooldownSec > 0) {
        this.pendingQueue = this.pendingQueue.filter((e) => e.timestampSec >= now + cooldownSec);
        break;
      }

      // Pace unified live chat at most 1 regular message per tick to avoid bursts flashing together.
      if (isUnifiedLiveChat && isRegularChat && minChatGapMs > 0) {
        break;
      }
    }
  }

  /**
   * Triggers a realistic demonstration comment immediately so the user can preview
   * themes, modes, animations, drag & drop, and hype sound at any time.
   */
  triggerDemoComment() {
    if (this.destroyed || !this.overlayUI) return;
    const nowSec = Math.floor(this.getEffectiveTime());
    const isPt = (this.settings.language || 'pt-BR').startsWith('pt');
    const hypeMin = Number(this.settings.hypeLikeThreshold) || 50;

    const demoEntry = {
      id: `demo_${Date.now()}`,
      commentId: `demo_${Date.now()}`,
      isDemo: true,
      author: 'ChronoChat Demo',
      authorChannelId: null,
      avatarUrl: null,
      text: isPt
        ? 'Esse momento é épico! Arraste para posicionar ou passe o mouse para congelar.'
        : 'What an epic moment! Drag to reposition or hover to freeze.',
      fullText: isPt
        ? 'Esse momento é épico! Arraste para posicionar ou passe o mouse para congelar.'
        : 'What an epic moment! Drag to reposition or hover to freeze.',
      timestampSec: nowSec,
      timestampFormatted: formatTimestamp(nowSec),
      likes: Math.max(142, hypeMin + 25),
      likesFormatted: String(Math.max(142, hypeMin + 25)),
      isPinned: false,
      isCreatorHearted: true,
      replyCount: 4
    };

    const durationMs = this.computeDurationMs(demoEntry);
    logger.info('demo', `Triggering demo comment at ${demoEntry.timestampFormatted}`);
    this.overlayUI.showEntry(demoEntry, durationMs, { isHype: true, isDemo: true });
  }

  /**
   * Releases all timers, video listeners, and internal queues.
   */
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;

    if (this.tickTimerId !== null) {
      clearInterval(this.tickTimerId);
      this.tickTimerId = null;
    }

    if (this.videoEl) {
      this.videoEl.removeEventListener('timeupdate', this._onTimeUpdate);
      this.videoEl.removeEventListener('seeked', this._onSeeked);
      this.videoEl.removeEventListener('play', this._onPlay);
      this.videoEl.removeEventListener('pause', this._onPause);
      this.videoEl.removeEventListener('ratechange', this._onRateChange);
    }

    this.rawEntries = [];
    this.filteredEntries = [];
    this.dispatchedIds.clear();
    this.pendingQueue = [];
  }
}
