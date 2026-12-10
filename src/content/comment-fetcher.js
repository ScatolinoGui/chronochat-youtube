/**
 * First-party YouTube InnerTube comment fetcher for ChronoChat for YouTube.
 *
 * - Communicates with page-bridge.js (MAIN world) to read ytcfg/ytInitialData and run /youtubei/v1/next.
 * - Supports unlimited or configurable pagination (200..5000 or Unlimited), plus resume from continuationToken.
 * - Supports modern commentEntityPayload mutations, classic commentRenderer, and optional reply threads.
 * - Protects against HTTP 429 / transient network failures with inter-page throttling and exponential backoff (2s, 4s, 8s).
 * - Persists collected comments + continuationToken in IndexedDB (24h TTL, bounded LRU cleanup) + in-memory LRU.
 */

import { getExtensionUrl } from '../shared/browser-compat.js';
import { BRIDGE_CHANNEL, LIMITS, logger } from '../shared/defaults.js';
import { isAllowedInlineAssetUrl } from '../shared/emote-manager.js';
import {
  extractTimestampsFromText,
  sanitizeHttpsUrl,
  sanitizePlainText
} from '../shared/timestamp-parser.js';

const BRIDGE_TIMEOUT_MS = 18000;
const RATE_LIMIT_THRESHOLD = 400;
const INTER_REQUEST_DELAY_MS = 180;
const BACKOFF_DELAYS_MS = [2000, 4000, 8000];
const REPLY_CONCURRENCY = 2;
const IDB_SAVE_INTERVAL_PAGES = 5;

const IDB_NAME = 'chronochat_comment_cache';
const IDB_VERSION = 1;
const IDB_STORE = 'videos';
const IDB_CACHE_SCHEMA_VERSION = 2;

/**
 * In-memory LRU cache keyed by `${videoId}:${sortOrder}`.
 */
const videoCache = new Map();

/** @type {Promise<IDBDatabase | null> | null} */
let idbOpenPromise = null;

function nextRequestId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `cc_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Sleeps for `ms` milliseconds, rejecting immediately with AbortError if `signal` aborts.
 * @param {number} ms
 * @param {AbortSignal} [signal]
 * @returns {Promise<void>}
 */
function abortableSleep(ms, signal) {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  if (ms <= 0) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timerId);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timerId = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Parses compact/localized YouTube like, reply, and total comment counters into integers.
 * Examples: "1,2 mil" -> 1200, "1.5K" -> 1500, "2,3 mi" -> 2300000, "9.432" -> 9432.
 * @param {unknown} raw
 * @returns {number}
 */
export function parseCompactCount(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.max(0, Math.floor(raw));
  }
  if (typeof raw !== 'string') return 0;

  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return 0;

  const match = cleaned.match(/([\d.,]+)\s*(mil|mi|bi|k|m|b)?/i);
  if (!match) return 0;

  let numStr = match[1];
  const suffix = (match[2] || '').toLowerCase();

  if (suffix) {
    numStr = numStr.replace(',', '.');
  } else {
    numStr = numStr.replace(/[.,\s]/g, '');
  }

  const base = Number.parseFloat(numStr);
  if (!Number.isFinite(base)) return 0;

  let multiplier = 1;
  if (suffix === 'k' || suffix === 'mil') multiplier = 1_000;
  else if (suffix === 'm' || suffix === 'mi') multiplier = 1_000_000;
  else if (suffix === 'b' || suffix === 'bi') multiplier = 1_000_000_000;

  return Math.max(0, Math.round(base * multiplier));
}

function openCacheDb() {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (idbOpenPromise) return idbOpenPromise;

  idbOpenPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          const store = db.createObjectStore(IDB_STORE, { keyPath: 'cacheKey' });
          store.createIndex('updatedAt', 'updatedAt', { unique: false });
          store.createIndex('videoId', 'videoId', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        logger.warn('idb', 'Failed to open IndexedDB cache:', req.error);
        resolve(null);
      };
    } catch (err) {
      logger.warn('idb', 'IndexedDB unavailable:', err);
      resolve(null);
    }
  });

  return idbOpenPromise;
}

async function readIdbCache(cacheKey) {
  const db = await openCacheDb();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(cacheKey);
      req.onsuccess = () => {
        try {
          const record = req.result;
          if (!record) {
            resolve(null);
            return;
          }
          const age = Date.now() - (record.updatedAt || 0);
          if (
            age > LIMITS.IDB_TTL_MS ||
            (record.schemaVersion || 1) < IDB_CACHE_SCHEMA_VERSION
          ) {
            store.delete(cacheKey);
            resolve(null);
            return;
          }
          resolve(record);
        } catch {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function writeIdbCache(record) {
  const db = await openCacheDb();
  if (!db) return;

  await new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      store.put({
        ...record,
        updatedAt: Date.now()
      });

      // Enforce max stored video count by evicting oldest entries.
      const countReq = store.count();
      countReq.onsuccess = () => {
        try {
          const excess = (countReq.result || 0) - LIMITS.IDB_MAX_VIDEOS;
          if (excess <= 0) return;
          const idx = store.index('updatedAt');
          let removed = 0;
          idx.openCursor().onsuccess = (ev) => {
            try {
              const cursor = ev.target.result;
              if (cursor && removed < excess) {
                cursor.delete();
                removed += 1;
                cursor.continue();
              }
            } catch {
              // Ignore cleanup cursor errors.
            }
          };
        } catch {
          // Ignore cleanup count errors.
        }
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function clearIdbCache(videoId) {
  const db = await openCacheDb();
  if (!db) return;

  await new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      if (!videoId) {
        store.clear();
      } else {
        const idx = store.index('videoId');
        const range = IDBKeyRange.only(videoId);
        idx.openCursor(range).onsuccess = (ev) => {
          try {
            const cursor = ev.target.result;
            if (cursor) {
              cursor.delete();
              cursor.continue();
            }
          } catch {
            resolve();
          }
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export function callPageBridge(action, payload = {}, signal, timeoutMs = BRIDGE_TIMEOUT_MS) {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }

  return new Promise((resolve, reject) => {
    const requestId = nextRequestId();
    let settled = false;
    let timerId = null;

    const cleanup = () => {
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
      window.removeEventListener('message', onMessage);
      signal?.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      window.postMessage(
        {
          channel: BRIDGE_CHANNEL,
          direction: 'to-page',
          requestId: nextRequestId(),
          action: 'ABORT_REQUEST',
          payload: { targetRequestId: requestId }
        },
        window.location.origin
      );
      reject(new DOMException('Aborted', 'AbortError'));
    };

    const onMessage = (event) => {
      if (event.source !== window) return;
      if (event.origin !== window.location.origin) return;

      const msg = event.data;
      if (
        !msg ||
        msg.channel !== BRIDGE_CHANNEL ||
        msg.direction !== 'to-content' ||
        msg.requestId !== requestId
      ) {
        return;
      }

      if (settled) return;
      settled = true;
      cleanup();

      if (msg.ok) {
        resolve(msg.data);
      } else {
        const err = new Error(msg.error?.message || 'Page bridge error');
        err.name = msg.error?.name || 'Error';
        if (msg.error?.status != null) {
          err.status = msg.error.status;
        }
        reject(err);
      }
    };

    window.addEventListener('message', onMessage);
    signal?.addEventListener('abort', onAbort, { once: true });

    timerId = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      const err = new Error(`Bridge timeout for action ${action}`);
      err.name = 'TimeoutError';
      reject(err);
    }, timeoutMs);

    window.postMessage(
      {
        channel: BRIDGE_CHANNEL,
        direction: 'to-page',
        requestId,
        action,
        payload
      },
      window.location.origin
    );
  });
}

export async function ensureBridgeReady(signal) {
  try {
    await callPageBridge('PING', {}, signal, 250);
    return;
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
  }

  await new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const script = document.createElement('script');
    script.src = getExtensionUrl('src/content/page-bridge.js');
    script.async = false;
    script.onload = () => {
      script.remove();
      resolve();
    };
    script.onerror = () => {
      script.remove();
      reject(new Error('Failed to inject page-bridge.js'));
    };
    (document.head || document.documentElement).appendChild(script);
  });

  await callPageBridge('PING', {}, signal);
}

function isRetryableError(err) {
  if (!err || err.name === 'AbortError') return false;
  if (err.status === 429 || (err.status >= 500 && err.status < 600)) return true;
  const msg = String(err.message || '').toLowerCase();
  return (
    err.name === 'TimeoutError' ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('http 429') ||
    msg.includes('http 5')
  );
}

/**
 * Calls INNERTUBE_NEXT with exponential backoff (2s, 4s, 8s) on HTTP 429 or transient errors.
 * @param {Record<string, unknown>} payload
 * @param {AbortSignal} [signal]
 * @param {(waitSec: number, attempt: number) => void} [onRetry]
 */
async function callInnerTubeNextWithRetry(payload, signal, onRetry) {
  let attempt = 0;
  while (true) {
    try {
      return await callPageBridge('INNERTUBE_NEXT', payload, signal);
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) {
        throw err;
      }
      if (!isRetryableError(err) || attempt >= BACKOFF_DELAYS_MS.length) {
        throw err;
      }
      const delayMs = BACKOFF_DELAYS_MS[attempt];
      attempt += 1;
      const waitSec = Math.round(delayMs / 1000);
      logger.warn('fetcher', `Transient/429 error (${err.message}); backing off ${waitSec}s (retry ${attempt}/${BACKOFF_DELAYS_MS.length}).`);
      onRetry?.(waitSec, attempt);
      await abortableSleep(delayMs, signal);
    }
  }
}

function readYouTubeText(textObj) {
  if (!textObj) return '';
  if (typeof textObj === 'string') return textObj;
  if (typeof textObj.simpleText === 'string') return textObj.simpleText;
  if (typeof textObj.content === 'string') return textObj.content;
  if (Array.isArray(textObj.runs)) {
    return textObj.runs
      .map((run) => {
        if (typeof run?.text === 'string' && run.text.length > 0) return run.text;
        if (run?.emoji) {
          return run.emoji.shortcuts?.[0] || run.emoji.emojiId || '';
        }
        return '';
      })
      .join('');
  }
  return '';
}

/**
 * Extracts structured runs and shortcut->CDN map from classic commentRenderer contentText.runs.
 * @param {any} contentText
 * @returns {{ text: string, runs: Array<any>, youtubeEmojis: Record<string, string> }}
 */
export function extractClassicContentRuns(contentText) {
  const rawRuns = Array.isArray(contentText?.runs) ? contentText.runs : null;
  if (!rawRuns) {
    return {
      text: sanitizePlainText(readYouTubeText(contentText)),
      runs: [],
      youtubeEmojis: {}
    };
  }

  const runs = [];
  const textParts = [];
  const youtubeEmojis = {};

  for (const run of rawRuns) {
    if (!run || typeof run !== 'object') continue;
    if (run.emoji) {
      const shortcut = sanitizePlainText(
        run.emoji.shortcuts?.[0] || run.emoji.emojiId || run.text || ''
      );
      const thumbs = run.emoji.image?.thumbnails;
      const rawUrl = Array.isArray(thumbs) && thumbs.length > 0
        ? thumbs[thumbs.length - 1]?.url || thumbs[0]?.url
        : '';
      const safeUrl = isAllowedInlineAssetUrl(rawUrl);

      if (shortcut) {
        textParts.push(shortcut);
      }
      if (shortcut && safeUrl) {
        youtubeEmojis[shortcut] = safeUrl;
        runs.push({ type: 'emoji', text: shortcut, label: shortcut, url: safeUrl });
      } else if (shortcut) {
        runs.push({ type: 'text', text: shortcut });
      }
      continue;
    }

    if (typeof run.text === 'string' && run.text.length > 0) {
      const clean = run.text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
      if (clean) {
        textParts.push(clean);
        runs.push({ type: 'text', text: clean });
      }
    }
  }

  return {
    text: sanitizePlainText(textParts.join('')),
    runs,
    youtubeEmojis
  };
}

/**
 * Extracts structured runs and shortcut->CDN map from modern commentEntityPayload.properties.content.
 * Handles attachmentRuns / commandRuns image sources even when emojis are glued without spaces.
 * @param {any} contentProp
 * @returns {{ text: string, runs: Array<any>, youtubeEmojis: Record<string, string> }}
 */
export function extractModernContentRuns(contentProp) {
  const rawContent = typeof contentProp?.content === 'string' ? contentProp.content : '';
  const cleanText = sanitizePlainText(rawContent);
  if (!rawContent) {
    return { text: cleanText, runs: [], youtubeEmojis: {} };
  }

  const attachmentRuns = Array.isArray(contentProp?.attachmentRuns) ? contentProp.attachmentRuns : [];
  const commandRuns = Array.isArray(contentProp?.commandRuns) ? contentProp.commandRuns : [];
  const youtubeEmojis = {};
  const spans = [];

  const collectImageUrl = (node) => {
    const sources =
      node?.element?.type?.imageType?.image?.sources ||
      node?.image?.sources ||
      node?.emoji?.image?.thumbnails ||
      null;
    if (!Array.isArray(sources) || sources.length === 0) return null;
    for (let i = sources.length - 1; i >= 0; i -= 1) {
      const safe = isAllowedInlineAssetUrl(sources[i]?.url);
      if (safe) return safe;
    }
    return null;
  };

  const codepoints = Array.from(rawContent);

  for (const candidateRun of [...attachmentRuns, ...commandRuns]) {
    if (!candidateRun || typeof candidateRun !== 'object') continue;
    const url = collectImageUrl(candidateRun);
    if (!url) continue;

    const start = Number(candidateRun.startIndex);
    const len = Number(candidateRun.length);
    let shortcut = '';
    let utf16Start = -1;
    let utf16End = -1;

    if (Number.isFinite(start) && Number.isFinite(len) && start >= 0 && len > 0) {
      const utf16Slice = rawContent.slice(start, start + len);
      const cpSlice = codepoints.slice(start, start + len).join('');
      if (utf16Slice && (utf16Slice.startsWith(':') || !cpSlice.startsWith(':'))) {
        shortcut = utf16Slice.trim();
        utf16Start = start;
        utf16End = start + len;
      } else if (cpSlice) {
        shortcut = cpSlice.trim();
      }
    }

    if (!shortcut) {
      shortcut = sanitizePlainText(
        candidateRun.emoji?.shortcuts?.[0] ||
          candidateRun.element?.properties?.accessibilityLabel ||
          ''
      );
    }

    if (shortcut) {
      youtubeEmojis[shortcut] = url;
      if (utf16Start >= 0 && utf16End > utf16Start) {
        spans.push({ start: utf16Start, end: utf16End, shortcut, url });
      }
    }
  }

  if (spans.length === 0) {
    return {
      text: cleanText,
      runs: cleanText ? [{ type: 'text', text: cleanText }] : [],
      youtubeEmojis
    };
  }

  spans.sort((a, b) => a.start - b.start || a.end - b.end);
  const runs = [];
  let cursor = 0;
  for (const sp of spans) {
    if (sp.start < cursor) continue;
    if (sp.start > cursor) {
      runs.push({ type: 'text', text: rawContent.slice(cursor, sp.start) });
    }
    runs.push({ type: 'emoji', text: sp.shortcut, label: sp.shortcut, url: sp.url });
    cursor = sp.end;
  }
  if (cursor < rawContent.length) {
    runs.push({ type: 'text', text: rawContent.slice(cursor) });
  }

  return {
    text: cleanText,
    runs,
    youtubeEmojis
  };
}

function extractCommentInitFromNextJson(data) {
  const result = {
    defaultToken: null,
    sortTokens: { top: null, newest: null },
    commentsDisabled: false,
    youtubeTotalText: null
  };

  if (!data || typeof data !== 'object') return result;

  const panels = Array.isArray(data.engagementPanels) ? data.engagementPanels : [];
  for (const panel of panels) {
    const renderer = panel?.engagementPanelSectionListRenderer;
    const panelId = renderer?.panelIdentifier || renderer?.targetId || '';
    if (!panelId.includes('comments-section')) continue;

    const headerRenderer = renderer?.header?.engagementPanelTitleHeaderRenderer;
    const infoText = readYouTubeText(headerRenderer?.contextualInfo).trim();
    if (infoText) {
      result.youtubeTotalText = infoText;
    }

    const subItems = headerRenderer?.menu?.sortFilterSubMenuRenderer?.subMenuItems;
    if (Array.isArray(subItems)) {
      if (subItems[0]) {
        result.sortTokens.top =
          subItems[0]?.serviceEndpoint?.continuationCommand?.token ||
          subItems[0]?.continuation?.reloadContinuationData?.continuation ||
          null;
      }
      if (subItems[1]) {
        result.sortTokens.newest =
          subItems[1]?.serviceEndpoint?.continuationCommand?.token ||
          subItems[1]?.continuation?.reloadContinuationData?.continuation ||
          null;
      }
    }

    const sectionContents = renderer?.content?.sectionListRenderer?.contents || [];
    for (const sec of sectionContents) {
      const itemSec = sec?.itemSectionRenderer;
      if (!itemSec) continue;
      for (const item of itemSec.contents || []) {
        const token = item?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
        if (token && !result.defaultToken) result.defaultToken = token;
        if (item?.messageRenderer) result.commentsDisabled = true;
      }
    }
  }

  const primaryContents = data?.contents?.twoColumnWatchNextResults?.results?.results?.contents || [];
  for (const block of primaryContents) {
    const itemSec = block?.itemSectionRenderer;
    if (!itemSec) continue;
    const isCommentSection =
      itemSec.sectionIdentifier === 'comment-item-section' ||
      itemSec.targetId === 'comments-section';
    if (!isCommentSection) continue;

    for (const item of itemSec.contents || []) {
      const token = item?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
      if (token && !result.defaultToken) result.defaultToken = token;
      if (item?.messageRenderer) result.commentsDisabled = true;
    }
  }

  return result;
}

/**
 * Walks a YouTube command/endpoint subtree (bounded depth) to find performCommentActionEndpoint.action.
 * @param {any} node
 * @param {number} [depth]
 * @returns {string | null}
 */
export function findPerformActionToken(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 8) return null;
  if (typeof node.performCommentActionEndpoint?.action === 'string') {
    return node.performCommentActionEndpoint.action;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findPerformActionToken(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  const priorityKeys = [
    'innertubeCommand',
    'onTap',
    'commandExecutorCommand',
    'serialCommand',
    'parallelCommand',
    'commands',
    'buttonViewModel',
    'serviceEndpoint',
    'command'
  ];
  for (const key of priorityKeys) {
    if (node[key] !== undefined) {
      const found = findPerformActionToken(node[key], depth + 1);
      if (found) return found;
    }
  }
  for (const [key, val] of Object.entries(node)) {
    if (priorityKeys.includes(key) || key === 'performCommentActionEndpoint') continue;
    if (val && typeof val === 'object') {
      const found = findPerformActionToken(val, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function findToggleLikeViewModel(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 7) return null;
  if (node.toggleButtonViewModel && (node.toggleButtonViewModel.defaultButtonViewModel || node.toggleButtonViewModel.toggledButtonViewModel)) {
    return node.toggleButtonViewModel;
  }
  if (node.defaultButtonViewModel || node.toggledButtonViewModel) {
    return node;
  }
  const keys = ['likeButton', 'likeButtonViewModel', 'engagementToolbarViewModel', 'toggleButtonViewModel'];
  for (const key of keys) {
    if (node[key] && typeof node[key] === 'object') {
      const found = findToggleLikeViewModel(node[key], depth + 1);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Extracts initial liked state and like/unlike action tokens from classic or modern YouTube comment payloads.
 */
export function extractCommentLikeData({
  cr = null,
  vm = null,
  cep = null,
  toolbarState = null,
  commentSurface = null,
  toolbarSurface = null
} = {}) {
  if (cr) {
    const likeToggle = cr.actionButtons?.commentActionButtonsRenderer?.likeButton?.toggleButtonRenderer;
    return {
      isLiked: Boolean(likeToggle?.isToggled),
      likeAction: findPerformActionToken(likeToggle?.defaultServiceEndpoint) || null,
      unlikeAction: findPerformActionToken(likeToggle?.toggledServiceEndpoint) || null
    };
  }

  const isLiked = toolbarState?.likeState === 'TOOLBAR_LIKE_STATE_LIKED';
  let likeAction = null;
  let unlikeAction = null;

  const containers = [
    toolbarSurface,
    commentSurface,
    cep?.toolbar,
    cep,
    vm?.engagementToolbar,
    vm
  ];
  for (const box of containers) {
    if (!box || typeof box !== 'object') continue;
    if (!likeAction && box.likeCommand) {
      likeAction = findPerformActionToken(box.likeCommand);
    }
    if (!likeAction && box.prepareLikeCommand) {
      likeAction = findPerformActionToken(box.prepareLikeCommand);
    }
    if (!unlikeAction && box.unlikeCommand) {
      unlikeAction = findPerformActionToken(box.unlikeCommand);
    }
    if (!unlikeAction && box.prepareUnlikeCommand) {
      unlikeAction = findPerformActionToken(box.prepareUnlikeCommand);
    }
    if (!likeAction && typeof box.likeAction === 'string') {
      likeAction = box.likeAction;
    }
    if (!unlikeAction && typeof box.unlikeAction === 'string') {
      unlikeAction = box.unlikeAction;
    }
    if (!likeAction || !unlikeAction) {
      const toggleVm = findToggleLikeViewModel(box);
      if (toggleVm) {
        if (!likeAction) likeAction = findPerformActionToken(toggleVm.defaultButtonViewModel);
        if (!unlikeAction) unlikeAction = findPerformActionToken(toggleVm.toggledButtonViewModel);
      }
    }
  }

  return {
    isLiked,
    likeAction: likeAction || null,
    unlikeAction: unlikeAction || null
  };
}

function parseClassicCommentRenderer(cr, { threadPinned = false, isReply = false, parentCommentId = null } = {}) {
  if (!cr || typeof cr !== 'object') return null;

  const id = cr.commentId ? String(cr.commentId) : null;
  const contentParsed = extractClassicContentRuns(cr.contentText);
  const text = contentParsed.text;
  if (!id || !text) return null;

  const author = sanitizePlainText(readYouTubeText(cr.authorText)) || 'Anonymous';
  const authorChannelId = cr.authorEndpoint?.browseEndpoint?.browseId || null;

  const thumbnails = cr.authorThumbnail?.thumbnails;
  const rawAvatar = Array.isArray(thumbnails) && thumbnails.length > 0
    ? thumbnails[thumbnails.length - 1]?.url || thumbnails[0]?.url
    : null;

  const likesFormatted = sanitizePlainText(
    readYouTubeText(cr.voteCount) || (cr.likeCount != null ? String(cr.likeCount) : '0')
  ) || '0';
  const likes = cr.likeCount != null
    ? parseCompactCount(cr.likeCount)
    : parseCompactCount(likesFormatted);

  const isPinned = Boolean(threadPinned || cr.pinnedCommentBadge);
  const isCreatorHearted = Boolean(
    cr.actionButtons?.commentActionButtonsRenderer?.creatorHeart?.creatorHeartRenderer?.isHearted
  );
  const replyCount = parseCompactCount(cr.replyCount ?? 0);
  const likeData = extractCommentLikeData({ cr });

  return {
    id,
    author,
    authorChannelId,
    avatarUrl: sanitizeHttpsUrl(rawAvatar),
    text,
    runs: contentParsed.runs,
    youtubeEmojis: Object.keys(contentParsed.youtubeEmojis).length > 0 ? contentParsed.youtubeEmojis : null,
    likes,
    likesFormatted,
    isLiked: likeData.isLiked,
    likeAction: likeData.likeAction,
    unlikeAction: likeData.unlikeAction,
    isPinned,
    isCreatorHearted,
    replyCount,
    isReply,
    parentCommentId
  };
}

function parseModernCommentViewModel(
  vm,
  commentEntitiesByKey,
  commentEntitiesById,
  toolbarStateByKey,
  surfaceByKey,
  { threadPinned = false, isReply = false, parentCommentId = null } = {}
) {
  if (!vm || typeof vm !== 'object') return null;
  const cep =
    (vm.commentKey && commentEntitiesByKey.get(vm.commentKey)) ||
    (vm.commentId && commentEntitiesById.get(vm.commentId)) ||
    null;

  if (!cep) return null;

  const id = String(cep.properties?.commentId || vm.commentId || vm.commentKey || '');
  const contentParsed = extractModernContentRuns(cep.properties?.content);
  const text = contentParsed.text;
  if (!id || !text) return null;

  const author = sanitizePlainText(
    cep.author?.displayName || cep.author?.handle || cep.author?.channelTitle || 'Anonymous'
  );
  const authorChannelId = cep.author?.channelId || null;
  const avatarUrl = sanitizeHttpsUrl(cep.author?.avatarThumbnailUrl);

  const toolbar = cep.toolbar || {};
  const toolbarState = vm.toolbarStateKey ? toolbarStateByKey.get(vm.toolbarStateKey) : null;
  const commentSurface = vm.commentSurfaceKey ? surfaceByKey.get(vm.commentSurfaceKey) : null;
  const toolbarSurface = vm.toolbarSurfaceKey ? surfaceByKey.get(vm.toolbarSurfaceKey) : null;

  const likesRaw = toolbar.likeCountNotliked || toolbar.likeCountLiked || '0';
  const likesFormatted = sanitizePlainText(likesRaw) || '0';
  const likes = parseCompactCount(likesFormatted);

  const replyRaw = toolbar.replyCount || '0';
  const replyCount = parseCompactCount(replyRaw);

  const isPinned = Boolean(threadPinned || vm.pinnedText);
  const isCreatorHearted = Boolean(
    toolbarState?.heartState === 'TOOLBAR_HEART_STATE_HEARTED' ||
      cep.properties?.creatorHeart?.isHearted
  );
  const likeData = extractCommentLikeData({
    vm,
    cep,
    toolbarState,
    commentSurface,
    toolbarSurface
  });

  return {
    id,
    author,
    authorChannelId,
    avatarUrl,
    text,
    runs: contentParsed.runs,
    youtubeEmojis: Object.keys(contentParsed.youtubeEmojis).length > 0 ? contentParsed.youtubeEmojis : null,
    likes,
    likesFormatted,
    isLiked: likeData.isLiked,
    likeAction: likeData.likeAction,
    unlikeAction: likeData.unlikeAction,
    isPinned,
    isCreatorHearted,
    replyCount,
    isReply,
    parentCommentId
  };
}

/**
 * Extracts a continuation token from a continuationItemRenderer.
 * @param {any} item
 * @returns {string | null}
 */
function extractContinuationToken(item) {
  const cir = item?.continuationItemRenderer;
  if (!cir) return null;
  return (
    cir?.continuationEndpoint?.continuationCommand?.token ||
    cir?.button?.buttonRenderer?.command?.continuationCommand?.token ||
    null
  );
}

/**
 * Parses top-level comments, direct replies, reply tokens, next page token, and YouTube header total count.
 * @param {any} json
 * @param {{ isReplyBatch?: boolean, parentCommentId?: string | null }} [opts]
 */
export function parseContinuationResponse(json, { isReplyBatch = false, parentCommentId = null } = {}) {
  const comments = [];
  const replyTokens = [];
  let nextToken = null;
  let youtubeTotalText = null;

  const commentEntitiesByKey = new Map();
  const commentEntitiesById = new Map();
  const toolbarStateByKey = new Map();
  const surfaceByKey = new Map();

  const mutations = json?.frameworkUpdates?.entityBatchUpdate?.mutations;
  if (Array.isArray(mutations)) {
    for (const mut of mutations) {
      const entityKey = mut?.entityKey;
      const payload = mut?.payload;
      if (!payload) continue;

      if (payload.commentEntityPayload) {
        const cep = payload.commentEntityPayload;
        const key = cep.key || entityKey;
        const cid = cep.properties?.commentId;
        if (key) commentEntitiesByKey.set(key, cep);
        if (cid) commentEntitiesById.set(cid, cep);
      } else if (payload.engagementToolbarStateEntityPayload) {
        const statePayload = payload.engagementToolbarStateEntityPayload;
        const key = statePayload.key || entityKey;
        if (key) toolbarStateByKey.set(key, statePayload);
      } else if (payload.commentSurfaceEntityPayload) {
        const surf = payload.commentSurfaceEntityPayload;
        const key = surf.key || entityKey;
        if (key) surfaceByKey.set(key, surf);
      } else if (payload.engagementToolbarSurfaceEntityPayload) {
        const surf = payload.engagementToolbarSurfaceEntityPayload;
        const key = surf.key || entityKey;
        if (key) surfaceByKey.set(key, surf);
      }
    }
  }

  const endpoints = Array.isArray(json?.onResponseReceivedEndpoints)
    ? json.onResponseReceivedEndpoints
    : [];

  const allItems = [];
  for (const ep of endpoints) {
    const reloadItems = ep?.reloadContinuationItemsCommand?.continuationItems;
    const appendItems = ep?.appendContinuationItemsAction?.continuationItems;
    if (Array.isArray(reloadItems)) allItems.push(...reloadItems);
    if (Array.isArray(appendItems)) allItems.push(...appendItems);
  }

  for (const item of allItems) {
    if (item?.commentsHeaderRenderer) {
      const header = item.commentsHeaderRenderer;
      const countTxt = readYouTubeText(header.countText || header.commentsCount).trim();
      if (countTxt) youtubeTotalText = countTxt;
      continue;
    }

    if (item?.continuationItemRenderer) {
      const token = extractContinuationToken(item);
      if (token) nextToken = token;
      continue;
    }

    // Reply batches often emit direct commentViewModel or commentRenderer without commentThreadRenderer.
    if (item?.commentViewModel) {
      const parsed = parseModernCommentViewModel(
        item.commentViewModel?.commentViewModel || item.commentViewModel,
        commentEntitiesByKey,
        commentEntitiesById,
        toolbarStateByKey,
        surfaceByKey,
        { isReply: isReplyBatch, parentCommentId }
      );
      if (parsed) comments.push(parsed);
      continue;
    }

    if (item?.commentRenderer) {
      const parsed = parseClassicCommentRenderer(item.commentRenderer, {
        isReply: isReplyBatch,
        parentCommentId
      });
      if (parsed) comments.push(parsed);
      continue;
    }

    const thread = item?.commentThreadRenderer;
    if (!thread) continue;

    const threadPinned = thread.renderingPriority === 'RENDERING_PRIORITY_PINNED_COMMENT';
    let parsedTop = null;

    if (thread.comment?.commentRenderer) {
      parsedTop = parseClassicCommentRenderer(thread.comment.commentRenderer, { threadPinned });
    } else if (thread.commentViewModel) {
      parsedTop = parseModernCommentViewModel(
        thread.commentViewModel?.commentViewModel || thread.commentViewModel,
        commentEntitiesByKey,
        commentEntitiesById,
        toolbarStateByKey,
        surfaceByKey,
        { threadPinned }
      );
    }

    if (parsedTop) {
      comments.push(parsedTop);

      // Extract reply continuation token if thread has replies (do not rely solely on parsed replyCount).
      const replyContents = thread.replies?.commentRepliesRenderer?.contents;
      if (Array.isArray(replyContents) && replyContents.length > 0) {
        for (const repItem of replyContents) {
          const repToken = extractContinuationToken(repItem);
          if (repToken) {
            replyTokens.push({ parentId: parsedTop.id, token: repToken });
            break;
          }
        }
      }
    }
  }

  return { comments, nextToken, replyTokens, youtubeTotalText };
}

function buildTimestampEntries(comments, videoDuration) {
  const entries = [];

  for (const comment of comments) {
    const timestamps = extractTimestampsFromText(comment.text, videoDuration);
    if (timestamps.length === 0) continue;

    for (const ts of timestamps) {
      entries.push({
        id: `${comment.id}@${ts.timestampSec}`,
        commentId: comment.id,
        author: comment.author,
        authorChannelId: comment.authorChannelId,
        avatarUrl: comment.avatarUrl,
        text: ts.contextText,
        lineText: ts.lineText,
        fullText: comment.text,
        runs: Array.isArray(comment.runs) && comment.runs.length > 0 ? comment.runs : null,
        youtubeEmojis: comment.youtubeEmojis || null,
        timestampSec: ts.timestampSec,
        timestampFormatted: ts.timestampFormatted,
        likes: comment.likes,
        likesFormatted: comment.likesFormatted,
        isLiked: Boolean(comment.isLiked),
        likeAction: comment.likeAction || null,
        unlikeAction: comment.unlikeAction || null,
        isPinned: comment.isPinned,
        isCreatorHearted: comment.isCreatorHearted,
        replyCount: comment.replyCount,
        isReply: Boolean(comment.isReply)
      });
    }
  }

  return entries;
}

function scrapeRenderedDomComments(videoDuration) {
  const threads = document.querySelectorAll('ytd-comment-thread-renderer');
  const comments = [];
  let index = 0;

  for (const thread of threads) {
    index += 1;
    const textEl = thread.querySelector('#content-text');
    const text = sanitizePlainText(textEl?.textContent || '');
    if (!text) continue;
    const youtubeEmojis = {};
    if (textEl) {
      for (const imgEl of textEl.querySelectorAll('img[alt]')) {
        const alt = sanitizePlainText(imgEl.getAttribute('alt') || '');
        const safeUrl = isAllowedInlineAssetUrl(imgEl.getAttribute('src') || '');
        if (alt && safeUrl) {
          youtubeEmojis[alt] = safeUrl;
        }
      }
    }

    const authorEl = thread.querySelector('#author-text');
    const author = sanitizePlainText(authorEl?.textContent || '') || 'Anonymous';
    const avatarEl = thread.querySelector('#author-thumbnail img');
    const avatarUrl = sanitizeHttpsUrl(avatarEl?.getAttribute('src'));
    const likesEl = thread.querySelector('#vote-count-middle');
    const likesFormatted = sanitizePlainText(likesEl?.textContent || '0') || '0';
    const likes = parseCompactCount(likesFormatted);
    const isPinned = Boolean(thread.querySelector('#pinned-comment-badge'));
    const isCreatorHearted = Boolean(thread.querySelector('#creator-heart-button[hearted], ytd-creator-heart-renderer'));

    comments.push({
      id: `dom_${index}_${author.slice(0, 12)}`,
      author,
      authorChannelId: null,
      avatarUrl,
      text,
      youtubeEmojis: Object.keys(youtubeEmojis).length > 0 ? youtubeEmojis : null,
      likes,
      likesFormatted,
      isPinned,
      isCreatorHearted,
      replyCount: 0,
      isReply: false
    });
  }

  return {
    fetchedComments: comments.length,
    entries: buildTimestampEntries(comments, videoDuration)
  };
}

function setMemoryCacheEntry(key, value) {
  if (videoCache.has(key)) {
    videoCache.delete(key);
  }
  videoCache.set(key, value);

  while (videoCache.size > LIMITS.CACHE_MAX_VIDEOS) {
    const oldestKey = videoCache.keys().next().value;
    videoCache.delete(oldestKey);
  }
}

async function loadCachedSession(cacheKey) {
  if (videoCache.has(cacheKey)) {
    const mem = videoCache.get(cacheKey);
    if (Date.now() - (mem.updatedAt || 0) <= LIMITS.IDB_TTL_MS) {
      setMemoryCacheEntry(cacheKey, mem);
      return mem;
    }
    videoCache.delete(cacheKey);
  }

  const idbRecord = await readIdbCache(cacheKey);
  if (idbRecord) {
    setMemoryCacheEntry(cacheKey, idbRecord);
    return idbRecord;
  }
  return null;
}

async function persistSession(record) {
  const compact = {
    schemaVersion: IDB_CACHE_SCHEMA_VERSION,
    cacheKey: record.cacheKey,
    videoId: record.videoId,
    sortOrder: record.sortOrder,
    includeReplies: Boolean(record.includeReplies),
    rawComments: record.rawComments,
    continuationToken: record.continuationToken || null,
    replyQueue: Array.isArray(record.replyQueue) ? record.replyQueue : [],
    exhausted: Boolean(record.exhausted),
    youtubeTotalCount: record.youtubeTotalCount ?? null,
    youtubeTotalText: record.youtubeTotalText ?? null,
    commentsDisabled: Boolean(record.commentsDisabled),
    updatedAt: Date.now()
  };
  setMemoryCacheEntry(compact.cacheKey, compact);
  await writeIdbCache(compact);
  return compact;
}

/**
 * Clears both in-memory and IndexedDB cache (all sort orders for videoId, or everything).
 * @param {string} [videoId]
 */
export async function clearCommentCache(videoId) {
  if (!videoId) {
    videoCache.clear();
  } else {
    for (const key of Array.from(videoCache.keys())) {
      if (key.startsWith(`${videoId}:`)) {
        videoCache.delete(key);
      }
    }
  }
  await clearIdbCache(videoId);
}

/**
 * Counts active cached videos in IndexedDB (expired entries ignored).
 * @returns {Promise<{ count: number }>}
 */
export async function getIdbCacheStats() {
  const db = await openCacheDb();
  if (!db) return { count: 0 };

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const videoIds = new Set();
      const now = Date.now();
      const req = store.openCursor();

      req.onsuccess = (ev) => {
        try {
          const cursor = ev.target.result;
          if (!cursor) return;
          const val = cursor.value;
          if (
            val &&
            (val.schemaVersion || 1) >= IDB_CACHE_SCHEMA_VERSION &&
            now - (val.updatedAt || 0) <= LIMITS.IDB_TTL_MS &&
            val.videoId
          ) {
            videoIds.add(val.videoId);
          }
          cursor.continue();
        } catch {
          resolve({ count: 0 });
        }
      };
      req.onerror = () => resolve({ count: 0 });
      tx.oncomplete = () => resolve({ count: videoIds.size });
      tx.onerror = () => resolve({ count: 0 });
      tx.onabort = () => resolve({ count: 0 });
    } catch {
      resolve({ count: 0 });
    }
  });
}

/**
 * Normalizes maxCommentsToFetch: 0 => Infinity (Unlimited).
 * @param {number} limit
 * @returns {number}
 */
function normalizeTargetLimit(limit) {
  const num = Number(limit);
  if (num === 0 || num === Infinity) return Infinity;
  if (!Number.isFinite(num) || num < 0) return 400;
  return Math.max(100, Math.floor(num));
}

/**
 * Drains replyQueue with bounded low concurrency (REPLY_CONCURRENCY = 2).
 */
async function fetchPendingReplies({
  record,
  seenCommentIds,
  ytcfg,
  videoDuration,
  targetTotalComments,
  signal,
  onBatch,
  onRetry
}) {
  if (!record.replyQueue || record.replyQueue.length === 0) return;

  const worker = async () => {
    while (
      record.replyQueue.length > 0 &&
      record.rawComments.length < targetTotalComments &&
      !signal?.aborted
    ) {
      const task = record.replyQueue.shift();
      if (!task?.token) continue;

      if (record.rawComments.length >= RATE_LIMIT_THRESHOLD) {
        await abortableSleep(INTER_REQUEST_DELAY_MS, signal);
      }

      const json = await callInnerTubeNextWithRetry(
        {
          continuation: task.token,
          apiKey: ytcfg?.apiKey,
          context: ytcfg?.context,
          clientName: ytcfg?.clientName,
          clientVersion: ytcfg?.clientVersion,
          visitorData: ytcfg?.visitorData
        },
        signal,
        onRetry
      );

      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

      const parsed = parseContinuationResponse(json, {
        isReplyBatch: true,
        parentCommentId: task.parentId
      });

      const uniqueReplies = [];
      for (const reply of parsed.comments) {
        if (record.rawComments.length >= targetTotalComments) break;
        if (seenCommentIds.has(reply.id)) continue;
        seenCommentIds.add(reply.id);
        record.rawComments.push(reply);
        uniqueReplies.push(reply);
      }

      if (parsed.nextToken) {
        record.replyQueue.push({ parentId: task.parentId, token: parsed.nextToken });
      }

      if (uniqueReplies.length > 0) {
        const newEntries = buildTimestampEntries(uniqueReplies, videoDuration);
        onBatch(newEntries);
      }
    }
  };

  const workers = Array.from({ length: REPLY_CONCURRENCY }, () => worker());
  await Promise.all(workers);
}

/**
 * Runs or resumes InnerTube comment pagination starting from an existing session record.
 */
async function runPaginationLoop({
  record,
  ytcfg,
  videoDuration,
  targetTotalComments,
  includeReplies,
  signal,
  onProgress
}) {
  const seenCommentIds = new Set(record.rawComments.map((c) => c.id));
  const seenTokens = new Set();
  const allEntries = buildTimestampEntries(record.rawComments, videoDuration);
  let pageCount = 0;

  const emitProgress = (phase, newEntries = [], extra = {}) => {
    onProgress?.({
      phase,
      videoId: record.videoId,
      fetchedComments: record.rawComments.length,
      timestampEntriesCount: allEntries.length,
      maxComments: targetTotalComments,
      hasMore: Boolean(record.continuationToken || (includeReplies && record.replyQueue.length > 0)),
      youtubeTotalCount: record.youtubeTotalCount,
      youtubeTotalText: record.youtubeTotalText,
      newEntries,
      fromCache: false,
      ...extra
    });
  };

  const onRetry = (waitSec) => {
    emitProgress('retrying', [], { waitSec });
  };

  try {
    // Phase 1: Paginate top-level comment pages until targetTotalComments or end of stream.
    while (
      record.continuationToken &&
      record.rawComments.length < targetTotalComments &&
      !signal?.aborted
    ) {
      if (seenTokens.has(record.continuationToken)) {
        logger.warn('fetcher', 'Duplicate continuation token encountered; stopping pagination.');
        record.continuationToken = null;
        break;
      }
      seenTokens.add(record.continuationToken);
      pageCount += 1;

      if (record.rawComments.length >= RATE_LIMIT_THRESHOLD) {
        await abortableSleep(INTER_REQUEST_DELAY_MS, signal);
      }

      const pageJson = await callInnerTubeNextWithRetry(
        {
          continuation: record.continuationToken,
          apiKey: ytcfg?.apiKey,
          context: ytcfg?.context,
          clientName: ytcfg?.clientName,
          clientVersion: ytcfg?.clientVersion,
          visitorData: ytcfg?.visitorData
        },
        signal,
        onRetry
      );

      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      const parsed = parseContinuationResponse(pageJson);

      if (!record.youtubeTotalText && parsed.youtubeTotalText) {
        record.youtubeTotalText = parsed.youtubeTotalText;
        record.youtubeTotalCount = parseCompactCount(parsed.youtubeTotalText);
      }

      const uniqueNewComments = [];
      for (const comment of parsed.comments) {
        if (seenCommentIds.has(comment.id)) continue;
        seenCommentIds.add(comment.id);
        record.rawComments.push(comment);
        uniqueNewComments.push(comment);
      }

      if (includeReplies && parsed.replyTokens.length > 0) {
        record.replyQueue.push(...parsed.replyTokens);
      }

      const newEntries = buildTimestampEntries(uniqueNewComments, videoDuration);
      allEntries.push(...newEntries);

      record.continuationToken = parsed.nextToken;

      emitProgress('loading', newEntries);

      if (pageCount % IDB_SAVE_INTERVAL_PAGES === 0) {
        await persistSession(record);
      }

      if (uniqueNewComments.length === 0 && !parsed.nextToken) {
        break;
      }
    }

    // Phase 2: Optional low-concurrency reply expansion if enabled.
    if (
      includeReplies &&
      record.replyQueue.length > 0 &&
      record.rawComments.length < targetTotalComments &&
      !signal?.aborted
    ) {
      await fetchPendingReplies({
        record,
        seenCommentIds,
        ytcfg,
        videoDuration,
        targetTotalComments,
        signal,
        onBatch: (newEntries) => {
          allEntries.push(...newEntries);
          emitProgress('loading', newEntries);
        },
        onRetry
      });
    }

    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    record.exhausted = !record.continuationToken && (!includeReplies || record.replyQueue.length === 0);
    await persistSession(record);

    allEntries.sort((a, b) => a.timestampSec - b.timestampSec || b.likes - a.likes);
    emitProgress('ready', []);

    return {
      videoId: record.videoId,
      fetchedComments: record.rawComments.length,
      entries: allEntries,
      commentsDisabled: false,
      fromCache: false,
      usedFallback: false,
      hasMore: !record.exhausted,
      youtubeTotalCount: record.youtubeTotalCount,
      youtubeTotalText: record.youtubeTotalText
    };
  } catch (err) {
    // Save whatever progress and continuationToken we already have before propagating AbortError or failure.
    record.exhausted = !record.continuationToken && (!includeReplies || record.replyQueue.length === 0);
    await persistSession(record).catch(() => {});
    throw err;
  }
}

/**
 * Fetches initial comments (or restores from IndexedDB/memory cache and resumes if target is higher).
 */
export async function fetchTimestampedComments({
  videoId,
  videoDuration = null,
  maxCommentsToFetch = 400,
  sortOrder = 'top',
  includeReplies = false,
  forceReload = false,
  signal,
  onProgress
}) {
  if (!videoId) {
    throw new Error('videoId is required');
  }

  const targetTotalComments = normalizeTargetLimit(maxCommentsToFetch);
  const cacheKey = `${videoId}:${sortOrder}`;

  if (!forceReload) {
    const cached = await loadCachedSession(cacheKey);
    if (cached && (cached.commentsDisabled || cached.rawComments?.length > 0)) {
      const existingEntries = buildTimestampEntries(cached.rawComments || [], videoDuration);
      existingEntries.sort((a, b) => a.timestampSec - b.timestampSec || b.likes - a.likes);

      // If cached already satisfies target limit (or is exhausted) AND includeReplies matches, instant hit!
      const satisfiesTarget =
        cached.exhausted ||
        (Number.isFinite(targetTotalComments) && cached.rawComments.length >= targetTotalComments);
      const repliesSatisfied = !includeReplies || cached.includeReplies;

      if (cached.commentsDisabled || (satisfiesTarget && repliesSatisfied)) {
        const hasMore = Boolean(cached.continuationToken || (includeReplies && cached.replyQueue?.length > 0));
        logger.debug('fetcher', `Persistent cache hit for ${videoId}: ${cached.rawComments.length} comments, ${existingEntries.length} timestamps (hasMore=${hasMore}).`);

        onProgress?.({
          phase: cached.commentsDisabled ? 'disabled' : 'ready',
          videoId,
          fetchedComments: cached.rawComments.length,
          timestampEntriesCount: existingEntries.length,
          maxComments: targetTotalComments,
          hasMore,
          youtubeTotalCount: cached.youtubeTotalCount ?? null,
          youtubeTotalText: cached.youtubeTotalText ?? null,
          newEntries: existingEntries,
          fromCache: true
        });

        return {
          videoId,
          fetchedComments: cached.rawComments.length,
          entries: existingEntries,
          commentsDisabled: Boolean(cached.commentsDisabled),
          fromCache: true,
          usedFallback: false,
          hasMore,
          youtubeTotalCount: cached.youtubeTotalCount ?? null,
          youtubeTotalText: cached.youtubeTotalText ?? null
        };
      }

      // Partial cache hit: immediately emit cached entries to UI, then resume from continuationToken!
      if (cached.continuationToken && repliesSatisfied) {
        onProgress?.({
          phase: 'loading',
          videoId,
          fetchedComments: cached.rawComments.length,
          timestampEntriesCount: existingEntries.length,
          maxComments: targetTotalComments,
          hasMore: true,
          youtubeTotalCount: cached.youtubeTotalCount ?? null,
          youtubeTotalText: cached.youtubeTotalText ?? null,
          newEntries: existingEntries,
          fromCache: true
        });

        await ensureBridgeReady(signal);
        const pageCtx = await callPageBridge('GET_PAGE_CONTEXT', { videoId }, signal);
        return await runPaginationLoop({
          record: { ...cached, includeReplies },
          ytcfg: pageCtx?.ytcfg,
          videoDuration,
          targetTotalComments,
          includeReplies,
          signal,
          onProgress
        });
      }
    }
  }

  onProgress?.({
    phase: 'init',
    videoId,
    fetchedComments: 0,
    timestampEntriesCount: 0,
    maxComments: targetTotalComments,
    hasMore: false,
    youtubeTotalCount: null,
    youtubeTotalText: null,
    newEntries: [],
    fromCache: false
  });

  try {
    await ensureBridgeReady(signal);

    const pageCtx = await callPageBridge('GET_PAGE_CONTEXT', { videoId }, signal);
    const ytcfg = pageCtx?.ytcfg;
    let commentInit = pageCtx?.commentInit || {
      defaultToken: null,
      sortTokens: { top: null, newest: null },
      commentsDisabled: false,
      youtubeTotalText: null
    };

    let continuationToken =
      commentInit.sortTokens?.[sortOrder] ||
      (sortOrder === 'top' ? commentInit.defaultToken : null);

    if (!continuationToken && !commentInit.commentsDisabled) {
      logger.debug('fetcher', `Requesting fresh /next metadata for videoId=${videoId} (sort=${sortOrder})`);
      const nextWatchJson = await callInnerTubeNextWithRetry(
        {
          videoId,
          apiKey: ytcfg?.apiKey,
          context: ytcfg?.context,
          clientName: ytcfg?.clientName,
          clientVersion: ytcfg?.clientVersion,
          visitorData: ytcfg?.visitorData
        },
        signal,
        (waitSec) => {
          onProgress?.({
            phase: 'retrying',
            videoId,
            fetchedComments: 0,
            timestampEntriesCount: 0,
            maxComments: targetTotalComments,
            hasMore: false,
            waitSec,
            newEntries: [],
            fromCache: false
          });
        }
      );
      commentInit = extractCommentInitFromNextJson(nextWatchJson);
      continuationToken = commentInit.sortTokens?.[sortOrder] || commentInit.defaultToken;
    }

    const ytTotalText = commentInit.youtubeTotalText || null;
    const ytTotalCount = ytTotalText ? parseCompactCount(ytTotalText) : null;

    if (!continuationToken && (commentInit.commentsDisabled || document.querySelector('ytd-comments ytd-message-renderer'))) {
      const disabledRecord = {
        cacheKey,
        videoId,
        sortOrder,
        includeReplies,
        rawComments: [],
        continuationToken: null,
        replyQueue: [],
        exhausted: true,
        youtubeTotalCount: 0,
        youtubeTotalText: '0',
        commentsDisabled: true
      };
      await persistSession(disabledRecord);

      onProgress?.({
        phase: 'disabled',
        videoId,
        fetchedComments: 0,
        timestampEntriesCount: 0,
        maxComments: targetTotalComments,
        hasMore: false,
        youtubeTotalCount: 0,
        youtubeTotalText: '0',
        newEntries: [],
        fromCache: false
      });

      return {
        videoId,
        fetchedComments: 0,
        entries: [],
        commentsDisabled: true,
        fromCache: false,
        usedFallback: false,
        hasMore: false,
        youtubeTotalCount: 0,
        youtubeTotalText: '0'
      };
    }

    if (!continuationToken) {
      // YouTube returned valid /next metadata for the video without a comments continuation token
      // (typical when comments are disabled or unavailable on Made-for-Kids / restricted videos).
      const disabledRecord = {
        cacheKey,
        videoId,
        sortOrder,
        includeReplies,
        rawComments: [],
        continuationToken: null,
        replyQueue: [],
        exhausted: true,
        youtubeTotalCount: 0,
        youtubeTotalText: '0',
        commentsDisabled: true
      };
      await persistSession(disabledRecord);

      onProgress?.({
        phase: 'disabled',
        videoId,
        fetchedComments: 0,
        timestampEntriesCount: 0,
        maxComments: targetTotalComments,
        hasMore: false,
        youtubeTotalCount: 0,
        youtubeTotalText: '0',
        newEntries: [],
        fromCache: false
      });

      return {
        videoId,
        fetchedComments: 0,
        entries: [],
        commentsDisabled: true,
        fromCache: false,
        usedFallback: false,
        hasMore: false,
        youtubeTotalCount: 0,
        youtubeTotalText: '0'
      };
    }

    const record = {
      cacheKey,
      videoId,
      sortOrder,
      includeReplies,
      rawComments: [],
      continuationToken,
      replyQueue: [],
      exhausted: false,
      youtubeTotalCount: ytTotalCount,
      youtubeTotalText: ytTotalText,
      commentsDisabled: false
    };

    return await runPaginationLoop({
      record,
      ytcfg,
      videoDuration,
      targetTotalComments,
      includeReplies,
      signal,
      onProgress
    });
  } catch (err) {
    if (err?.name === 'AbortError' || signal?.aborted) {
      throw err;
    }

    logger.warn('fetcher', 'InnerTube fetch failed, attempting safe DOM fallback:', err?.message || err);

    const fallback = scrapeRenderedDomComments(videoDuration);
    if (fallback.entries.length > 0) {
      fallback.entries.sort((a, b) => a.timestampSec - b.timestampSec);
      onProgress?.({
        phase: 'fallback',
        videoId,
        fetchedComments: fallback.fetchedComments,
        timestampEntriesCount: fallback.entries.length,
        maxComments: targetTotalComments,
        hasMore: false,
        newEntries: fallback.entries,
        fromCache: false
      });
      return {
        videoId,
        fetchedComments: fallback.fetchedComments,
        entries: fallback.entries,
        commentsDisabled: false,
        fromCache: false,
        usedFallback: true,
        hasMore: false,
        youtubeTotalCount: null,
        youtubeTotalText: null
      };
    }

    onProgress?.({
      phase: 'error',
      videoId,
      fetchedComments: 0,
      timestampEntriesCount: 0,
      maxComments: targetTotalComments,
      hasMore: false,
      newEntries: [],
      fromCache: false,
      reason: err?.message || 'Unknown error'
    });

    throw err;
  }
}

/**
 * Resumes comment pagination from the saved continuationToken for the active video.
 */
export async function resumeTimestampedComments({
  videoId,
  videoDuration = null,
  extraCount = 500,
  loadAll = false,
  sortOrder = 'top',
  includeReplies = false,
  signal,
  onProgress
}) {
  if (!videoId) {
    throw new Error('videoId is required');
  }

  const cacheKey = `${videoId}:${sortOrder}`;
  const cached = await loadCachedSession(cacheKey);
  if (!cached || (!cached.continuationToken && (!includeReplies || !cached.replyQueue?.length))) {
    const entries = buildTimestampEntries(cached?.rawComments || [], videoDuration);
    entries.sort((a, b) => a.timestampSec - b.timestampSec || b.likes - a.likes);
    return {
      videoId,
      fetchedComments: cached?.rawComments?.length || 0,
      entries,
      commentsDisabled: Boolean(cached?.commentsDisabled),
      fromCache: true,
      usedFallback: false,
      hasMore: false,
      youtubeTotalCount: cached?.youtubeTotalCount ?? null,
      youtubeTotalText: cached?.youtubeTotalText ?? null
    };
  }

  const targetTotalComments = loadAll
    ? Infinity
    : cached.rawComments.length + Math.max(100, Number(extraCount) || 500);

  await ensureBridgeReady(signal);
  const pageCtx = await callPageBridge('GET_PAGE_CONTEXT', { videoId }, signal);

  return await runPaginationLoop({
    record: { ...cached, includeReplies },
    ytcfg: pageCtx?.ytcfg,
    videoDuration,
    targetTotalComments,
    includeReplies,
    signal,
    onProgress
  });
}

/**
 * Reads cached continuation state for status reporting without starting a network call.
 */
export async function getCachedSessionStatus(videoId, sortOrder = 'top', includeReplies = false) {
  if (!videoId) return null;
  const cached = await loadCachedSession(`${videoId}:${sortOrder}`);
  if (!cached) return null;
  return {
    fetchedComments: cached.rawComments?.length || 0,
    hasMore: Boolean(cached.continuationToken || (includeReplies && cached.replyQueue?.length > 0)),
    youtubeTotalCount: cached.youtubeTotalCount ?? null,
    youtubeTotalText: cached.youtubeTotalText ?? null
  };
}

/**
 * Executes a first-party comment action (like/unlike) via the MAIN-world bridge using SAPISIDHASH.
 * @param {string} actionToken
 * @param {{ signal?: AbortSignal }} [opts]
 * @returns {Promise<{ ok: boolean, errorCode?: string, status?: number }>}
 */
export async function performCommentAction(actionToken, { signal } = {}) {
  if (!actionToken) {
    return { ok: false, errorCode: 'ACTION_UNAVAILABLE' };
  }
  await ensureBridgeReady(signal);
  return await callPageBridge('PERFORM_COMMENT_ACTION', { action: actionToken }, signal);
}

/**
 * Refreshes like/unlike tokens for a comment via bounded authenticated /youtubei/v1/next pages.
 * @param {string} videoId
 * @param {string} commentId
 * @param {string} [sortOrder]
 * @param {{ signal?: AbortSignal }} [opts]
 * @returns {Promise<{ isLiked: boolean, likeAction: string | null, unlikeAction: string | null } | null>}
 */
export async function refreshCommentLikeTokens(videoId, commentId, sortOrder = 'top', { signal } = {}) {
  if (!videoId || !commentId || String(commentId).startsWith('dom_')) return null;

  await ensureBridgeReady(signal);
  const pageCtx = await callPageBridge('GET_PAGE_CONTEXT', { videoId }, signal);
  const ytcfg = pageCtx?.ytcfg;
  if (!ytcfg) return null;

  let token =
    pageCtx?.commentInit?.sortTokens?.[sortOrder] ||
    (sortOrder === 'top' ? pageCtx?.commentInit?.defaultToken : null);

  if (!token) {
    const nextMeta = await callInnerTubeNextWithRetry(
      {
        videoId,
        apiKey: ytcfg.apiKey,
        context: ytcfg.context,
        clientName: ytcfg.clientName,
        clientVersion: ytcfg.clientVersion,
        visitorData: ytcfg.visitorData
      },
      signal
    );
    const parsedInit = extractCommentInitFromNextJson(nextMeta);
    token = parsedInit.sortTokens?.[sortOrder] || parsedInit.defaultToken;
  }

  for (let page = 0; page < 4 && token && !signal?.aborted; page += 1) {
    const pageJson = await callInnerTubeNextWithRetry(
      {
        continuation: token,
        apiKey: ytcfg.apiKey,
        context: ytcfg.context,
        clientName: ytcfg.clientName,
        clientVersion: ytcfg.clientVersion,
        visitorData: ytcfg.visitorData
      },
      signal
    );
    const parsed = parseContinuationResponse(pageJson);
    const match = parsed.comments.find((c) => c.id === commentId);
    if (match && (match.likeAction || match.unlikeAction)) {
      return {
        isLiked: Boolean(match.isLiked),
        likeAction: match.likeAction || null,
        unlikeAction: match.unlikeAction || null
      };
    }
    token = parsed.nextToken;
  }

  return null;
}

/**
 * Keeps in-memory cached raw comments synced after an optimistic/confirmed like toggle.
 * @param {string} videoId
 * @param {string} commentId
 * @param {{ isLiked: boolean, likes: number, likesFormatted: string }} state
 */
export function updateCachedCommentLikeState(videoId, commentId, state) {
  if (!videoId || !commentId) return;
  for (const [key, record] of videoCache.entries()) {
    if (!key.startsWith(`${videoId}:`) || !Array.isArray(record?.rawComments)) continue;
    for (const c of record.rawComments) {
      if (c.id === commentId) {
        c.isLiked = Boolean(state.isLiked);
        c.likes = state.likes;
        c.likesFormatted = state.likesFormatted;
      }
    }
  }
}
