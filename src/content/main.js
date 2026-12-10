/**
 * ChronoChat for YouTube: Main SPA orchestrator.
 * Connects comment-fetcher, sync-engine, overlay-ui, heatmap, and radar.
 */
(async () => {
  if (window.__CHRONOCHAT_MAIN_LOADED__) {
    return;
  }
  window.__CHRONOCHAT_MAIN_LOADED__ = true;

  // Pause immediately before async module imports when arriving via ChronoChat focus link.
  if (
    window.location.hash === '#cc-focus-comment' ||
    window.location.hash === '#cc-reply-comment'
  ) {
    const preVideo = document.querySelector('#movie_player video, video.html5-main-video');
    if (preVideo && typeof preVideo.pause === 'function') {
      preVideo.pause();
    }
  }

  const extApi = globalThis.browser ?? globalThis.chrome;
  const resolveExtUrl = (path) => extApi.runtime.getURL(path);

  const [
    compatMod,
    defaultsMod,
    storageMod,
    i18nMod,
    parserMod,
    fetcherMod,
    syncMod,
    overlayMod,
    heatmapMod,
    radarMod,
    screenshotMod,
    bookmarksMod,
    liveChatMod,
    twitchChatMod,
    emoteMod
  ] = await Promise.all([
    import(resolveExtUrl('src/shared/browser-compat.js')),
    import(resolveExtUrl('src/shared/defaults.js')),
    import(resolveExtUrl('src/shared/storage.js')),
    import(resolveExtUrl('src/shared/i18n.js')),
    import(resolveExtUrl('src/shared/timestamp-parser.js')),
    import(resolveExtUrl('src/content/comment-fetcher.js')),
    import(resolveExtUrl('src/content/sync-engine.js')),
    import(resolveExtUrl('src/content/overlay-ui.js')),
    import(resolveExtUrl('src/content/timeline-heatmap.js')),
    import(resolveExtUrl('src/content/radar-drawer.js')),
    import(resolveExtUrl('src/content/screenshot-capture.js')),
    import(resolveExtUrl('src/shared/bookmarks-store.js')),
    import(resolveExtUrl('src/content/live-chat-fetcher.js')),
    import(resolveExtUrl('src/shared/twitch-chat-parser.js')),
    import(resolveExtUrl('src/shared/emote-manager.js'))
  ]);

  const { addRuntimeMessageListener } = compatMod;
  const { logger } = defaultsMod;
  const { getSettings, saveSettings, onSettingsChanged } = storageMod;
  const { t } = i18nMod;
  const {
    buildYouTubeCommentUrl,
    curateEntries,
    filterEntriesByDuration,
    formatTimestamp
  } = parserMod;
  const {
    ensureBridgeReady,
    fetchTimestampedComments,
    resumeTimestampedComments,
    getCachedSessionStatus,
    clearCommentCache,
    getIdbCacheStats,
    performCommentAction,
    refreshCommentLikeTokens,
    updateCachedCommentLikeState
  } = fetcherMod;

  // Ensure MAIN-world bridge is injected on browsers without manifest world:MAIN (e.g. Firefox <128).
  ensureBridgeReady().catch(() => {});
  const { SyncEngine } = syncMod;
  const { OverlayUI } = overlayMod;
  const { TimelineHeatmap } = heatmapMod;
  const { RadarDrawer } = radarMod;
  const { captureCommentScreenshot } = screenshotMod;
  const {
    deleteBookmark,
    findMatchingCommentBookmark,
    listBookmarksByVideo,
    saveBookmark
  } = bookmarksMod;
  const { LiveChatReplayManager, sampleLiveChatMessages } = liveChatMod;
  const {
    TwitchChatParseError,
    applyTwitchOffset,
    readTwitchChatFile
  } = twitchChatMod;
  const { EmoteManager } = emoteMod;
  const emoteManager = new EmoteManager();

  let settings = await getSettings();
  logger.setDebugMode(settings.debugMode);

  /** @type {AbortController | null} */
  let sessionController = null;
  /** @type {AbortController | null} */
  let fetchController = null;
  let stoppedByUser = false;

  /** @type {SyncEngine | null} */
  let syncEngine = null;
  /** @type {SyncEngine | null} */
  let liveChatSyncEngine = null;
  /** @type {LiveChatReplayManager | null} */
  let liveChatManager = null;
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
    hasLiveChatReplay: false,
    hasImportedChat: false,
    importedChatFileName: '',
    importedChatOffsetSec: 0,
    importedChatBaseEntries: [],
    liveChatBufferedCount: 0,
    liveChatEntries: [],
    entries: [],
    bookmarks: []
  };

  function getEffectiveSourceMode() {
    if (!sessionState.hasLiveChatReplay && !sessionState.hasImportedChat) {
      return 'comments';
    }
    return settings.sourceMode || 'comments';
  }

  function updateSourceActiveStates() {
    const mode = getEffectiveSourceMode();
    syncEngine?.setActive(mode !== 'live-chat');
    liveChatSyncEngine?.setActive(mode !== 'comments');
  }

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

  function getCurrentVideoTitle(expectedVideoId = activeVideoId) {
    const flexy = document.querySelector('ytd-watch-flexy');
    const flexyVideoId = flexy?.getAttribute('video-id');
    if (expectedVideoId && flexyVideoId && flexyVideoId !== expectedVideoId) {
      return '';
    }
    const titleNode =
      document.querySelector('h1.ytd-watch-metadata yt-formatted-string') ||
      document.querySelector('#title h1 yt-formatted-string');
    return (
      titleNode?.textContent?.trim() ||
      String(document.title || '').replace(/\s*-\s*YouTube$/i, '').trim()
    );
  }

  async function refreshVideoBookmarks(videoId = activeVideoId) {
    if (!videoId) {
      sessionState.bookmarks = [];
      return;
    }
    try {
      const list = await listBookmarksByVideo(videoId);
      if (activeVideoId !== videoId) return;
      sessionState.bookmarks = list;
      overlayUI?.setBookmarks(list);
      radarDrawer?.setBookmarks(list);
      timelineHeatmap?.setBookmarks(list);
    } catch (err) {
      logger.warn('bookmarks', 'Failed to load video bookmarks:', err);
    }
  }

  async function handleToggleBookmark(entry) {
    if (!activeVideoId || !entry) return;
    if (entry.isDemo || String(entry.id || '').startsWith('demo_')) {
      showPlayerToast(t('toastDemoActionBlocked', {}, settings.language));
      return;
    }
    try {
      const existing = findMatchingCommentBookmark(sessionState.bookmarks, entry);
      if (existing) {
        await deleteBookmark(existing.id);
        await refreshVideoBookmarks(activeVideoId);
        showPlayerToast(t('toastBookmarkRemoved', {}, settings.language));
      } else {
        await saveBookmark({
          videoId: activeVideoId,
          videoTitle: getCurrentVideoTitle(activeVideoId),
          channelName: getCurrentChannelName(activeVideoId) || '',
          kind: 'comment',
          timestampSec: entry.timestampSec || 0,
          text: entry.fullText || entry.text || '',
          author: entry.author || 'Anonymous',
          commentId: entry.commentId || null,
          tags: []
        });
        await refreshVideoBookmarks(activeVideoId);
        showPlayerToast(t('toastBookmarkAdded', {}, settings.language));
      }
    } catch (err) {
      logger.warn('bookmarks', 'Failed to toggle bookmark:', err);
    }
  }

  async function handleSaveBookmark(payload) {
    if (!activeVideoId || !payload) return false;
    try {
      const saved = await saveBookmark({
        ...payload,
        videoId: activeVideoId,
        videoTitle: payload.videoTitle || getCurrentVideoTitle(activeVideoId),
        channelName: payload.channelName || getCurrentChannelName(activeVideoId) || ''
      });
      await refreshVideoBookmarks(activeVideoId);
      showPlayerToast(t('toastNoteSaved', { time: saved.timestampFormatted }, settings.language));
      return true;
    } catch (err) {
      logger.warn('bookmarks', 'Failed to save note:', err);
      return false;
    }
  }

  async function handleDeleteBookmark(id) {
    if (!activeVideoId || !id) return;
    try {
      await deleteBookmark(id);
      await refreshVideoBookmarks(activeVideoId);
      showPlayerToast(t('toastBookmarkRemoved', {}, settings.language));
    } catch (err) {
      logger.warn('bookmarks', 'Failed to delete bookmark:', err);
    }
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
  let toastTextEl = null;
  let toastActionBtnEl = null;
  let toastActionHandler = null;
  let toastHideTimer = null;

  /**
   * Displays a brief, isolated Shadow DOM toast inside #movie_player.
   * Supports an optional inline action button (e.g. opening a comment on YouTube).
   * @param {string} message
   * @param {{ actionLabel?: string, onAction?: () => void, durationMs?: number }} [options]
   */
  function showPlayerToast(message, options = {}) {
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
          display: inline-flex;
          align-items: center;
          gap: 10px;
          background: rgba(12, 15, 24, 0.92);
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
          pointer-events: none;
          transition: opacity 160ms ease, transform 160ms ease;
        }
        .cc-toast.cc-visible {
          opacity: 1;
          transform: translateY(0);
        }
        .cc-toast.cc-interactive.cc-visible {
          pointer-events: auto;
        }
        .cc-toast-action {
          border: 1px solid var(--cc-accent, #ff3b5c);
          background: color-mix(in srgb, var(--cc-accent, #ff3b5c) 18%, transparent);
          color: #ffffff;
          border-radius: 999px;
          padding: 2px 9px;
          font-family: inherit;
          font-size: 11px;
          font-weight: 700;
          cursor: pointer;
        }
        .cc-toast-action:hover {
          background: var(--cc-accent, #ff3b5c);
        }
      `;

      toastPillEl = document.createElement('div');
      toastPillEl.className = 'cc-toast';
      toastTextEl = document.createElement('span');
      toastActionBtnEl = document.createElement('button');
      toastActionBtnEl.type = 'button';
      toastActionBtnEl.className = 'cc-toast-action';
      toastActionBtnEl.hidden = true;
      toastActionBtnEl.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const fn = toastActionHandler;
        toastActionHandler = null;
        toastPillEl?.classList.remove('cc-visible', 'cc-interactive');
        fn?.();
      });

      toastPillEl.appendChild(toastTextEl);
      toastPillEl.appendChild(toastActionBtnEl);
      shadow.appendChild(style);
      shadow.appendChild(toastPillEl);
      playerEl.appendChild(toastHostEl);
    }

    toastHostEl.style.setProperty('--cc-accent', settings.accentColor || '#ff3b5c');
    toastTextEl.textContent = message;

    const hasAction = Boolean(options?.actionLabel && typeof options?.onAction === 'function');
    if (hasAction) {
      toastActionBtnEl.textContent = options.actionLabel;
      toastActionBtnEl.hidden = false;
      toastActionHandler = options.onAction;
      toastPillEl.classList.add('cc-interactive');
    } else {
      toastActionBtnEl.hidden = true;
      toastActionHandler = null;
      toastPillEl.classList.remove('cc-interactive');
    }

    toastPillEl.classList.add('cc-visible');

    clearTimeout(toastHideTimer);
    const duration = options?.durationMs || (hasAction ? 4200 : 2200);
    toastHideTimer = setTimeout(() => {
      toastPillEl?.classList.remove('cc-visible', 'cc-interactive');
      toastActionHandler = null;
    }, duration);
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
    focusHashAbort?.abort();
    focusHashAbort = null;
    pendingCommentLikes.clear();
    emoteManager.clear();
    stoppedByUser = false;

    if (sessionController) {
      sessionController.abort();
      sessionController = null;
    }

    if (syncEngine) {
      syncEngine.destroy();
      syncEngine = null;
    }

    if (liveChatSyncEngine) {
      liveChatSyncEngine.destroy();
      liveChatSyncEngine = null;
    }

    if (liveChatManager) {
      liveChatManager.destroy();
      liveChatManager = null;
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
    sessionState.hasLiveChatReplay = false;
    sessionState.hasImportedChat = false;
    sessionState.importedChatFileName = '';
    sessionState.importedChatOffsetSec = 0;
    sessionState.importedChatBaseEntries = [];
    sessionState.liveChatBufferedCount = 0;
    sessionState.liveChatEntries = [];
    sessionState.entries = [];
    sessionState.bookmarks = [];
  }

  function refreshImportedChatState({ isSeek = false } = {}) {
    if (!sessionState.hasImportedChat || sessionState.importedChatBaseEntries.length === 0) {
      return;
    }
    const dur = readFiniteDuration(activeVideoEl);
    const shifted = applyTwitchOffset(
      sessionState.importedChatBaseEntries,
      sessionState.importedChatOffsetSec,
      dur
    );
    const sampled = sampleLiveChatMessages(shifted, settings.liveChatMaxPerSec);
    sessionState.liveChatEntries = shifted;
    sessionState.liveChatBufferedCount = shifted.length;

    liveChatSyncEngine?.setLiveChatWindow(sampled, { isSeek });
    radarDrawer?.setSourceCapabilities({
      hasLiveChatReplay: sessionState.hasLiveChatReplay,
      hasImportedChat: true,
      importedChatMeta: {
        fileName: sessionState.importedChatFileName,
        count: shifted.length,
        offsetSec: sessionState.importedChatOffsetSec
      }
    });
    radarDrawer?.setLiveChatEntries(shifted);
    syncCuratedVisuals();
  }

  async function handleImportChatFile(file) {
    if (!file || !activeVideoId) return;
    const targetVid = activeVideoId;
    const lang = settings.language || 'pt-BR';
    try {
      const parsed = await readTwitchChatFile(file, {
        videoDurationSec: readFiniteDuration(activeVideoEl)
      });
      if (activeVideoId !== targetVid) return;

      sessionState.hasImportedChat = true;
      sessionState.importedChatFileName = parsed.fileName || file.name || 'chat.json';
      sessionState.importedChatOffsetSec = 0;
      sessionState.importedChatBaseEntries = parsed.entries;

      if (settings.sourceMode === 'comments') {
        const saved = await saveSettings({ sourceMode: 'live-chat' });
        if (activeVideoId !== targetVid) return;
        settings = saved;
      }
      updateSourceActiveStates();
      refreshImportedChatState({ isSeek: true });

      const locale = lang === 'en' ? 'en-US' : 'pt-BR';
      showPlayerToast(
        t('toastImportedChatLoaded', { count: parsed.totalCount.toLocaleString(locale) }, lang)
      );
    } catch (err) {
      let msgKey = 'toastImportedChatErrorFormat';
      if (err instanceof TwitchChatParseError || err?.name === 'TwitchChatParseError') {
        if (err.code === 'INVALID_JSON') msgKey = 'toastImportedChatErrorInvalid';
        else if (err.code === 'FILE_TOO_LARGE') msgKey = 'toastImportedChatErrorLarge';
        else if (err.code === 'EMPTY_FILE' || err.code === 'NO_MESSAGES') {
          msgKey = 'toastImportedChatErrorEmpty';
        }
      }
      showPlayerToast(t(msgKey, {}, lang));
    }
  }

  function handleChangeChatOffset(nextOffsetSec) {
    if (!sessionState.hasImportedChat) return;
    sessionState.importedChatOffsetSec = Math.round(Number(nextOffsetSec) || 0);
    refreshImportedChatState({ isSeek: true });
  }

  async function handleRemoveImportedChat() {
    if (!sessionState.hasImportedChat) return;
    const lang = settings.language || 'pt-BR';
    sessionState.hasImportedChat = false;
    sessionState.importedChatFileName = '';
    sessionState.importedChatOffsetSec = 0;
    sessionState.importedChatBaseEntries = [];

    if (!sessionState.hasLiveChatReplay) {
      sessionState.liveChatEntries = [];
      sessionState.liveChatBufferedCount = 0;
      liveChatSyncEngine?.setLiveChatWindow([], { isSeek: true });
      if (settings.sourceMode !== 'comments') {
        settings = await saveSettings({ sourceMode: 'comments' });
      }
    }

    updateSourceActiveStates();
    radarDrawer?.setSourceCapabilities({
      hasLiveChatReplay: sessionState.hasLiveChatReplay,
      hasImportedChat: false,
      importedChatMeta: null
    });
    radarDrawer?.setLiveChatEntries(sessionState.liveChatEntries);
    syncCuratedVisuals();
    showPlayerToast(t('toastImportedChatRemoved', {}, lang));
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
    const effMode = getEffectiveSourceMode();
    let heatmapEntries = targetEntries;
    if (effMode === 'live-chat') {
      heatmapEntries = sessionState.liveChatEntries;
    } else if (effMode === 'hybrid' && sessionState.liveChatEntries.length > 0) {
      heatmapEntries = [...targetEntries, ...sessionState.liveChatEntries].sort(
        (a, b) => a.timestampSec - b.timestampSec
      );
    }
    timelineHeatmap?.setEntries(heatmapEntries);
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
      if (signal.aborted || activeVideoId !== videoId) return;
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
      if (signal.aborted || activeVideoId !== videoId) return;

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

  async function handleCaptureScreenshot(explicitEntry = null, modeOverride = null) {
    if (!settings.enabled || settings.screenshotEnabled === false) return;
    const { playerEl, videoEl } = queryPlayerElements();
    const targetVideo = activeVideoEl || videoEl;
    const effectiveMode = modeOverride?.screenshotMode ?? settings.screenshotMode;
    if ((!targetVideo || !playerEl) && effectiveMode !== 'card-only') return;

    const entry = explicitEntry || overlayUI?.getCaptureTargetEntry();
    if (!entry) {
      showPlayerToast(t('toastScreenshotNoComment', {}, settings.language));
      return;
    }

    await captureCommentScreenshot({
      videoEl: targetVideo,
      playerEl,
      entry,
      settings,
      videoId: activeVideoId,
      modeOverride,
      onToast: showPlayerToast,
      emoteMap: settings.emotesEnabled ? emoteManager.getMap() : null
    });
  }

  function findDomCommentElements(commentId) {
    if (!commentId || String(commentId).startsWith('dom_')) return null;
    const links = document.querySelectorAll('ytd-comment-thread-renderer a[href*="lc="]');
    for (const anchor of links) {
      try {
        const parsed = new URL(anchor.getAttribute('href'), window.location.origin);
        if (parsed.searchParams.get('lc') !== commentId) continue;
        const commentEl = anchor.closest('ytd-comment-view-model, ytd-comment-renderer') ||
          anchor.closest('ytd-comment-thread-renderer');
        const threadEl = anchor.closest('ytd-comment-thread-renderer');
        if (commentEl) return { threadEl, commentEl };
      } catch {
        // Ignore invalid href.
      }
    }
    return null;
  }

  function highlightDomComment(el, durationMs = 2400) {
    if (!el) return;
    const prevOutline = el.style.outline;
    const prevOffset = el.style.outlineOffset;
    const prevRadius = el.style.borderRadius;
    el.style.outline = `2px solid ${settings.accentColor || '#ff3b5c'}`;
    el.style.outlineOffset = '6px';
    el.style.borderRadius = '8px';
    setTimeout(() => {
      el.style.outline = prevOutline;
      el.style.outlineOffset = prevOffset;
      el.style.borderRadius = prevRadius;
    }, durationMs);
  }

  let focusHashAbort = null;

  function clearFocusHash() {
    if (
      window.location.hash === '#cc-focus-comment' ||
      window.location.hash === '#cc-reply-comment'
    ) {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    }
  }

  function handlePendingCommentFocusHash() {
    const hash = window.location.hash;
    const isFocus = hash === '#cc-focus-comment' || hash === '#cc-reply-comment';
    if (!isFocus) return;

    const wantsReply = hash === '#cc-reply-comment';
    const lcId = new URLSearchParams(window.location.search).get('lc');

    focusHashAbort?.abort();
    const controller = new AbortController();
    focusHashAbort = controller;
    const signal = controller.signal;

    let userInteracted = false;
    const guardUntil = Date.now() + 3000;
    let boundVideoEl = null;

    const pauseIfAutoplay = () => {
      if (signal.aborted || userInteracted || Date.now() > guardUntil) return;
      if (boundVideoEl && !boundVideoEl.paused) {
        boundVideoEl.pause();
      }
    };

    const markUserInteraction = (ev) => {
      if (ev.type === 'keydown') {
        const key = ev.key.toLowerCase();
        if (key !== ' ' && key !== 'k') return;
      }
      userInteracted = true;
    };

    window.addEventListener('pointerdown', (ev) => {
      const player = document.querySelector('#movie_player');
      if (player && ev.target instanceof Node && player.contains(ev.target)) {
        markUserInteraction(ev);
      }
    }, { capture: true, signal });
    window.addEventListener('keydown', markUserInteraction, { capture: true, signal });

    const bindVideoGuard = () => {
      const video = document.querySelector('#movie_player video, video.html5-main-video');
      if (!video || video === boundVideoEl) return;
      boundVideoEl = video;
      pauseIfAutoplay();
      video.addEventListener('play', pauseIfAutoplay, { signal });
      video.addEventListener('playing', pauseIfAutoplay, { signal });
    };
    bindVideoGuard();

    let scrolled = false;
    const tryScrollAndFocus = () => {
      if (scrolled || signal.aborted) return true;
      const target =
        findDomCommentElements(lcId)?.commentEl ||
        document.querySelector('ytd-comments#comments ytd-comment-thread-renderer');
      if (!target || !target.isConnected) return false;
      if (target.getBoundingClientRect().height <= 0) return false;

      scrolled = true;
      setTimeout(() => {
        if (signal.aborted) return;
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        highlightDomComment(target, 2000);
        if (wantsReply) {
          const replyBtn = target.querySelector(
            '#reply-button-end button, #reply-button-end tp-yt-paper-button, ytd-button-renderer#reply-button-end button'
          );
          if (replyBtn) {
            replyBtn.click();
            setTimeout(() => {
              const box = target.querySelector('ytd-commentbox #contenteditable-root') ||
                target.closest('ytd-comment-thread-renderer')?.querySelector('ytd-commentbox #contenteditable-root');
              box?.focus();
            }, 160);
          }
        }
        clearFocusHash();
      }, 140);
      return true;
    };

    const observer = new MutationObserver(() => {
      bindVideoGuard();
      if (tryScrollAndFocus()) {
        observer.disconnect();
      }
    });
    if (!tryScrollAndFocus()) {
      observer.observe(document.documentElement, { childList: true, subtree: true });
    }

    const safetyTimeout = setTimeout(() => {
      observer.disconnect();
      clearFocusHash();
      controller.abort();
    }, 10000);

    signal.addEventListener('abort', () => {
      observer.disconnect();
      clearTimeout(safetyTimeout);
    }, { once: true });
  }

  function isDemoEntry(entry) {
    return Boolean(entry?.isDemo) || String(entry?.commentId || entry?.id || '').startsWith('demo_');
  }

  function handleOpenComment(entry, { reply = false } = {}) {
    if (!entry) return;
    if (isDemoEntry(entry)) {
      showPlayerToast(t('toastDemoActionBlocked', {}, settings.language));
      return;
    }
    if (entry.source === 'live-chat') {
      showPlayerToast(t('liveChatUnavailableAction', {}, settings.language));
      return;
    }
    const proceed = () => {
      const found = findDomCommentElements(entry.commentId);
      if (found?.commentEl) {
        found.commentEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        highlightDomComment(found.commentEl);
        if (reply) {
          const replyBtn = found.commentEl.querySelector(
            '#reply-button-end button, #reply-button-end tp-yt-paper-button, ytd-button-renderer#reply-button-end button'
          );
          if (replyBtn) {
            replyBtn.click();
            setTimeout(() => {
              const box = found.commentEl.querySelector('ytd-commentbox #contenteditable-root') ||
                found.threadEl?.querySelector('ytd-commentbox #contenteditable-root');
              box?.focus();
            }, 140);
          }
        }
        showPlayerToast(t('toastCommentScrolled', {}, settings.language));
        return;
      }

      const url = buildYouTubeCommentUrl(activeVideoId, entry.commentId, {
        autoFocus: true,
        reply
      });
      if (url) {
        window.open(url, '_blank', 'noopener,noreferrer');
        showPlayerToast(t('toastCommentOpenedNewTab', {}, settings.language));
      }
    };

    if (document.fullscreenElement) {
      document.exitFullscreen().then(proceed).catch(proceed);
    } else {
      proceed();
    }
  }

  const pendingCommentLikes = new Set();

  function applyLikeStateToEntries(commentId, isLiked, likes, likesFormatted) {
    for (const item of sessionState.entries) {
      if (item.commentId === commentId) {
        item.isLiked = isLiked;
        item.likes = likes;
        item.likesFormatted = likesFormatted;
      }
    }
    if (activeVideoId) {
      updateCachedCommentLikeState(activeVideoId, commentId, { isLiked, likes, likesFormatted });
    }
    const statePayload = { isLiked, likes, likesFormatted };
    overlayUI?.syncCommentLikeState(commentId, statePayload);
    radarDrawer?.syncCommentLikeState(commentId, statePayload);
  }

  function tryDomLikeFallback(commentId, wantLiked) {
    const found = findDomCommentElements(commentId);
    const btn = found?.commentEl?.querySelector(
      '#like-button button, ytd-toggle-button-renderer#like-button button'
    );
    if (!btn) return false;
    const currentlyPressed = btn.getAttribute('aria-pressed') === 'true';
    if (currentlyPressed === wantLiked) return true;
    btn.click();
    return true;
  }

  function syncTokensToEntries(commentId, freshTokens) {
    if (!commentId || !freshTokens) return;
    for (const item of sessionState.entries) {
      if (item.commentId === commentId) {
        item.likeAction = freshTokens.likeAction || item.likeAction;
        item.unlikeAction = freshTokens.unlikeAction || item.unlikeAction;
      }
    }
  }

  async function handleToggleLike(entry) {
    if (isDemoEntry(entry)) {
      showPlayerToast(t('toastDemoActionBlocked', {}, settings.language));
      return;
    }
    if (entry?.source === 'live-chat') {
      showPlayerToast(t('liveChatUnavailableAction', {}, settings.language));
      return;
    }
    const commentId = entry?.commentId || entry?.id;
    if (!commentId || pendingCommentLikes.has(commentId)) return;

    const prevLiked = Boolean(entry.isLiked);
    const prevLikes = Number(entry.likes) || 0;
    const prevFormatted = entry.likesFormatted || String(prevLikes);

    const nextLiked = !prevLiked;
    const nextLikes = Math.max(0, prevLikes + (nextLiked ? 1 : -1));
    const nextFormatted = nextLikes < 1000 ? String(nextLikes) : prevFormatted;

    pendingCommentLikes.add(commentId);
    applyLikeStateToEntries(commentId, nextLiked, nextLikes, nextFormatted);

    try {
      let actionToken = nextLiked ? entry.likeAction : entry.unlikeAction;
      if (!actionToken) {
        logger.debug('like', `NO_LIKE_TOKEN for commentId=${commentId}; checking DOM / authenticated /next refresh.`);
        if (tryDomLikeFallback(commentId, nextLiked)) {
          return;
        }
        const refreshed = await refreshCommentLikeTokens(
          activeVideoId,
          commentId,
          settings.sortOrder,
          { signal: sessionController?.signal }
        );
        if (refreshed) {
          syncTokensToEntries(commentId, refreshed);
          actionToken = nextLiked ? refreshed.likeAction : refreshed.unlikeAction;
        }
      }

      let res = actionToken
        ? await performCommentAction(actionToken, { signal: sessionController?.signal })
        : { ok: false, errorCode: 'ACTION_UNAVAILABLE', reason: 'NO_LIKE_TOKEN' };

      if (!res?.ok && res?.errorCode === 'ACTION_UNAVAILABLE' && res?.reason !== 'NO_LIKE_TOKEN') {
        logger.debug('like', `Action failed (${res.reason}); attempting authenticated /next token refresh.`);
        const refreshed = await refreshCommentLikeTokens(
          activeVideoId,
          commentId,
          settings.sortOrder,
          { signal: sessionController?.signal }
        );
        const freshToken = refreshed ? (nextLiked ? refreshed.likeAction : refreshed.unlikeAction) : null;
        if (freshToken && freshToken !== actionToken) {
          syncTokensToEntries(commentId, refreshed);
          res = await performCommentAction(freshToken, { signal: sessionController?.signal });
        }
      }

      if (res?.ok) {
        return;
      }

      if (res?.errorCode !== 'AUTH_REQUIRED' && tryDomLikeFallback(commentId, nextLiked)) {
        return;
      }

      logger.debug(
        'like',
        `Like toggle aborted: commentId=${commentId}, errorCode=${res?.errorCode || 'UNKNOWN'}, reason=${res?.reason || 'NONE'}, status=${res?.status ?? 'N/A'}`
      );

      applyLikeStateToEntries(commentId, prevLiked, prevLikes, prevFormatted);
      const msgKey = res?.errorCode === 'AUTH_REQUIRED' ? 'toastLikeAuthRequired' : 'toastLikeUnavailable';
      const commentUrl = buildYouTubeCommentUrl(activeVideoId, commentId, {
        autoFocus: true,
        reply: false
      });
      showPlayerToast(
        t(msgKey, {}, settings.language),
        commentUrl
          ? {
              actionLabel: t('openOnYoutubeBtn', {}, settings.language),
              onAction: () => handleOpenComment(entry, { reply: false })
            }
          : {}
      );
    } catch (err) {
      if (err?.name !== 'AbortError') {
        logger.debug('like', `INNERTUBE_ERROR during like toggle for commentId=${commentId}:`, err?.message || err);
        applyLikeStateToEntries(commentId, prevLiked, prevLikes, prevFormatted);
        showPlayerToast(t('toastLikeUnavailable', {}, settings.language), {
          actionLabel: t('openOnYoutubeBtn', {}, settings.language),
          onAction: () => handleOpenComment(entry, { reply: false })
        });
      }
    } finally {
      pendingCommentLikes.delete(commentId);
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
      },
      onCaptureScreenshot: (entry, modeOverride) => {
        handleCaptureScreenshot(entry, modeOverride);
      },
      onToggleLike: (entry) => {
        handleToggleLike(entry);
      },
      onToggleBookmark: (entry) => {
        handleToggleBookmark(entry);
      },
      onOpenComment: (entry, opts) => {
        handleOpenComment(entry, opts);
      },
      onDemoAction: () => {
        showPlayerToast(t('toastDemoActionBlocked', {}, settings.language));
      }
    });

    const initEffMode = getEffectiveSourceMode();
    syncEngine = new SyncEngine({
      videoEl,
      playerEl,
      overlayUI,
      settings,
      channel: 'primary',
      active: initEffMode !== 'live-chat'
    });

    liveChatSyncEngine = new SyncEngine({
      videoEl,
      playerEl,
      overlayUI,
      settings,
      channel: 'live-chat',
      active: initEffMode !== 'comments'
    });

    liveChatManager = new LiveChatReplayManager({
      videoId,
      maxPerSec: settings.liveChatMaxPerSec,
      onWindowUpdated: (activeMessages, meta) => {
        if (sessionSignal.aborted || activeVideoId !== videoId) return;
        sessionState.liveChatEntries = activeMessages;
        sessionState.liveChatBufferedCount = liveChatManager?.getStats().bufferedCount || 0;
        liveChatSyncEngine?.setLiveChatWindow(activeMessages, { isSeek: Boolean(meta?.isSeek) });
        radarDrawer?.setLiveChatEntries(activeMessages);
        if (getEffectiveSourceMode() !== 'comments') {
          syncCuratedVisuals();
        }
      }
    });

    timelineHeatmap = new TimelineHeatmap({
      playerEl,
      videoEl,
      settings,
      videoId,
      getVideoMeta: () => ({
        title: getCurrentVideoTitle(videoId),
        channelName: getCurrentChannelName(videoId) || ''
      }),
      onToast: showPlayerToast
    });

    radarDrawer = new RadarDrawer({
      playerEl,
      videoEl,
      settings,
      videoId,
      onJumpNextHype: () => jumpToHypePeak('next'),
      onCaptureScreenshot: (entry, modeOverride) => {
        handleCaptureScreenshot(entry, modeOverride);
      },
      onOpenPeakSummary: (cut) => {
        timelineHeatmap?.openPeakSummaryAtTimestamp(cut.timestampSec, cut.topComments || []);
      },
      onSaveSettings: (partial) => {
        saveSettings(partial).catch((err) => {
          logger.warn('storage', 'Failed to persist editor settings:', err);
        });
      },
      onToast: showPlayerToast,
      onToggleLike: (entry) => {
        handleToggleLike(entry);
      },
      onToggleBookmark: (entry) => {
        handleToggleBookmark(entry);
      },
      onSaveBookmark: (payload) => handleSaveBookmark(payload),
      onDeleteBookmark: (id) => {
        handleDeleteBookmark(id);
      },
      onImportChatFile: (file) => {
        handleImportChatFile(file);
      },
      onRemoveImportedChat: () => {
        handleRemoveImportedChat();
      },
      onChangeChatOffset: (nextOffset) => {
        handleChangeChatOffset(nextOffset);
      },
      onOpenComment: (entry, opts) => {
        handleOpenComment(entry, opts);
      },
      onDemoAction: () => {
        showPlayerToast(t('toastDemoActionBlocked', {}, settings.language));
      }
    });

    refreshVideoBookmarks(videoId);

    const syncEmotesForSession = () => {
      if (settings.emotesEnabled !== true) {
        emoteManager.clear();
        overlayUI?.setEmoteMap(null);
        radarDrawer?.setEmoteMap(null);
        return;
      }
      emoteManager
        .loadForSettings(settings, getCurrentChannelName(videoId), sessionSignal)
        .then((map) => {
          if (sessionSignal.aborted || activeVideoId !== videoId) return;
          overlayUI?.setEmoteMap(map);
          radarDrawer?.setEmoteMap(map);
        })
        .catch(() => {});
    };
    syncEmotesForSession();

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

    let lastRadarSyncTickAt = 0;
    let lastLiveChatSyncAt = 0;
    videoEl.addEventListener(
      'timeupdate',
      () => {
        const now = performance.now();
        if (radarDrawer && now - lastRadarSyncTickAt >= 300) {
          lastRadarSyncTickAt = now;
          radarDrawer.updatePlaybackTime(videoEl.currentTime, { isSeek: false });
        }
        if (
          liveChatManager?.hasLiveChatReplay &&
          getEffectiveSourceMode() !== 'comments' &&
          now - lastLiveChatSyncAt >= 750
        ) {
          lastLiveChatSyncAt = now;
          liveChatManager.syncToTime(videoEl.currentTime, { isSeek: false, signal: sessionSignal });
        }
      },
      { signal: sessionSignal }
    );
    videoEl.addEventListener(
      'seeked',
      () => {
        lastRadarSyncTickAt = performance.now();
        lastLiveChatSyncAt = lastRadarSyncTickAt;
        radarDrawer?.updatePlaybackTime(videoEl.currentTime, { isSeek: true });
        if (liveChatManager?.hasLiveChatReplay && getEffectiveSourceMode() !== 'comments') {
          liveChatManager.syncToTime(videoEl.currentTime, { isSeek: true, signal: sessionSignal });
        }
      },
      { signal: sessionSignal }
    );

    logger.info('session', `Starting session for videoId=${videoId} (limit=${settings.maxCommentsToFetch || 'unlimited'}, sort=${settings.sortOrder}, replies=${settings.includeReplies})`);

    liveChatManager
      .detect(null, sessionSignal)
      .then((hasLive) => {
        if (sessionSignal.aborted || activeVideoId !== videoId || !hasLive) return;
        sessionState.hasLiveChatReplay = true;
        sessionState.liveChatBufferedCount = liveChatManager?.getStats().bufferedCount || 0;
        sessionState.liveChatEntries = liveChatManager?.getActiveMessages() || [];
        radarDrawer?.setSourceCapabilities({
          hasLiveChatReplay: true,
          hasImportedChat: sessionState.hasImportedChat
        });
        radarDrawer?.setLiveChatEntries(sessionState.liveChatEntries);
        updateSourceActiveStates();
        if (getEffectiveSourceMode() !== 'comments') {
          liveChatSyncEngine?.setLiveChatWindow(sessionState.liveChatEntries, { isSeek: false });
          liveChatManager?.syncToTime(videoEl.currentTime || 0, { isSeek: false, signal: sessionSignal });
          syncCuratedVisuals();
        }
      })
      .catch((err) => {
        if (err?.name !== 'AbortError') {
          logger.debug('live-chat', 'Detection skipped:', err?.message || err);
        }
      });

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
    handlePendingCommentFocusHash();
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
      liveChatManager?._abortActiveFetch?.();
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
      return;
    }

    if (settings.screenshotEnabled !== false && matchesShortcut(ev, sc.captureScreenshot)) {
      ev.preventDefault();
      handleCaptureScreenshot(null);
      return;
    }

    if (matchesShortcut(ev, sc.quickBookmark)) {
      ev.preventDefault();
      radarDrawer?.openToTab('saved', { focusNoteInput: true, pauseVideo: true });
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

    if (prev.liveChatMaxPerSec !== settings.liveChatMaxPerSec) {
      if (sessionState.hasImportedChat) {
        refreshImportedChatState({ isSeek: false });
      } else {
        liveChatManager?.setMaxPerSec(settings.liveChatMaxPerSec);
      }
    }

    overlayUI?.updateSettings(settings);
    syncEngine?.updateSettings(settings);
    liveChatSyncEngine?.updateSettings(settings);
    updateSourceActiveStates();
    if (
      prev.sourceMode !== settings.sourceMode &&
      getEffectiveSourceMode() !== 'comments' &&
      liveChatManager?.hasLiveChatReplay
    ) {
      liveChatManager.syncToTime(activeVideoEl?.currentTime || 0, {
        isSeek: false,
        signal: sessionController?.signal
      });
    }
    syncCuratedVisuals();
    timelineHeatmap?.updateSettings(settings);
    radarDrawer?.updateSettings(settings);

    const emotesChanged =
      prev.emotesEnabled !== settings.emotesEnabled ||
      prev.emoteAnimated !== settings.emoteAnimated ||
      JSON.stringify(prev.emoteProviders) !== JSON.stringify(settings.emoteProviders) ||
      JSON.stringify(prev.channelTwitchMap) !== JSON.stringify(settings.channelTwitchMap);
    if (emotesChanged) {
      if (settings.emotesEnabled !== true) {
        emoteManager.clear();
        overlayUI?.setEmoteMap(null);
        radarDrawer?.setEmoteMap(null);
      } else {
        emoteManager
          .loadForSettings(settings, getCurrentChannelName(activeVideoId), sessionController?.signal)
          .then((map) => {
            if (!activeVideoId) return;
            overlayUI?.setEmoteMap(map);
            radarDrawer?.setEmoteMap(map);
          })
          .catch(() => {});
      }
    }
  });

  addRuntimeMessageListener((message, _sender, sendResponse) => {
    if (!message || !message.type) return false;

    if (message.type === 'CHRONOCHAT_GET_STATUS') {
      const channelName = getCurrentChannelName();
      sendResponse({
        ...sessionState,
        topCommentsLimit: settings.topCommentsLimit,
        channelName,
        channelMuted: isChannelMuted(channelName, settings),
        entries: undefined,
        liveChatEntries: undefined,
        importedChatBaseEntries: undefined,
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

    if (message.type === 'CHRONOCHAT_GET_CACHE_STATS') {
      getIdbCacheStats()
        .then((stats) => sendResponse({ ok: true, count: stats.count }))
        .catch(() => sendResponse({ ok: false, count: 0 }));
      return true;
    }

    if (message.type === 'CHRONOCHAT_CLEAR_ALL_CACHE') {
      clearCommentCache(null)
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }

    if (message.type === 'CHRONOCHAT_BOOKMARKS_UPDATED') {
      refreshVideoBookmarks(activeVideoId)
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }

    return false;
  });

  syncWithLocation(false);
})();
