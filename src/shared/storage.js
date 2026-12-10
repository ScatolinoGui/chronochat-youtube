/**
 * Storage wrapper for ChronoChat for YouTube.
 * Uses chrome.storage.sync with transparent fallback to chrome.storage.local,
 * deep-merges against DEFAULT_SETTINGS, and supports reactive change listeners.
 */

import {
  DEFAULT_SETTINGS,
  LIMITS,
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
  merged.heatmapHeightPx = clampNumber(merged.heatmapHeightPx, 14, 48, base.heatmapHeightPx);
  merged.heatmapOpacity = clampNumber(merged.heatmapOpacity, 15, 100, base.heatmapOpacity);
  merged.markerDensity = clampNumber(merged.markerDensity, 1, 5, base.markerDensity);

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
  if (typeof chrome === 'undefined' || !chrome.storage) {
    return null;
  }

  if (chrome.storage.sync) {
    try {
      const syncResult = await chrome.storage.sync.get(STORAGE_KEY);
      if (syncResult && syncResult[STORAGE_KEY]) {
        return syncResult[STORAGE_KEY];
      }
    } catch (err) {
      logger.warn('storage', 'chrome.storage.sync.get failed, falling back to local:', err);
    }
  }

  if (chrome.storage.local) {
    try {
      const localResult = await chrome.storage.local.get(STORAGE_KEY);
      if (localResult && localResult[STORAGE_KEY]) {
        return localResult[STORAGE_KEY];
      }
    } catch (err) {
      logger.warn('storage', 'chrome.storage.local.get failed:', err);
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
  if (typeof chrome === 'undefined' || !chrome.storage) {
    return;
  }

  const payload = { [STORAGE_KEY]: settings };

  if (chrome.storage.local) {
    try {
      await chrome.storage.local.set(payload);
    } catch (err) {
      logger.warn('storage', 'chrome.storage.local.set failed:', err);
    }
  }

  if (chrome.storage.sync) {
    try {
      await chrome.storage.sync.set(payload);
    } catch (err) {
      logger.warn('storage', 'chrome.storage.sync.set failed, data kept in local:', err);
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
  if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) {
    return () => {};
  }

  const listener = (changes, areaName) => {
    if (areaName !== 'sync' && areaName !== 'local') return;
    if (!changes[STORAGE_KEY]) return;
    const nextSettings = mergeWithDefaults(changes[STORAGE_KEY].newValue);
    logger.setDebugMode(nextSettings.debugMode);
    callback(nextSettings);
  };

  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}
