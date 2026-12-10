/**
 * Storage wrapper for ChronoChat for YouTube.
 * Uses chrome.storage.sync with transparent fallback to chrome.storage.local,
 * deep-merges against DEFAULT_SETTINGS, and supports reactive change listeners.
 */

import {
  addStorageListener,
  hasStorageArea,
  storageGet,
  storageSet
} from './browser-compat.js';
import {
  DEFAULT_SETTINGS,
  LIMITS,
  LIVE_CHAT_OVERLAY_MODES,
  SCREENSHOT_CARD_THEMES,
  SCREENSHOT_MODES,
  SOURCE_MODES,
  THEME_PRESETS,
  TIMELINE_STYLES,
  cloneDefaults,
  logger
} from './defaults.js';

const STORAGE_KEY = 'chronochat_settings';

/**
 * Clamps a numeric value safely into [min, max].
 * @param {unknown} value
 * @param {number} min
 * @param {number} max
 * @param {number} fallback
 * @returns {number}
 */
function clampNumber(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

/**
 * Merges a partial or raw stored object with DEFAULT_SETTINGS safely.
 * @param {Record<string, unknown> | null | undefined} raw
 * @returns {typeof DEFAULT_SETTINGS}
 */
export function mergeWithDefaults(raw) {
  const base = cloneDefaults();
  if (!raw || typeof raw !== 'object') {
    return base;
  }

  const merged = {
    ...base,
    ...raw,
    customPosition: {
      ...base.customPosition,
      ...(raw.customPosition && typeof raw.customPosition === 'object' ? raw.customPosition : {})
    },
    emoteProviders: {
      ...base.emoteProviders,
      ...(raw.emoteProviders && typeof raw.emoteProviders === 'object' ? raw.emoteProviders : {})
    },
    shortcuts: {
      ...base.shortcuts,
      ...(raw.shortcuts && typeof raw.shortcuts === 'object' ? raw.shortcuts : {})
    },
    spoilerKeywords: Array.isArray(raw.spoilerKeywords)
      ? raw.spoilerKeywords.map((item) => String(item).trim()).filter(Boolean)
      : base.spoilerKeywords,
    blockedChannels: Array.isArray(raw.blockedChannels)
      ? raw.blockedChannels.map((item) => String(item).trim()).filter(Boolean)
      : base.blockedChannels
  };

  // 0 explicitly means Unlimited (All); positive numbers are clamped to [100, MAX_COMMENTS_TO_FETCH].
  const rawMax = Number(merged.maxCommentsToFetch);
  if (rawMax === 0) {
    merged.maxCommentsToFetch = 0;
  } else if (Number.isFinite(rawMax) && rawMax > 0) {
    merged.maxCommentsToFetch = clampNumber(rawMax, 100, LIMITS.MAX_COMMENTS_TO_FETCH, base.maxCommentsToFetch);
  } else {
    merged.maxCommentsToFetch = base.maxCommentsToFetch;
  }
  merged.includeReplies = Boolean(merged.includeReplies);
  merged.timeOffsetSec = clampNumber(
    merged.timeOffsetSec,
    LIMITS.MIN_TIME_OFFSET_SEC,
    LIMITS.MAX_TIME_OFFSET_SEC,
    base.timeOffsetSec
  );
  merged.baseDurationSec = clampNumber(
    merged.baseDurationSec,
    LIMITS.MIN_DURATION_SEC,
    LIMITS.MAX_DURATION_SEC,
    base.baseDurationSec
  );
  merged.fontSize = clampNumber(
    merged.fontSize,
    LIMITS.MIN_FONT_SIZE,
    LIMITS.MAX_FONT_SIZE,
    base.fontSize
  );
  merged.maxSimultaneous = clampNumber(
    merged.maxSimultaneous,
    LIMITS.MIN_SIMULTANEOUS,
    LIMITS.MAX_SIMULTANEOUS,
    base.maxSimultaneous
  );

  // Quality filters & Top X curation normalization
  merged.filterEmptyTimestamps = merged.filterEmptyTimestamps !== false;
  merged.minCommentChars = Math.round(
    clampNumber(merged.minCommentChars, LIMITS.MIN_COMMENT_CHARS, LIMITS.MAX_COMMENT_CHARS, base.minCommentChars)
  );
  merged.filterBookmarkComments = merged.filterBookmarkComments !== false;
  merged.stripLeadingTimestamp = merged.stripLeadingTimestamp !== false;

  const rawTopLimit = Number(merged.topCommentsLimit);
  if (!Number.isFinite(rawTopLimit) || rawTopLimit <= 0) {
    merged.topCommentsLimit = 0;
  } else {
    merged.topCommentsLimit = Math.round(
      clampNumber(rawTopLimit, 1, LIMITS.MAX_TOP_COMMENTS_LIMIT, 0)
    );
  }
  merged.alwaysIncludeCreatorAndPinned = merged.alwaysIncludeCreatorAndPinned !== false;
  merged.minOverlayCooldownSec = Math.round(
    clampNumber(merged.minOverlayCooldownSec, LIMITS.MIN_COOLDOWN_SEC, LIMITS.MAX_COOLDOWN_SEC, base.minOverlayCooldownSec)
  );
  merged.applyTopLimitToHeatmapAndRadar = Boolean(merged.applyTopLimitToHeatmapAndRadar);

  // Clean timeline settings normalization & backwards compatibility
  if (raw.timelineStyle === undefined && raw.heatmapEnabled === false) {
    merged.timelineStyle = 'disabled';
  } else if (!TIMELINE_STYLES.includes(merged.timelineStyle)) {
    merged.timelineStyle = merged.heatmapEnabled === false ? 'disabled' : base.timelineStyle;
  }
  merged.hideYoutubeHeatmap = Boolean(merged.hideYoutubeHeatmap);
  merged.timelineUltraClean = Boolean(merged.timelineUltraClean);
  merged.heatmapTooltipEnabled = merged.heatmapTooltipEnabled !== false;
  merged.peakSummaryEnabled = merged.peakSummaryEnabled !== false;
  merged.transcriptInPeakSummary = merged.transcriptInPeakSummary !== false;
  merged.bookmarkMarkersEnabled = merged.bookmarkMarkersEnabled !== false;
  merged.bookmarkMarkerColor =
    typeof merged.bookmarkMarkerColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(merged.bookmarkMarkerColor.trim())
      ? merged.bookmarkMarkerColor.trim()
      : base.bookmarkMarkerColor;
  merged.radarAutoSync = Boolean(merged.radarAutoSync);
  merged.heatmapHeightPx = clampNumber(merged.heatmapHeightPx, 14, 48, base.heatmapHeightPx);
  merged.heatmapOpacity = clampNumber(merged.heatmapOpacity, 15, 100, base.heatmapOpacity);
  merged.markerDensity = clampNumber(merged.markerDensity, 1, 5, base.markerDensity);

  // Screenshot & Editor Mode normalization
  merged.screenshotEnabled = merged.screenshotEnabled !== false;
  merged.screenshotAction = ['copy', 'download', 'copy-and-download'].includes(merged.screenshotAction)
    ? merged.screenshotAction
    : base.screenshotAction;
  merged.screenshotWatermark = Boolean(merged.screenshotWatermark);
  merged.screenshotFormat = merged.screenshotFormat === 'jpeg' ? 'jpeg' : 'png';
  merged.screenshotMode = SCREENSHOT_MODES.includes(merged.screenshotMode)
    ? merged.screenshotMode
    : base.screenshotMode;
  merged.screenshotCardTheme = SCREENSHOT_CARD_THEMES.includes(merged.screenshotCardTheme)
    ? merged.screenshotCardTheme
    : base.screenshotCardTheme;
  merged.screenshotCardShowContext = merged.screenshotCardShowContext !== false;
  merged.screenshotCardScale = Math.round(
    clampNumber(merged.screenshotCardScale, 1, 3, base.screenshotCardScale)
  );

  merged.editorModeEnabled = merged.editorModeEnabled !== false;
  merged.editorTopCount = Math.round(clampNumber(merged.editorTopCount, 5, 50, base.editorTopCount));
  merged.editorFps = [24, 25, 29.97, 30, 60].includes(Number(merged.editorFps))
    ? Number(merged.editorFps)
    : base.editorFps;
  merged.editorPreRollSec = Math.round(clampNumber(merged.editorPreRollSec, 0, 60, base.editorPreRollSec));
  merged.editorPostRollSec = Math.round(clampNumber(merged.editorPostRollSec, 5, 120, base.editorPostRollSec));
  merged.editorSortBy = merged.editorSortBy === 'hype' ? 'hype' : 'chrono';
  merged.editorPeakWindowSec = Math.round(clampNumber(merged.editorPeakWindowSec, 10, 60, base.editorPeakWindowSec));
  merged.editorMinPeakGapSec = Math.round(clampNumber(merged.editorMinPeakGapSec, 15, 300, base.editorMinPeakGapSec));
  merged.editorIncludeIntroChapter = merged.editorIncludeIntroChapter !== false;

  // Live Chat Replay & Hybrid mode normalization (migrate legacy 'stack' -> 'compact-stack')
  merged.sourceMode = SOURCE_MODES.includes(merged.sourceMode) ? merged.sourceMode : base.sourceMode;
  const rawLiveMode = merged.liveChatOverlayMode === 'stack' ? 'compact-stack' : merged.liveChatOverlayMode;
  merged.liveChatOverlayMode = LIVE_CHAT_OVERLAY_MODES.includes(rawLiveMode)
    ? rawLiveMode
    : base.liveChatOverlayMode;
  merged.liveChatMaxPerSec = Math.round(
    clampNumber(
      merged.liveChatMaxPerSec,
      LIMITS.MIN_LIVE_CHAT_PER_SEC,
      LIMITS.MAX_LIVE_CHAT_PER_SEC,
      base.liveChatMaxPerSec
    )
  );

  // Optional emotes normalization (strictly opt-in boolean)
  merged.emotesEnabled = Boolean(merged.emotesEnabled);
  merged.emoteProviders = {
    bttv: merged.emoteProviders?.bttv !== false,
    ffz: merged.emoteProviders?.ffz !== false,
    seventv: merged.emoteProviders?.seventv !== false
  };
  merged.emoteAnimated = merged.emoteAnimated !== false;
  const cleanChannelMap = {};
  if (raw.channelTwitchMap && typeof raw.channelTwitchMap === 'object' && !Array.isArray(raw.channelTwitchMap)) {
    for (const [ytCh, twLogin] of Object.entries(raw.channelTwitchMap)) {
      const k = String(ytCh || '').trim();
      const v = String(twLogin || '').trim().replace(/^@/, '');
      if (k && v) {
        cleanChannelMap[k] = v;
      }
    }
  }
  merged.channelTwitchMap = cleanChannelMap;

  // Sync preset visual tokens if a built-in preset is active and caller didn't override to custom.
  if (merged.themePreset && merged.themePreset !== 'custom' && THEME_PRESETS[merged.themePreset]) {
    Object.assign(merged, THEME_PRESETS[merged.themePreset]);
  }

  return merged;
}

/**
 * Reads from chrome.storage.sync first, falling back to chrome.storage.local on error.
 * @returns {Promise<Record<string, unknown> | null>}
 */
async function readRawFromStorage() {
  if (hasStorageArea('sync')) {
    try {
      const syncResult = await storageGet('sync', STORAGE_KEY);
      if (syncResult && syncResult[STORAGE_KEY]) {
        return syncResult[STORAGE_KEY];
      }
    } catch (err) {
      logger.warn('storage', 'storage.sync.get failed, falling back to local:', err);
    }
  }

  if (hasStorageArea('local')) {
    try {
      const localResult = await storageGet('local', STORAGE_KEY);
      if (localResult && localResult[STORAGE_KEY]) {
        return localResult[STORAGE_KEY];
      }
    } catch (err) {
      logger.warn('storage', 'storage.local.get failed:', err);
    }
  }

  return null;
}

/**
 * Writes settings object to sync and local storage (local acts as reliable mirror/fallback).
 * @param {typeof DEFAULT_SETTINGS} settings
 * @returns {Promise<void>}
 */
async function writeRawToStorage(settings) {
  const payload = { [STORAGE_KEY]: settings };

  if (hasStorageArea('local')) {
    try {
      await storageSet('local', payload);
    } catch (err) {
      logger.warn('storage', 'storage.local.set failed:', err);
    }
  }

  if (hasStorageArea('sync')) {
    try {
      await storageSet('sync', payload);
    } catch (err) {
      logger.warn('storage', 'storage.sync.set failed, data kept in local:', err);
    }
  }
}

/**
 * Loads current user settings merged with defaults.
 * @returns {Promise<typeof DEFAULT_SETTINGS>}
 */
export async function getSettings() {
  const raw = await readRawFromStorage();
  const settings = mergeWithDefaults(raw);
  logger.setDebugMode(settings.debugMode);
  return settings;
}

/**
 * Updates settings partially and persists them.
 * @param {Partial<typeof DEFAULT_SETTINGS>} partial
 * @returns {Promise<typeof DEFAULT_SETTINGS>}
 */
export async function saveSettings(partial) {
  const current = await getSettings();
  const nextRaw = {
    ...current,
    ...partial,
    customPosition: {
      ...current.customPosition,
      ...(partial.customPosition || {})
    },
    shortcuts: {
      ...current.shortcuts,
      ...(partial.shortcuts || {})
    }
  };

  if (partial.themePreset && partial.themePreset !== 'custom' && THEME_PRESETS[partial.themePreset]) {
    Object.assign(nextRaw, THEME_PRESETS[partial.themePreset]);
  }

  const normalized = mergeWithDefaults(nextRaw);
  logger.setDebugMode(normalized.debugMode);
  await writeRawToStorage(normalized);
  return normalized;
}

/**
 * Restores all settings to DEFAULT_SETTINGS.
 * @returns {Promise<typeof DEFAULT_SETTINGS>}
 */
export async function resetSettings() {
  const defaults = cloneDefaults();
  logger.setDebugMode(defaults.debugMode);
  await writeRawToStorage(defaults);
  return defaults;
}

/**
 * Subscribes to external settings changes across tabs/popup/options.
 * @param {(settings: typeof DEFAULT_SETTINGS) => void} callback
 * @returns {() => void} Unsubscribe function.
 */
export function onSettingsChanged(callback) {
  const listener = (changes, areaName) => {
    if (areaName !== 'sync' && areaName !== 'local') return;
    if (!changes[STORAGE_KEY]) return;
    const nextSettings = mergeWithDefaults(changes[STORAGE_KEY].newValue);
    logger.setDebugMode(nextSettings.debugMode);
    callback(nextSettings);
  };

  return addStorageListener(listener);
}
