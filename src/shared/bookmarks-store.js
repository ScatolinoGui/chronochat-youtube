/**
 * Persistent local storage for private bookmarks and timestamped user notes.
 * Uses a dedicated IndexedDB database (chronochat_user_data) isolated from
 * comment cache cleanup, plus a storage.local mirror for cross-origin access
 * between youtube.com content scripts and the extension options page.
 */

import { hasStorageArea, storageGet, storageSet } from './browser-compat.js';
import { logger } from './defaults.js';
import { formatTimestamp, sanitizePlainText } from './timestamp-parser.js';

export const USER_DATA_DB_NAME = 'chronochat_user_data';
export const USER_DATA_DB_VERSION = 1;
export const BOOKMARKS_STORE_NAME = 'bookmarks';
export const BOOKMARKS_META_STORE = 'meta';
export const BOOKMARKS_MIRROR_KEY = 'chronochat_user_bookmarks_v1';

export const QUICK_BOOKMARK_TAGS = Object.freeze(['estudo', 'teoria', 'clipe', 'rever']);

const MAX_TAGS_PER_ITEM = 12;
const MAX_TAG_LENGTH = 24;
const MAX_TEXT_LENGTH = 2000;
const MAX_AUTHOR_LENGTH = 120;
const MAX_TITLE_LENGTH = 240;

// In-memory fallback used only in non-browser environments without IndexedDB (e.g. unit tests).
const memoryFallbackMap = new Map();
let memoryLastSyncUpdatedAt = 0;

/**
 * Generates a unique bookmark/note identifier.
 * @param {string} videoId
 * @param {number} timestampSec
 * @returns {string}
 */
export function generateBookmarkId(videoId = 'video', timestampSec = 0) {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  const cleanVid = String(videoId || 'video').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16) || 'video';
  const sec = Math.max(0, Math.round(Number(timestampSec) || 0));
  const rand = Math.random().toString(36).slice(2, 10);
  return `${cleanVid}:${sec}:${rand}`;
}

/**
 * Normalizes tags into unique short lowercase tokens (without leading '#').
 * @param {string[] | string} rawTags
 * @returns {string[]}
 */
export function normalizeTags(rawTags) {
  let list = [];
  if (Array.isArray(rawTags)) {
    list = rawTags;
  } else if (typeof rawTags === 'string') {
    list = rawTags.split(/[,;]+/);
  }

  const seen = new Set();
  const normalized = [];

  for (const raw of list) {
    if (raw === null || raw === undefined) continue;
    const cleaned = sanitizePlainText(String(raw))
      .replace(/^#+/, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase()
      .slice(0, MAX_TAG_LENGTH)
      .trim();

    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    normalized.push(cleaned);
    if (normalized.length >= MAX_TAGS_PER_ITEM) break;
  }

  return normalized;
}

/**
 * Validates and normalizes a bookmark or personal note record.
 * @param {object} raw
 * @param {{ existing?: object | null }} [options]
 * @returns {object | null}
 */
export function normalizeBookmarkRecord(raw, options = {}) {
  if (!raw || typeof raw !== 'object') return null;

  const existing = options.existing || null;
  const videoId = sanitizePlainText(String(raw.videoId || existing?.videoId || '')).trim();
  if (!videoId) return null;

  const kind = raw.kind === 'comment' ? 'comment' : 'note';
  const timestampSec = Math.max(
    0,
    Math.round(Number.isFinite(Number(raw.timestampSec)) ? Number(raw.timestampSec) : 0)
  );
  const timestampFormatted = formatTimestamp(timestampSec);

  const rawTextInput = raw.text !== undefined ? raw.text : raw.note;
  const text = sanitizePlainText(String(rawTextInput ?? existing?.text ?? '')).slice(0, MAX_TEXT_LENGTH).trim();
  if (kind === 'comment' && !text) return null;

  const defaultAuthor = kind === 'note' ? 'Minha nota' : 'Anonymous';
  const rawAuthor = sanitizePlainText(String(raw.author || existing?.author || defaultAuthor)).trim();
  const author = (rawAuthor || defaultAuthor).slice(0, MAX_AUTHOR_LENGTH);

  const videoTitle = sanitizePlainText(String(raw.videoTitle ?? existing?.videoTitle ?? ''))
    .slice(0, MAX_TITLE_LENGTH)
    .trim();
  const channelName = sanitizePlainText(String(raw.channelName ?? existing?.channelName ?? ''))
    .slice(0, MAX_AUTHOR_LENGTH)
    .trim();

  const rawCommentId = raw.commentId ?? existing?.commentId ?? null;
  const commentId = rawCommentId ? sanitizePlainText(String(rawCommentId)).trim() || null : null;

  const now = Date.now();
  const createdAt =
    Number.isFinite(Number(raw.createdAt)) && Number(raw.createdAt) > 0
      ? Number(raw.createdAt)
      : Number.isFinite(Number(existing?.createdAt)) && Number(existing?.createdAt) > 0
        ? Number(existing.createdAt)
        : now;
  const updatedAt =
    Number.isFinite(Number(raw.updatedAt)) && Number(raw.updatedAt) > 0
      ? Number(raw.updatedAt)
      : now;

  const id = sanitizePlainText(String(raw.id || existing?.id || '')).trim() || generateBookmarkId(videoId, timestampSec);
  const tags = normalizeTags(raw.tags ?? existing?.tags ?? []);

  return {
    id,
    videoId,
    videoTitle,
    channelName,
    kind,
    timestampSec,
    timestampFormatted,
    text,
    author,
    commentId,
    tags,
    createdAt,
    updatedAt
  };
}

function hasIndexedDb() {
  return typeof globalThis.indexedDB !== 'undefined' && typeof globalThis.indexedDB.open === 'function';
}

function openUserDataDb() {
  return new Promise((resolve) => {
    if (!hasIndexedDb()) {
      resolve(null);
      return;
    }

    try {
      const req = globalThis.indexedDB.open(USER_DATA_DB_NAME, USER_DATA_DB_VERSION);
      req.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(BOOKMARKS_STORE_NAME)) {
          const store = db.createObjectStore(BOOKMARKS_STORE_NAME, { keyPath: 'id' });
          store.createIndex('by_video', 'videoId', { unique: false });
          store.createIndex('by_updated', 'updatedAt', { unique: false });
        }
        if (!db.objectStoreNames.contains(BOOKMARKS_META_STORE)) {
          db.createObjectStore(BOOKMARKS_META_STORE, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGetAllBookmarks() {
  const db = await openUserDataDb();
  if (!db) {
    return Array.from(memoryFallbackMap.values());
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(BOOKMARKS_STORE_NAME, 'readonly');
      const store = tx.objectStore(BOOKMARKS_STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        try {
          resolve(Array.isArray(req.result) ? req.result : []);
        } catch {
          resolve([]);
        }
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

async function idbGetLastSyncAt() {
  const db = await openUserDataDb();
  if (!db) return memoryLastSyncUpdatedAt;

  return new Promise((resolve) => {
    try {
      if (!db.objectStoreNames.contains(BOOKMARKS_META_STORE)) {
        resolve(0);
        return;
      }
      const tx = db.transaction(BOOKMARKS_META_STORE, 'readonly');
      const store = tx.objectStore(BOOKMARKS_META_STORE);
      const req = store.get('syncState');
      req.onsuccess = () => {
        try {
          resolve(Number(req.result?.updatedAt) || 0);
        } catch {
          resolve(0);
        }
      };
      req.onerror = () => resolve(0);
    } catch {
      resolve(0);
    }
  });
}

async function idbSetLastSyncAt(updatedAt) {
  memoryLastSyncUpdatedAt = Math.max(memoryLastSyncUpdatedAt, Number(updatedAt) || 0);
  const db = await openUserDataDb();
  if (!db || !db.objectStoreNames.contains(BOOKMARKS_META_STORE)) return;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(BOOKMARKS_META_STORE, 'readwrite');
      tx.objectStore(BOOKMARKS_META_STORE).put({ key: 'syncState', updatedAt: Number(updatedAt) || 0 });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function idbPutBookmark(record) {
  const db = await openUserDataDb();
  if (!db) {
    memoryFallbackMap.set(record.id, record);
    return;
  }

  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(BOOKMARKS_STORE_NAME, 'readwrite');
      tx.objectStore(BOOKMARKS_STORE_NAME).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('IndexedDB write failed'));
    } catch (err) {
      reject(err);
    }
  });
}

async function idbDeleteBookmark(id) {
  const db = await openUserDataDb();
  if (!db) {
    return memoryFallbackMap.delete(id);
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(BOOKMARKS_STORE_NAME, 'readwrite');
      const store = tx.objectStore(BOOKMARKS_STORE_NAME);
      const getReq = store.get(id);
      let existed = false;
      getReq.onsuccess = () => {
        try {
          existed = Boolean(getReq.result);
          store.delete(id);
        } catch {
          existed = false;
        }
      };
      tx.oncomplete = () => resolve(existed);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

async function idbReplaceAllBookmarks(items, syncUpdatedAt) {
  const normalized = [];
  for (const raw of items) {
    const rec = normalizeBookmarkRecord(raw);
    if (rec) normalized.push(rec);
  }

  const db = await openUserDataDb();
  if (!db) {
    memoryFallbackMap.clear();
    for (const rec of normalized) {
      memoryFallbackMap.set(rec.id, rec);
    }
    memoryLastSyncUpdatedAt = syncUpdatedAt;
    return normalized;
  }

  return new Promise((resolve, reject) => {
    try {
      const stores = db.objectStoreNames.contains(BOOKMARKS_META_STORE)
        ? [BOOKMARKS_STORE_NAME, BOOKMARKS_META_STORE]
        : [BOOKMARKS_STORE_NAME];
      const tx = db.transaction(stores, 'readwrite');
      const store = tx.objectStore(BOOKMARKS_STORE_NAME);
      store.clear();
      for (const rec of normalized) {
        store.put(rec);
      }
      if (db.objectStoreNames.contains(BOOKMARKS_META_STORE)) {
        tx.objectStore(BOOKMARKS_META_STORE).put({ key: 'syncState', updatedAt: syncUpdatedAt });
      }
      tx.oncomplete = () => resolve(normalized);
      tx.onerror = () => reject(tx.error || new Error('IndexedDB replace failed'));
    } catch (err) {
      reject(err);
    }
  });
}

async function readMirrorFromStorage() {
  if (!hasStorageArea('local')) return null;
  try {
    const res = await storageGet('local', BOOKMARKS_MIRROR_KEY);
    const snap = res?.[BOOKMARKS_MIRROR_KEY];
    if (!snap || !Array.isArray(snap.items)) return null;
    return {
      updatedAt: Number(snap.updatedAt) || 0,
      items: snap.items
    };
  } catch (err) {
    logger.warn('bookmarks', 'Failed to read bookmarks mirror from storage.local:', err);
    return null;
  }
}

async function writeMirrorToStorage(items, updatedAt = Date.now()) {
  await idbSetLastSyncAt(updatedAt);
  if (!hasStorageArea('local')) return;
  try {
    await storageSet('local', {
      [BOOKMARKS_MIRROR_KEY]: {
        version: 1,
        updatedAt,
        items
      }
    });
  } catch (err) {
    logger.warn('bookmarks', 'Failed to write bookmarks mirror to storage.local:', err);
  }
}

/**
 * Reconciles IndexedDB on the current origin with the cross-origin storage.local mirror.
 * Needed because youtube.com and chrome-extension:// options page have separate IndexedDB origins.
 * @returns {Promise<Array<object>>}
 */
async function syncAndReadAll() {
  const [localItems, lastLocalSyncAt, mirror] = await Promise.all([
    idbGetAllBookmarks(),
    idbGetLastSyncAt(),
    readMirrorFromStorage()
  ]);

  if (mirror && mirror.updatedAt > lastLocalSyncAt) {
    return idbReplaceAllBookmarks(mirror.items, mirror.updatedAt);
  }

  if (localItems.length > 0 && (!mirror || mirror.items.length === 0)) {
    const maxItemUpdate = localItems.reduce((acc, item) => Math.max(acc, Number(item.updatedAt) || 0), 0);
    await writeMirrorToStorage(localItems, Math.max(Date.now(), maxItemUpdate));
  }

  return localItems;
}

/**
 * Lists all saved bookmarks and notes sorted by updatedAt descending.
 * @returns {Promise<Array<object>>}
 */
export async function listAllBookmarks() {
  const items = await syncAndReadAll();
  return [...items].sort(
    (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0) || (a.timestampSec || 0) - (b.timestampSec || 0)
  );
}

/**
 * Lists bookmarks and notes for a specific video sorted chronologically.
 * @param {string} videoId
 * @returns {Promise<Array<object>>}
 */
export async function listBookmarksByVideo(videoId) {
  if (!videoId) return [];
  const all = await syncAndReadAll();
  return all
    .filter((item) => item.videoId === videoId)
    .sort((a, b) => (a.timestampSec || 0) - (b.timestampSec || 0) || (a.createdAt || 0) - (b.createdAt || 0));
}

/**
 * Creates or updates a bookmark or personal note.
 * @param {object} item
 * @returns {Promise<object>}
 */
export async function saveBookmark(item) {
  const currentAll = await syncAndReadAll();
  const targetId = item?.id ? sanitizePlainText(String(item.id)).trim() : '';
  const existing = targetId ? currentAll.find((rec) => rec.id === targetId) || null : null;

  const now = Date.now();
  const normalized = normalizeBookmarkRecord({ ...item, updatedAt: now }, { existing });
  if (!normalized) {
    throw new Error('Invalid bookmark or note payload');
  }

  await idbPutBookmark(normalized);
  const nextAll = await idbGetAllBookmarks();
  await writeMirrorToStorage(nextAll, now);
  return normalized;
}

/**
 * Deletes a bookmark or note by ID.
 * @param {string} id
 * @returns {Promise<boolean>}
 */
export async function deleteBookmark(id) {
  if (!id) return false;
  await syncAndReadAll();
  const removed = await idbDeleteBookmark(String(id));
  const nextAll = await idbGetAllBookmarks();
  await writeMirrorToStorage(nextAll, Date.now());
  return removed;
}

/**
 * Finds an existing saved comment matching an overlay/Radar entry.
 * @param {Array<object>} items
 * @param {object} entry
 * @returns {object | null}
 */
export function findMatchingCommentBookmark(items, entry) {
  if (!Array.isArray(items) || !entry) return null;
  const entryTs = Math.round(Number(entry.timestampSec) || 0);
  const commentId = entry.commentId ? String(entry.commentId).trim() : '';

  for (const item of items) {
    if (item.kind !== 'comment') continue;
    const itemTs = Math.round(Number(item.timestampSec) || 0);
    if (commentId && item.commentId && item.commentId === commentId && itemTs === entryTs) {
      return item;
    }
    if (
      itemTs === entryTs &&
      String(item.author || '').trim() === String(entry.author || '').trim() &&
      String(item.text || '').trim() === String(entry.text || '').trim()
    ) {
      return item;
    }
  }
  return null;
}

/**
 * Returns total saved item and video counts across all videos.
 * @returns {Promise<{ total: number, videoCount: number }>}
 */
export async function getBookmarksStats() {
  const all = await listAllBookmarks();
  const videos = new Set(all.map((item) => item.videoId).filter(Boolean));
  return { total: all.length, videoCount: videos.size };
}

/**
 * Exports all bookmarks in a versioned JSON backup envelope.
 * @returns {Promise<{ version: number, exportedAt: string, items: Array<object> }>}
 */
export async function exportBookmarksBackup() {
  const items = await listAllBookmarks();
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    items
  };
}

/**
 * Imports a batch of bookmarks into persistent storage.
 * Supports merge (non-destructive by ID) or replace modes.
 * @param {Array<object>} rawItems
 * @param {{ mode?: 'merge' | 'replace' }} [options]
 * @returns {Promise<{ total: number, added: number, updated: number }>}
 */
export async function importBookmarksBackup(rawItems, options = {}) {
  if (!Array.isArray(rawItems)) {
    throw new Error('Bookmarks backup must contain an items array');
  }
  const mode = options.mode === 'replace' ? 'replace' : 'merge';
  const currentAll = await syncAndReadAll();
  const byId = new Map();

  if (mode === 'merge') {
    for (const item of currentAll) {
      byId.set(item.id, item);
    }
  }

  let added = 0;
  let updated = 0;

  for (const raw of rawItems) {
    const existing = raw?.id ? byId.get(String(raw.id).trim()) || null : null;
    const normalized = normalizeBookmarkRecord(raw, { existing });
    if (!normalized) continue;
    if (existing) {
      updated += 1;
    } else {
      added += 1;
    }
    byId.set(normalized.id, normalized);
  }

  const nextList = Array.from(byId.values());
  const now = Date.now();
  await idbReplaceAllBookmarks(nextList, now);
  await writeMirrorToStorage(nextList, now);

  return {
    total: nextList.length,
    added,
    updated
  };
}

/**
 * Formats a video's bookmarks and personal notes into clean Markdown.
 * Pure helper with zero external dependencies and safe URL escaping.
 * @param {string} videoTitle
 * @param {string} videoId
 * @param {Array<object>} items
 * @param {{ language?: string }} [options]
 * @returns {string}
 */
export function exportVideoNotesAsMarkdown(videoTitle, videoId, items, options = {}) {
  const isEn = options.language === 'en';
  const safeTitle = sanitizePlainText(String(videoTitle || '')).trim() || (isEn ? 'YouTube Video' : 'Video do YouTube');
  const cleanVideoId = sanitizePlainText(String(videoId || '')).replace(/[^a-zA-Z0-9_-]/g, '');
  const baseUrl = cleanVideoId ? `https://www.youtube.com/watch?v=${cleanVideoId}` : '';

  const sorted = Array.isArray(items)
    ? [...items].sort(
        (a, b) => (Number(a.timestampSec) || 0) - (Number(b.timestampSec) || 0) || (a.createdAt || 0) - (b.createdAt || 0)
      )
    : [];

  const lines = [`# ${safeTitle}`, ''];
  if (baseUrl) {
    lines.push(`${isEn ? 'Video' : 'Vídeo'}: ${baseUrl}`);
  }
  lines.push(`${isEn ? 'Saved items' : 'Itens salvos'}: ${sorted.length}`);
  lines.push('');

  if (sorted.length === 0) {
    lines.push(isEn ? 'No saved bookmarks or notes.' : 'Nenhum favorito ou nota salva.');
    return lines.join('\n');
  }

  for (const item of sorted) {
    const tsSec = Math.max(0, Math.round(Number(item.timestampSec) || 0));
    const tsText = item.timestampFormatted || formatTimestamp(tsSec);
    const tsUrl = baseUrl ? `${baseUrl}&t=${tsSec}s` : '';
    const timeLabel = tsUrl ? `[${tsText}](${tsUrl})` : tsText;

    const kindLabel =
      item.kind === 'comment'
        ? `${isEn ? 'Comment by' : 'Comentário de'} ${sanitizePlainText(String(item.author || 'Anonymous')).trim()}`
        : isEn
          ? 'Personal note'
          : 'Nota pessoal';

    const tags = normalizeTags(item.tags);
    const tagsSuffix = tags.length > 0 ? ` | Tags: ${tags.map((tag) => `#${tag}`).join(', ')}` : '';
    const cleanText = sanitizePlainText(String(item.text || '')).replace(/\r\n/g, '\n').trim();

    if (!cleanText && item.kind !== 'comment') {
      const compactTags = tags.map((tag) => `#${tag}`).join(' ');
      const suffix = compactTags || (isEn ? 'Bookmark' : 'Marcação');
      lines.push(`- **${timeLabel}** ${suffix}`);
    } else {
      lines.push(`- **${timeLabel}** (${kindLabel}${tagsSuffix})`);
      if (cleanText) {
        for (const textLine of cleanText.split('\n')) {
          lines.push(`  ${textLine}`);
        }
      }
    }
    lines.push('');
  }

  return lines.join('\n').trimEnd() + '\n';
}

/**
 * Resets internal memory fallback state (for unit tests).
 */
export function _resetMemoryFallbackForTests() {
  memoryFallbackMap.clear();
  memoryLastSyncUpdatedAt = 0;
}
