/**
 * ChronoChat for YouTube — Main SPA Orchestrator (Stage 4: Resumable & Unlimited Loading).
 * Connects comment-fetcher (IndexedDB + 429 backoff + resume) -> sync-engine -> overlay-ui + heatmap + radar.
 */
(async () => {
  if (window.__CHRONOCHAT_MAIN_LOADED__) {
    return;
  }
  window.__CHRONOCHAT_MAIN_LOADED__ = true;

  const [
    defaultsMod,
    storageMod,
    i18nMod,
    parserMod,
    fetcherMod,
    syncMod,
    overlayMod,
    heatmapMod,
    radarMod
  ] = await Promise.all([
    import(chrome.runtime.getURL('src/shared/defaults.js')),
    import(chrome.runtime.getURL('src/shared/storage.js')),
    import(chrome.runtime.getURL('src/shared/i18n.js')),
    import(chrome.runtime.getURL('src/shared/timestamp-parser.js')),
    import(chrome.runtime.getURL('src/content/comment-fetcher.js')),
    import(chrome.runtime.getURL('src/content/sync-engine.js')),
    import(chrome.runtime.getURL('src/content/overlay-ui.js')),
    import(chrome.runtime.getURL('src/content/timeline-heatmap.js')),
    import(chrome.runtime.getURL('src/content/radar-drawer.js'))
  ]);

  const { logger } = defaultsMod;
  const { getSettings, saveSettings, onSettingsChanged } = storageMod;
  const { t } = i18nMod;
  const { curateEntries, filterEntriesByDuration, formatTimestamp } = parserMod;
  const {
    fetchTimestampedComments,
    resumeTimestampedComments,
    getCachedSessionStatus,
    clearCommentCache
  } = fetcherMod;
  const { SyncEngine } = syncMod;
  const { OverlayUI } = overlayMod;
  const { TimelineHeatmap } = heatmapMod;
  const { RadarDrawer } = radarMod;

  let settings = await getSettings();
  logger.setDebugMode(settings.debugMode);

  /** @type {AbortController | null} */
  let sessionController = null;
  /** @type {AbortController | null} */
  let fetchController = null;
  let stoppedByUser = false;

  /** @type {SyncEngine | null} */
  let syncEngine = null;
  /** @type {OverlayUI | null} */
  let overlayUI = null;
  /** @type {TimelineHeatmap | null} */
  let timelineHeatmap = null;
  /** @type {RadarDrawer | null} */
  let radarDrawer = null;
  /** @type {HTMLVideoElement | null} */
  let activeVideoEl = null;
  let activeVideoId = null;

  const sessionState = {
    hasVideo: false,
    videoId: null,
    phase: 'idle', // 'idle' | 'init' | 'loading' | 'retrying' | 'stopped' | 'ready' | 'disabled' | 'fallback' | 'error'
    isFetching: false,
    hasMore: false,
    fetchedComments: 0,
    timestampEntriesCount: 0,
    validTimestampsCount: 0,
    displayedTimestampsCount: 0,
    filteredNoiseCount: 0,
    maxComments: settings.maxCommentsToFetch,
    youtubeTotalCount: null,
    youtubeTotalText: null,
    waitSec: null,
    commentsDisabled: false,
    usedFallback: false,
    fromCache: false,
    reason: null,
    entries: []
  };

  function getCurrentWatchVideoId() {
    try {
      const url = new URL(window.location.href);
      if (url.pathname === '/watch') {
        return url.searchParams.get('v') || null;
      }
      return null;
    } catch {
      return null;
    }
  }

  function getCurrentChannelName(expectedVideoId = activeVideoId) {
    const flexy = document.querySelector('ytd-watch-flexy');
    const flexyVideoId = flexy?.getAttribute('video-id');
    // Avoid reading stale owner DOM from the previous video during SPA transitions.
    if (expectedVideoId && flexyVideoId && flexyVideoId !== expectedVideoId) {
      return null;
    }
    const el = document.querySelector(
      'ytd-watch-metadata ytd-channel-name #text a, #owner #channel-name a, #upload-info #channel-name a'
    );
    const name = el?.textContent?.trim();
    return name || null;
  }

  function isChannelMuted(channelName, cfg = settings) {
    if (!channelName) return false;
    const list = Array.isArray(cfg?.blockedChannels) ? cfg.blockedChannels : [];
    const target = channelName.trim().toLowerCase();
    return list.some((c) => String(c).trim().toLowerCase() === target);
  }

  function queryPlayerElements() {
    const playerEl =
      document.querySelector('#movie_player') ||
      document.querySelector('.html5-video-player');
    const videoEl =
      playerEl?.querySelector('video.html5-main-video') ||
      document.querySelector('video.html5-main-video') ||
      playerEl?.querySelector('video') ||
      document.querySelector('video');
    return { playerEl, videoEl };
  }

  function waitForPlayerElements(signal) {
    const immediate = queryPlayerElements();
    if (immediate.playerEl && immediate.videoEl) {
      return Promise.resolve(immediate);
    }

    return new Promise((resolve) => {
      if (signal.aborted) {
        resolve(null);
        return;
      }

      let settled = false;
      const done = (result) => {
        if (settled) return;
        settled = true;
        observer.disconnect();
        clearTimeout(timeoutId);
        signal.removeEventListener('abort', onAbort);
        resolve(result);
      };

      const onAbort = () => done(null);
      signal.addEventListener('abort', onAbort, { once: true });

      const observer = new MutationObserver(() => {
        const found = queryPlayerElements();
        if (found.playerEl && found.videoEl) {
          done(found);
        }
      });
      observer.observe(document.documentElement, { childList: true, subtree: true });

      const timeoutId = setTimeout(() => {
        const found = queryPlayerElements();
        done(found.playerEl && found.videoEl ? found : null);
      }, 10000);
    });
  }

  function readFiniteDuration(videoEl) {
    if (!videoEl) return null;
    return Number.isFinite(videoEl.duration) && videoEl.duration > 0 ? videoEl.duration : null;
  }

  function getSortedHypeTimestamps() {
    const heatmapPeaks = timelineHeatmap?.getHypePeaks() || [];
    if (heatmapPeaks.length > 0) {
      return heatmapPeaks.map((p) => p.timestampSec).sort((a, b) => a - b);
    }

    const sortedByLikes = [...sessionState.entries].sort((a, b) => (b.likes || 0) - (a.likes || 0));
    const chosen = [];
    for (const entry of sortedByLikes) {
      if (chosen.length >= 16) break;
      if (chosen.some((sec) => Math.abs(sec - entry.timestampSec) < 20)) continue;
      chosen.push(entry.timestampSec);
    }
    return chosen.sort((a, b) => a - b);
  }

  let toastHostEl = null;
  let toastPillEl = null;
  let toastHideTimer = null;

  /**
   * Displays a brief, isolated Shadow DOM toast inside #movie_player on shortcut actions.
   * Lives outside OverlayUI so "ChronoChat: Disabled" still appears when tearing down.
   * @param {string} message
   */
  function showPlayerToast(message) {
    if (!message) return;
    const { playerEl } = queryPlayerElements();
    if (!playerEl) return;

    if (!toastHostEl || toastHostEl.parentElement !== playerEl) {
      const existing = playerEl.querySelector('#chronochat-toast-root');
      if (existing) existing.remove();

      toastHostEl = document.createElement('div');
      toastHostEl.id = 'chronochat-toast-root';
      const shadow = toastHostEl.attachShadow({ mode: 'open' });

      const style = document.createElement('style');
      style.textContent = `
        :host {
          all: initial;
          position: absolute;
          top: 20px;
          left: 50%;
          transform: translateX(-50%);
          z-index: 210;
          pointer-events: none;
          font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        }
        .cc-toast {
          background: rgba(12, 15, 24, 0.9);
          color: #f8fafc;
          border: 1px solid rgba(255, 255, 255, 0.18);
          border-radius: 999px;
          padding: 7px 14px;
          font-size: 12.5px;
          font-weight: 700;
          letter-spacing: 0.01em;
          white-space: nowrap;
          box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55);
          backdrop-filter: blur(10px);
          -webkit-backdrop-filter: blur(10px);
          opacity: 0;
          transform: translateY(-6px);
          transition: opacity 160ms ease, transform 160ms ease;
        }
        .cc-toast.cc-visible {
          opacity: 1;
          transform: translateY(0);
        }
      `;

      toastPillEl = document.createElement('div');
      toastPillEl.className = 'cc-toast';
      shadow.appendChild(style);
      shadow.appendChild(toastPillEl);
      playerEl.appendChild(toastHostEl);
    }

    toastHostEl.style.setProperty('--cc-accent', settings.accentColor || '#ff3b5c');
    toastPillEl.textContent = message;
    toastPillEl.classList.add('cc-visible');

    clearTimeout(toastHideTimer);
    toastHideTimer = setTimeout(() => {
      toastPillEl?.classList.remove('cc-visible');
    }, 2200);
  }

  function jumpToHypePeak(direction, notify = false) {
    if (!activeVideoEl) return;
    const peaks = getSortedHypeTimestamps();
    if (peaks.length === 0) {
      if (notify) showPlayerToast(t('toastNoHypePeaks', {}, settings.language));
      return;
    }

    const now = activeVideoEl.currentTime || 0;
    let targetSec = null;

    if (direction === 'next') {
      targetSec = peaks.find((sec) => sec > now + 1.5) ?? peaks[0];
    } else {
      for (let i = peaks.length - 1; i >= 0; i -= 1) {
        if (peaks[i] < now - 3) {
          targetSec = peaks[i];
          break;
        }
      }
      if (targetSec === null) {
        targetSec = peaks[peaks.length - 1];
      }
    }

    if (targetSec !== null && Number.isFinite(targetSec)) {
      const seekSec = Math.max(0, targetSec - 1);
      activeVideoEl.currentTime = seekSec;
      logger.debug('shortcut', `Jumped ${direction} hype peak -> ${targetSec}s`);
      if (notify) {
        showPlayerToast(t('toastJumpedHype', { time: formatTimestamp(targetSec) }, settings.language));
      }
    }
  }

  function abortActiveFetch() {
    if (fetchController) {
      fetchController.abort();
      fetchController = null;
    }
    sessionState.isFetching = false;
  }

  function teardownSession() {
    abortActiveFetch();
    stoppedByUser = false;

    if (sessionController) {
      sessionController.abort();
      sessionController = null;
    }

    if (syncEngine) {
      syncEngine.destroy();
      syncEngine = null;
    }

    if (overlayUI) {
      overlayUI.destroy();
      overlayUI = null;
    }

    if (timelineHeatmap) {
      timelineHeatmap.destroy();
      timelineHeatmap = null;
    }

    if (radarDrawer) {
      radarDrawer.destroy();
      radarDrawer = null;
    }

    activeVideoEl = null;
    sessionState.hasVideo = false;
    sessionState.videoId = null;
    sessionState.phase = 'idle';
    sessionState.isFetching = false;
    sessionState.hasMore = false;
    sessionState.fetchedComments = 0;
    sessionState.timestampEntriesCount = 0;
    sessionState.validTimestampsCount = 0;
    sessionState.displayedTimestampsCount = 0;
    sessionState.filteredNoiseCount = 0;
    sessionState.youtubeTotalCount = null;
    sessionState.youtubeTotalText = null;
    sessionState.waitSec = null;
    sessionState.commentsDisabled = false;
    sessionState.usedFallback = false;
    sessionState.fromCache = false;
    sessionState.reason = null;
    sessionState.entries = [];
  }

  /**
   * Re-applies anti-noise filters and Top X curation to Heatmap, Radar, and session counters.
   */
  function syncCuratedVisuals() {
    const { validEntries, overlayEntries, filteredNoiseCount } = curateEntries(
      sessionState.entries,
      settings
    );
    sessionState.validTimestampsCount = validEntries.length;
    sessionState.displayedTimestampsCount = overlayEntries.length;
    sessionState.filteredNoiseCount = filteredNoiseCount;
    sessionState.timestampEntriesCount = validEntries.length;

    const targetEntries = settings.applyTopLimitToHeatmapAndRadar ? overlayEntries : validEntries;
    timelineHeatmap?.setEntries(targetEntries);
    radarDrawer?.setEntries(targetEntries);
  }

  /**
   * Appends unique timestamp entries into sessionState and updates all UI consumers in real time.
   */
  function appendNewEntries(newEntries, knownDuration) {
    if (!Array.isArray(newEntries) || newEntries.length === 0) return;
    const validNew = filterEntriesByDuration(newEntries, knownDuration);
    if (validNew.length === 0) return;

    const existingIds = new Set(sessionState.entries.map((e) => e.id));
    const uniqueToAdd = validNew.filter((e) => !existingIds.has(e.id));
    if (uniqueToAdd.length === 0) return;

    sessionState.entries.push(...uniqueToAdd);
    sessionState.entries.sort((a, b) => a.timestampSec - b.timestampSec || b.likes - a.likes);

    syncEngine?.addEntries(uniqueToAdd);
    syncCuratedVisuals();
  }

  /**
   * Executes either initial fetch or resume fetch under its own fetchController.
   */
  async function runCommentTask(taskFn, videoId, videoEl) {
    abortActiveFetch();
    stoppedByUser = false;

    const localController = new AbortController();
    fetchController = localController;
    const signal = localController.signal;

    sessionState.isFetching = true;
    sessionState.waitSec = null;

    let knownDuration = readFiniteDuration(videoEl);

    const onProgress = (progress) => {
      if (signal.aborted) return;
      knownDuration = readFiniteDuration(videoEl) ?? knownDuration;

      sessionState.phase = progress.phase;
      sessionState.fetchedComments = progress.fetchedComments;
      sessionState.maxComments = progress.maxComments;
      sessionState.hasMore = Boolean(progress.hasMore);
      sessionState.fromCache = Boolean(progress.fromCache);
      sessionState.waitSec = progress.waitSec ?? null;
      sessionState.reason = progress.reason || null;

      if (progress.youtubeTotalText) {
        sessionState.youtubeTotalText = progress.youtubeTotalText;
      }
      if (progress.youtubeTotalCount != null) {
        sessionState.youtubeTotalCount = progress.youtubeTotalCount;
      }

      if (Array.isArray(progress.newEntries) && progress.newEntries.length > 0) {
        appendNewEntries(progress.newEntries, knownDuration);
        if (settings.debugMode) {
          logger.info(
            'progress',
            t('statusLoading', {
              fetched: sessionState.fetchedComments,
              timestamps: sessionState.timestampEntriesCount
            }, settings.language)
          );
        }
      } else if (progress.phase === 'retrying' && settings.debugMode) {
        logger.warn('progress', `Rate limit backoff: waiting ${progress.waitSec}s...`);
      }
    };

    try {
      const result = await taskFn(signal, knownDuration, onProgress);
      if (signal.aborted) return;

      const finalDuration = readFiniteDuration(videoEl) ?? knownDuration;
      const validEntries = filterEntriesByDuration(result.entries, finalDuration);
      const countChanged = validEntries.length !== sessionState.entries.length;

      sessionState.entries = validEntries;
      sessionState.fetchedComments = result.fetchedComments;
      sessionState.commentsDisabled = result.commentsDisabled;
      sessionState.usedFallback = result.usedFallback;
      sessionState.fromCache = result.fromCache;
      sessionState.hasMore = Boolean(result.hasMore);
      sessionState.youtubeTotalCount = result.youtubeTotalCount ?? sessionState.youtubeTotalCount;
      sessionState.youtubeTotalText = result.youtubeTotalText ?? sessionState.youtubeTotalText;
      sessionState.isFetching = false;
      sessionState.waitSec = null;
      sessionState.phase = result.commentsDisabled ? 'disabled' : 'ready';

      if (countChanged) {
        syncEngine?.setEntries(validEntries);
      }
      syncCuratedVisuals();
      if (settings.debugMode && sessionState.filteredNoiseCount > 0) {
        logger.debug('filter', `Filtered out ${sessionState.filteredNoiseCount} empty/bookmark timestamp comments.`);
      }

      if (result.commentsDisabled) {
        logger.info('session', t('statusCommentsDisabled', {}, settings.language));
      } else {
        logger.info(
          'session',
          t('statusReady', {
            fetched: result.fetchedComments,
            timestamps: validEntries.length
          }, settings.language),
          result.fromCache ? '(cache)' : result.usedFallback ? '(DOM fallback)' : '(InnerTube)',
          sessionState.hasMore ? '[more available]' : '[complete]'
        );
      }
    } catch (err) {
      sessionState.isFetching = false;
      sessionState.waitSec = null;

      if (err?.name === 'AbortError' || signal.aborted) {
        if (stoppedByUser && sessionState.videoId === videoId) {
          const cachedStatus = await getCachedSessionStatus(
            videoId,
            settings.sortOrder,
            settings.includeReplies
          );
          if (cachedStatus) {
            sessionState.fetchedComments = cachedStatus.fetchedComments;
            sessionState.hasMore = cachedStatus.hasMore;
            sessionState.youtubeTotalCount = cachedStatus.youtubeTotalCount ?? sessionState.youtubeTotalCount;
            sessionState.youtubeTotalText = cachedStatus.youtubeTotalText ?? sessionState.youtubeTotalText;
          }
          sessionState.phase = 'stopped';
          logger.info('session', `Loading stopped by user (${sessionState.fetchedComments} comments kept).`);
        } else {
          logger.debug('session', `Aborted fetch for videoId=${videoId}`);
        }
        return;
      }

      sessionState.phase = 'error';
      sessionState.reason = err?.message || 'Unknown error';
      logger.error('session', 'Failed to fetch comments:', err);
    } finally {
      if (fetchController === localController) {
        fetchController = null;
      }
    }
  }

  async function startVideoSession(videoId, { forceReload = false } = {}) {
    teardownSession();

    activeVideoId = videoId;
    if (!videoId || !settings.enabled) {
      return;
    }
    if (isChannelMuted(getCurrentChannelName(), settings)) {
      sessionState.hasVideo = true;
      sessionState.videoId = videoId;
      sessionState.phase = 'muted';
      logger.info('session', 'Current channel is muted in blockedChannels; skipping overlay.');
      return;
    }

    sessionController = new AbortController();
    const sessionSignal = sessionController.signal;

    sessionState.hasVideo = true;
    sessionState.videoId = videoId;
    sessionState.phase = 'init';
    sessionState.maxComments = settings.maxCommentsToFetch;

    const elements = await waitForPlayerElements(sessionSignal);
    if (!elements || sessionSignal.aborted) {
      return;
    }

    const { playerEl, videoEl } = elements;
    activeVideoEl = videoEl;
    let knownDuration = readFiniteDuration(videoEl);

    overlayUI = new OverlayUI({
      playerEl,
      videoEl,
      settings,
      onSaveSettings: (partial) => {
        saveSettings(partial).catch((err) => {
          logger.warn('storage', 'Failed to persist overlay position:', err);
        });
      }
    });

    syncEngine = new SyncEngine({
      videoEl,
      playerEl,
      overlayUI,
      settings
    });

    timelineHeatmap = new TimelineHeatmap({
      playerEl,
      videoEl,
      settings
    });

    radarDrawer = new RadarDrawer({
      playerEl,
      videoEl,
      settings,
      onJumpNextHype: () => jumpToHypePeak('next')
    });

    const onDurationAvailable = () => {
      const nextDuration = readFiniteDuration(videoEl);
      if (!nextDuration || nextDuration === knownDuration) return;
      knownDuration = nextDuration;
      const before = sessionState.entries.length;
      sessionState.entries = filterEntriesByDuration(sessionState.entries, knownDuration);
      sessionState.timestampEntriesCount = sessionState.entries.length;

      if (before !== sessionState.entries.length) {
        syncEngine?.setEntries(sessionState.entries);
        logger.debug(
          'duration',
          `Duration resolved (${Math.round(knownDuration)}s); pruned ${before - sessionState.entries.length} out-of-range timestamps.`
        );
      }
      syncCuratedVisuals();
    };
    videoEl.addEventListener('loadedmetadata', onDurationAvailable, { signal: sessionSignal });
    videoEl.addEventListener('durationchange', onDurationAvailable, { signal: sessionSignal });

    logger.info('session', `Starting session for videoId=${videoId} (limit=${settings.maxCommentsToFetch || 'unlimited'}, sort=${settings.sortOrder}, replies=${settings.includeReplies})`);

    await runCommentTask(
      (signal, dur, onProgress) =>
        fetchTimestampedComments({
          videoId,
          videoDuration: dur,
          maxCommentsToFetch: settings.maxCommentsToFetch,
          sortOrder: settings.sortOrder,
          includeReplies: settings.includeReplies,
          forceReload,
          signal,
          onProgress
        }),
      videoId,
      videoEl
    );
  }

  function syncWithLocation(force = false) {
    const nextVideoId = getCurrentWatchVideoId();
    if (!force && nextVideoId === activeVideoId && sessionController) {
      return;
    }

    if (!nextVideoId) {
      activeVideoId = null;
      teardownSession();
      clearTimeout(toastHideTimer);
      toastHostEl?.remove();
      toastHostEl = null;
      toastPillEl = null;
      logger.debug('spa', 'Navigated away from watch page; session cleaned up.');
      return;
    }

    startVideoSession(nextVideoId, { forceReload: force });
  }

  function isTypingInEditable(ev) {
    const path = typeof ev.composedPath === 'function' ? ev.composedPath() : [ev.target];
    for (const node of path) {
      if (!(node instanceof HTMLElement)) continue;
      if (
        node.isContentEditable ||
        node.tagName === 'INPUT' ||
        node.tagName === 'TEXTAREA' ||
        node.tagName === 'SELECT'
      ) {
        return true;
      }
    }
    return false;
  }

  function matchesShortcut(ev, shortcut) {
    if (!shortcut || typeof shortcut !== 'string') return false;
    const parts = shortcut.split('+').map((p) => p.trim().toLowerCase()).filter(Boolean);
    if (parts.length === 0) return false;

    const key = parts[parts.length - 1];
    const needAlt = parts.includes('alt');
    const needCtrl = parts.includes('ctrl') || parts.includes('control');
    const needShift = parts.includes('shift');
    const needMeta = parts.includes('meta') || parts.includes('cmd');

    return (
      ev.altKey === needAlt &&
      ev.ctrlKey === needCtrl &&
      ev.shiftKey === needShift &&
      ev.metaKey === needMeta &&
      ev.key.toLowerCase() === key
    );
  }

  // SPA navigation listeners (early cancel only when target videoId actually changes).
  window.addEventListener('yt-navigate-start', (ev) => {
    const targetVid = ev?.detail?.endpoint?.watchEndpoint?.videoId ?? null;
    if (targetVid !== activeVideoId) {
      abortActiveFetch();
    }
  });
  window.addEventListener('yt-navigate-finish', () => syncWithLocation(false));
  document.addEventListener('yt-navigate-finish', () => syncWithLocation(false));
  window.addEventListener('yt-page-data-updated', () => syncWithLocation(false));
  window.addEventListener('popstate', () => syncWithLocation(false));

  window.addEventListener('keydown', (ev) => {
    if (isTypingInEditable(ev)) return;
    if (!activeVideoId) return;

    const sc = settings.shortcuts || {};

    if (matchesShortcut(ev, sc.toggleOverlay)) {
      ev.preventDefault();
      const nextEnabled = !settings.enabled;
      showPlayerToast(t(nextEnabled ? 'toastOverlayOn' : 'toastOverlayOff', {}, settings.language));
      saveSettings({ enabled: nextEnabled }).catch(() => {});
      return;
    }

    if (!settings.enabled) return;

    if (matchesShortcut(ev, sc.toggleHeatmap)) {
      ev.preventDefault();
      if (settings.timelineStyle === 'disabled') {
        showPlayerToast(t('toastHeatmapOn', {}, settings.language));
        saveSettings({ heatmapEnabled: true, timelineStyle: 'full' }).catch(() => {});
      } else {
        const nextHm = !settings.heatmapEnabled;
        showPlayerToast(t(nextHm ? 'toastHeatmapOn' : 'toastHeatmapOff', {}, settings.language));
        saveSettings({ heatmapEnabled: nextHm }).catch(() => {});
      }
      return;
    }

    if (matchesShortcut(ev, sc.toggleRadar)) {
      ev.preventDefault();
      radarDrawer?.toggle();
      if (radarDrawer) {
        showPlayerToast(t(radarDrawer.isOpen() ? 'toastRadarOpen' : 'toastRadarClosed', {}, settings.language));
      }
      return;
    }

    if (matchesShortcut(ev, sc.nextHype)) {
      ev.preventDefault();
      jumpToHypePeak('next', true);
      return;
    }

    if (matchesShortcut(ev, sc.prevHype)) {
      ev.preventDefault();
      jumpToHypePeak('prev', true);
    }
  });

  onSettingsChanged((nextSettings) => {
    const prev = settings;
    settings = nextSettings;
    logger.setDebugMode(settings.debugMode);

    const chName = getCurrentChannelName();
    if (!settings.enabled || isChannelMuted(chName, settings)) {
      teardownSession();
      if (settings.enabled && activeVideoId && isChannelMuted(chName, settings)) {
        sessionState.hasVideo = true;
        sessionState.videoId = activeVideoId;
        sessionState.phase = 'muted';
      }
      return;
    }

    const wasMuted = isChannelMuted(chName, prev);
    const needsRefetch =
      !prev.enabled ||
      wasMuted ||
      prev.maxCommentsToFetch !== settings.maxCommentsToFetch ||
      prev.sortOrder !== settings.sortOrder ||
      prev.includeReplies !== settings.includeReplies;

    if (needsRefetch && activeVideoId) {
      startVideoSession(activeVideoId, { forceReload: false });
      return;
    }

    overlayUI?.updateSettings(settings);
    syncEngine?.updateSettings(settings);
    syncCuratedVisuals();
    timelineHeatmap?.updateSettings(settings);
    radarDrawer?.updateSettings(settings);
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.type) return false;

    if (message.type === 'CHRONOCHAT_GET_STATUS') {
      const channelName = getCurrentChannelName();
      sendResponse({
        ...sessionState,
        topCommentsLimit: settings.topCommentsLimit,
        channelName,
        channelMuted: isChannelMuted(channelName, settings),
        entries: undefined,
        sampleEntries: sessionState.entries.slice(0, 8).map((e) => ({
          id: e.id,
          timestampFormatted: e.timestampFormatted,
          timestampSec: e.timestampSec,
          author: e.author,
          text: e.text,
          likesFormatted: e.likesFormatted
        }))
      });
      return false;
    }

    if (message.type === 'CHRONOCHAT_RELOAD_COMMENTS') {
      const videoId = getCurrentWatchVideoId();
      if (videoId) {
        clearCommentCache(videoId).then(() => {
          startVideoSession(videoId, { forceReload: true });
        });
      }
      sendResponse({ ok: Boolean(videoId) });
      return false;
    }

    if (message.type === 'CHRONOCHAT_LOAD_MORE') {
      if (activeVideoId && activeVideoEl && !sessionState.isFetching) {
        const extra = Number(message.extraCount) || 500;
        runCommentTask(
          (signal, dur, onProgress) =>
            resumeTimestampedComments({
              videoId: activeVideoId,
              videoDuration: dur,
              extraCount: extra,
              loadAll: false,
              sortOrder: settings.sortOrder,
              includeReplies: settings.includeReplies,
              signal,
              onProgress
            }),
          activeVideoId,
          activeVideoEl
        );
      }
      sendResponse({ ok: Boolean(activeVideoId) });
      return false;
    }

    if (message.type === 'CHRONOCHAT_LOAD_ALL') {
      if (activeVideoId && activeVideoEl && !sessionState.isFetching) {
        runCommentTask(
          (signal, dur, onProgress) =>
            resumeTimestampedComments({
              videoId: activeVideoId,
              videoDuration: dur,
              loadAll: true,
              sortOrder: settings.sortOrder,
              includeReplies: settings.includeReplies,
              signal,
              onProgress
            }),
          activeVideoId,
          activeVideoEl
        );
      }
      sendResponse({ ok: Boolean(activeVideoId) });
      return false;
    }

    if (message.type === 'CHRONOCHAT_STOP_LOADING') {
      if (fetchController) {
        stoppedByUser = true;
        fetchController.abort();
      }
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'CHRONOCHAT_TRIGGER_DEMO') {
      syncEngine?.triggerDemoComment();
      sendResponse({ ok: Boolean(syncEngine) });
      return false;
    }

    if (message.type === 'CHRONOCHAT_TOGGLE_RADAR') {
      radarDrawer?.toggle();
      sendResponse({ ok: Boolean(radarDrawer), open: Boolean(radarDrawer?.isOpen()) });
      return false;
    }

    if (message.type === 'CHRONOCHAT_JUMP_HYPE') {
      jumpToHypePeak(message.direction === 'prev' ? 'prev' : 'next');
      sendResponse({ ok: Boolean(activeVideoEl) });
      return false;
    }

    return false;
  });

  syncWithLocation(false);
})();
