/**
 * Default configuration, theme presets, limits, and shared logger for ChronoChat for YouTube.
 */

export const EXTENSION_ID = 'chronochat';
export const BRIDGE_CHANNEL = 'chronochat-bridge';

export const COMMENT_FETCH_LIMIT_OPTIONS = Object.freeze([200, 400, 1000, 2000, 5000, 0]);

export const LIMITS = Object.freeze({
  MIN_COMMENTS_TO_FETCH: 0, // 0 = Unlimited (All)
  MAX_COMMENTS_TO_FETCH: 100000,
  MIN_TIME_OFFSET_SEC: -5,
  MAX_TIME_OFFSET_SEC: 5,
  MIN_DURATION_SEC: 2,
  MAX_DURATION_SEC: 20,
  MIN_FONT_SIZE: 10,
  MAX_FONT_SIZE: 28,
  MIN_SIMULTANEOUS: 1,
  MAX_SIMULTANEOUS: 10,
  MIN_COMMENT_CHARS: 0,
  MAX_COMMENT_CHARS: 30,
  MIN_COOLDOWN_SEC: 0,
  MAX_COOLDOWN_SEC: 120,
  MAX_TOP_COMMENTS_LIMIT: 10000,
  MIN_LIVE_CHAT_PER_SEC: 1,
  MAX_LIVE_CHAT_PER_SEC: 10,
  CACHE_MAX_VIDEOS: 15,
  IDB_MAX_VIDEOS: 25,
  IDB_TTL_MS: 24 * 60 * 60 * 1000
});

export const DISPLAY_MODES = Object.freeze(['pill', 'stack', 'danmaku', 'spotlight']);

export const POSITION_PRESETS = Object.freeze([
  'top-left',
  'top-center',
  'top-right',
  'middle-left',
  'middle-center',
  'middle-right',
  'bottom-left',
  'bottom-center',
  'bottom-right',
  'custom'
]);

export const ANIMATION_TYPES = Object.freeze(['fade', 'slide-up', 'slide-side', 'pop', 'none']);
export const PRIORITY_MODES = Object.freeze(['top-likes', 'chronological', 'random']);
export const CLICK_ACTIONS = Object.freeze(['scroll-to-comment', 'expand', 'none']);
export const SORT_ORDERS = Object.freeze(['top', 'newest']);
export const TIMELINE_STYLES = Object.freeze(['curve-only', 'markers-only', 'full', 'disabled']);
export const SCREENSHOT_MODES = Object.freeze(['video-frame', 'card-only']);
export const SCREENSHOT_CARD_THEMES = Object.freeze(['dark', 'light', 'transparent']);
export const SOURCE_MODES = Object.freeze(['comments', 'live-chat', 'hybrid']);
export const LIVE_CHAT_OVERLAY_MODES = Object.freeze(['unified', 'compact-stack', 'danmaku']);

export const FONT_PRESETS = Object.freeze({
  system: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  sans: 'Inter, "YouTube Sans", Roboto, Arial, sans-serif',
  mono: '"JetBrains Mono", "Fira Code", Consolas, monospace',
  serif: 'Georgia, "Palatino Linotype", "Book Antiqua", serif',
  fun: '"Comic Sans MS", "Trebuchet MS", cursive, sans-serif'
});

/**
 * Curated theme presets applied when themePreset !== 'custom'.
 */
export const THEME_PRESETS = Object.freeze({
  glass: Object.freeze({
    bgColor: '#0f121d',
    bgOpacity: 0.72,
    backdropBlur: 14,
    textColor: '#f8fafc',
    accentColor: '#ff3b5c',
    borderColor: 'rgba(255, 255, 255, 0.16)',
    borderWidth: 1,
    borderRadius: 14,
    shadowIntensity: 0.45,
    fontFamily: 'Inter, "YouTube Sans", Roboto, system-ui, -apple-system, sans-serif'
  }),
  'youtube-native': Object.freeze({
    bgColor: '#0f0f0f',
    bgOpacity: 0.9,
    backdropBlur: 6,
    textColor: '#f1f1f1',
    accentColor: '#ff0000',
    borderColor: 'rgba(255, 255, 255, 0.12)',
    borderWidth: 1,
    borderRadius: 12,
    shadowIntensity: 0.35,
    fontFamily: '"YouTube Sans", Roboto, Arial, sans-serif'
  }),
  'cyber-neon': Object.freeze({
    bgColor: '#090a16',
    bgOpacity: 0.84,
    backdropBlur: 10,
    textColor: '#e2f1ff',
    accentColor: '#00f5d4',
    borderColor: 'rgba(0, 245, 212, 0.55)',
    borderWidth: 1.5,
    borderRadius: 10,
    shadowIntensity: 0.7,
    fontFamily: '"JetBrains Mono", "Fira Code", Consolas, monospace'
  }),
  minimal: Object.freeze({
    bgColor: '#121212',
    bgOpacity: 0.58,
    backdropBlur: 4,
    textColor: '#ffffff',
    accentColor: '#38bdf8',
    borderColor: 'rgba(255, 255, 255, 0.08)',
    borderWidth: 0,
    borderRadius: 8,
    shadowIntensity: 0.2,
    fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, sans-serif'
  }),
  'rpg-parchment': Object.freeze({
    bgColor: '#2a1f16',
    bgOpacity: 0.92,
    backdropBlur: 4,
    textColor: '#f6ebd8',
    accentColor: '#eab308',
    borderColor: 'rgba(234, 179, 8, 0.45)',
    borderWidth: 2,
    borderRadius: 8,
    shadowIntensity: 0.55,
    fontFamily: 'Georgia, "Palatino Linotype", "Book Antiqua", serif'
  }),
  'high-contrast': Object.freeze({
    bgColor: '#000000',
    bgOpacity: 0.96,
    backdropBlur: 0,
    textColor: '#ffffff',
    accentColor: '#facc15',
    borderColor: '#ffffff',
    borderWidth: 2,
    borderRadius: 6,
    shadowIntensity: 0.8,
    fontFamily: 'Arial, Helvetica, sans-serif'
  })
});

export const DEFAULT_SETTINGS = Object.freeze({
  // Core state & display mode
  enabled: true,
  displayMode: 'stack', // 'pill' | 'stack' | 'danmaku' | 'spotlight'
  sourceMode: 'comments', // 'comments' | 'live-chat' | 'hybrid'
  liveChatOverlayMode: 'unified', // 'unified' | 'compact-stack' | 'danmaku' (used in hybrid mode)
  liveChatMaxPerSec: 3, // 1..10 messages per second sampling cap

  // Optional third-party emote packs (opt-in only, disabled by default)
  emotesEnabled: false,
  emoteProviders: {
    bttv: true,
    ffz: true,
    seventv: true
  },
  emoteAnimated: true,
  channelTwitchMap: {},

  // Positioning
  positionPreset: 'bottom-left',
  customPosition: {
    xPercent: 4,
    yPercent: 76
  },

  // Theme & full visual customization
  themePreset: 'glass', // 'glass' | 'youtube-native' | 'cyber-neon' | 'minimal' | 'rpg-parchment' | 'high-contrast' | 'custom'
  bgColor: THEME_PRESETS.glass.bgColor,
  bgOpacity: THEME_PRESETS.glass.bgOpacity,
  backdropBlur: THEME_PRESETS.glass.backdropBlur,
  textColor: THEME_PRESETS.glass.textColor,
  accentColor: THEME_PRESETS.glass.accentColor,
  borderColor: THEME_PRESETS.glass.borderColor,
  borderWidth: THEME_PRESETS.glass.borderWidth,
  borderRadius: THEME_PRESETS.glass.borderRadius,
  shadowIntensity: THEME_PRESETS.glass.shadowIntensity,
  fontFamily: THEME_PRESETS.glass.fontFamily,
  fontSize: 13,
  maxWidth: 360,
  maxLines: 4,

  // Visible card elements
  showAvatar: true,
  showAuthor: true,
  showLikes: true,
  showTimestampBadge: true,
  showCreatorHeart: true,
  showPinnedBadge: true,

  // Animations
  animationType: 'slide-up', // 'fade' | 'slide-up' | 'slide-side' | 'pop' | 'none'
  animationSpeedMs: 240,

  // Behavior & timing
  baseDurationSec: 5.5,
  dynamicReadingTime: true,
  wordsPerSecond: 3.2,
  timeOffsetSec: 0,
  maxSimultaneous: 3,
  priorityMode: 'top-likes', // 'top-likes' | 'chronological' | 'random'
  hideOnControlsHover: true,
  hideOnPause: false,
  hideDuringAds: true,
  hoverToFreeze: true,
  clickAction: 'scroll-to-comment', // 'scroll-to-comment' | 'expand' | 'none'

  // Filters, curation & anti-spoiler
  maxCommentsToFetch: 400, // 200 | 400 | 1000 | 2000 | 5000 | 0 (unlimited)
  sortOrder: 'top', // 'top' | 'newest'
  includeReplies: false, // experimental: fetch reply threads for timestamps
  filterEmptyTimestamps: true,
  minCommentChars: 3, // 0..30 real chars besides timestamp
  filterBookmarkComments: true,
  stripLeadingTimestamp: true,
  topCommentsLimit: 0, // 0 = All, or Top N (e.g. 15, 25, 30, 50, 100, 200)
  alwaysIncludeCreatorAndPinned: true,
  minOverlayCooldownSec: 0, // 0..120 seconds between overlay cards
  applyTopLimitToHeatmapAndRadar: false,
  minLikes: 0,
  minTextLength: 2,
  maxTextLength: 500,
  spoilerBlurEnabled: false,
  spoilerKeywords: [],
  blockedChannels: [],

  // Extras & Clean Timeline
  heatmapEnabled: true,
  heatmapMarkersEnabled: true,
  heatmapColor: '#ff3b5c',
  hideYoutubeHeatmap: true,
  timelineStyle: 'full', // 'curve-only' | 'markers-only' | 'full' | 'disabled'
  timelineUltraClean: false,
  heatmapHeightPx: 24, // 14..48
  heatmapOpacity: 55, // 15..100 (%)
  markerDensity: 3, // 1 (sparse clusters) .. 5 (dense)
  heatmapTooltipEnabled: true,
  peakSummaryEnabled: true,
  transcriptInPeakSummary: true,
  bookmarkMarkersEnabled: true,
  bookmarkMarkerColor: '#22c55e',
  radarButtonEnabled: true,
  radarAutoSync: false,
  quickTimestampBtnEnabled: true,
  hypeSoundEnabled: false,
  hypeSoundVolume: 0.35,
  hypeLikeThreshold: 50,
  screenshotEnabled: true,
  screenshotAction: 'copy', // 'copy' | 'download' | 'copy-and-download'
  screenshotWatermark: false,
  screenshotFormat: 'png', // 'png' | 'jpeg'
  screenshotMode: 'video-frame', // 'video-frame' | 'card-only'
  screenshotCardTheme: 'dark', // 'dark' | 'light' | 'transparent'
  screenshotCardShowContext: true,
  screenshotCardScale: 2,
  editorModeEnabled: true,
  editorTopCount: 20, // 5 | 10 | 15 | 20 | 30 | 50
  editorFps: 30, // 24 | 25 | 29.97 | 30 | 60
  editorPreRollSec: 10,
  editorPostRollSec: 20,
  editorSortBy: 'chrono', // 'chrono' | 'hype'
  editorPeakWindowSec: 25,
  editorMinPeakGapSec: 60,
  editorIncludeIntroChapter: true,

  // Shortcuts
  shortcuts: {
    toggleOverlay: 'Alt+C',
    toggleHeatmap: 'Alt+H',
    toggleRadar: 'Alt+R',
    nextHype: 'Alt+]',
    prevHype: 'Alt+[',
    captureScreenshot: 'Alt+S',
    quickBookmark: 'Alt+B'
  },

  // Localization & observability
  language: 'pt-BR', // 'pt-BR' | 'en'
  debugMode: false
});

/**
 * Returns a deep clone of DEFAULT_SETTINGS so callers never mutate frozen objects.
 * @returns {typeof DEFAULT_SETTINGS}
 */
export function cloneDefaults() {
  return {
    ...DEFAULT_SETTINGS,
    customPosition: { ...DEFAULT_SETTINGS.customPosition },
    emoteProviders: { ...DEFAULT_SETTINGS.emoteProviders },
    channelTwitchMap: { ...DEFAULT_SETTINGS.channelTwitchMap },
    spoilerKeywords: [...DEFAULT_SETTINGS.spoilerKeywords],
    blockedChannels: [...DEFAULT_SETTINGS.blockedChannels],
    shortcuts: { ...DEFAULT_SETTINGS.shortcuts }
  };
}

/**
 * Centralized logger controlled by settings.debugMode.
 * Only logs when debugMode is enabled (except explicit fatal warnings if needed).
 */
class ChronoLogger {
  constructor() {
    this.debugEnabled = false;
  }

  /**
   * @param {boolean} enabled
   */
  setDebugMode(enabled) {
    this.debugEnabled = Boolean(enabled);
  }

  /**
   * @param {string} scope
   * @param  {...unknown} args
   */
  debug(scope, ...args) {
    if (!this.debugEnabled) return;
    console.log(`[ChronoChat:${scope}]`, ...args);
  }

  /**
   * @param {string} scope
   * @param  {...unknown} args
   */
  info(scope, ...args) {
    if (!this.debugEnabled) return;
    console.info(`[ChronoChat:${scope}]`, ...args);
  }

  /**
   * @param {string} scope
   * @param  {...unknown} args
   */
  warn(scope, ...args) {
    if (!this.debugEnabled) return;
    console.warn(`[ChronoChat:${scope}]`, ...args);
  }

  /**
   * @param {string} scope
   * @param  {...unknown} args
   */
  error(scope, ...args) {
    if (!this.debugEnabled) return;
    console.error(`[ChronoChat:${scope}]`, ...args);
  }
}

export const logger = new ChronoLogger();
