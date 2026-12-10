/**
 * Local Twitch VOD chat JSON parser (TwitchDownloaderCLI & simple chronological JSON arrays).
 * Runs 100% locally in the browser via File/FileReader with O(log n) lookup and minute-bucket stats.
 */

import { formatTimestamp, sanitizeHttpsUrl, sanitizePlainText } from './timestamp-parser.js';

export const MAX_TWITCH_JSON_BYTES = 100 * 1024 * 1024; // 100 MB safety guard

export class TwitchChatParseError extends Error {
  /**
   * @param {'EMPTY_FILE' | 'FILE_TOO_LARGE' | 'INVALID_JSON' | 'UNSUPPORTED_FORMAT' | 'NO_MESSAGES' | 'READ_FAILED'} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = 'TwitchChatParseError';
    this.code = code;
  }
}

function sanitizeHexColor(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(trimmed)) {
    return trimmed;
  }
  return '';
}

function extractFragmentsText(fragments) {
  if (!Array.isArray(fragments)) return '';
  let acc = '';
  for (const frag of fragments) {
    if (!frag || typeof frag !== 'object') continue;
    if (typeof frag.text === 'string') {
      acc += frag.text;
    } else if (frag.emoticon?.emoticon_id) {
      acc += frag.emoticon.emoticon_id;
    }
  }
  return acc;
}

function extractBadges(rawBadges) {
  const flags = {
    isOwner: false,
    isModerator: false,
    isMember: false,
    isVip: false
  };
  if (!Array.isArray(rawBadges)) return flags;

  for (const badge of rawBadges) {
    if (!badge) continue;
    const rawId = typeof badge === 'string'
      ? badge
      : badge._id || badge.id || badge.name || '';
    const key = String(rawId).trim().toLowerCase();
    if (key === 'broadcaster') flags.isOwner = true;
    else if (key === 'moderator') flags.isModerator = true;
    else if (key === 'subscriber' || key === 'founder') flags.isMember = true;
    else if (key === 'vip') flags.isVip = true;
  }
  return flags;
}

function parseSingleMessage(item, fallbackIdx) {
  if (!item || typeof item !== 'object') return null;

  const rawOffset =
    item.content_offset_seconds ??
    item.timestampSec ??
    item.timestamp ??
    item.offset_seconds ??
    item.offset ??
    item.timeSec;

  const offsetSec = Number(rawOffset);
  if (!Number.isFinite(offsetSec) || offsetSec < 0) {
    return null;
  }

  let rawBody = '';
  if (typeof item.message?.body === 'string' && item.message.body.length > 0) {
    rawBody = item.message.body;
  } else if (Array.isArray(item.message?.fragments)) {
    rawBody = extractFragmentsText(item.message.fragments);
  } else if (typeof item.text === 'string') {
    rawBody = item.text;
  } else if (typeof item.body === 'string') {
    rawBody = item.body;
  }

  const text = sanitizePlainText(rawBody);
  if (!text) return null;

  const rawAuthor =
    item.commenter?.display_name ||
    item.commenter?.name ||
    item.author ||
    item.displayName ||
    item.username ||
    item.user ||
    'Twitch User';
  const author = sanitizePlainText(rawAuthor) || 'Twitch User';

  const avatarUrl = sanitizeHttpsUrl(item.commenter?.logo || item.avatarUrl || '') || '';
  const authorColor = sanitizeHexColor(item.message?.user_color || item.authorColor || item.color || '');
  const badges = extractBadges(item.message?.user_badges || item.badges);

  const cleanSec = Math.round(offsetSec * 1000) / 1000;
  const tsFormatted = formatTimestamp(Math.floor(cleanSec));
  const rawId = sanitizePlainText(item._id || item.id || '') || `tw_${fallbackIdx}_${Math.round(cleanSec * 1000)}`;

  const priorityScore =
    (badges.isOwner ? 500 : 0) +
    (badges.isModerator ? 250 : 0) +
    (badges.isVip ? 150 : 0) +
    (badges.isMember ? 100 : 0) +
    Math.min(50, text.length);

  return {
    id: `tw:${rawId}`,
    commentId: rawId,
    source: 'live-chat',
    origin: 'twitch-import',
    rawTimestampSec: cleanSec,
    timestamp: cleanSec,
    timestampSec: cleanSec,
    timestampText: tsFormatted,
    timestampFormatted: tsFormatted,
    text,
    contextText: text,
    fullText: text,
    author,
    authorColor,
    avatarUrl,
    likes: 0,
    priorityScore,
    isPinned: false,
    isHearted: badges.isOwner,
    isOwner: badges.isOwner,
    isModerator: badges.isModerator,
    isMember: badges.isMember,
    isVip: badges.isVip
  };
}

/**
 * Computes per-minute message velocity buckets for Heatmap and Peak detection.
 * Runs in strict O(N) over chronologically sorted entries.
 *
 * @param {Array<object>} entries
 * @param {number | null} [videoDurationSec]
 * @returns {Array<{ minute: number, startSec: number, endSec: number, count: number, score: number }>}
 */
export function computeTwitchMinuteBuckets(entries, videoDurationSec = null) {
  if (!Array.isArray(entries) || entries.length === 0) {
    return [];
  }

  let maxSec = Number.isFinite(videoDurationSec) && videoDurationSec > 0
    ? Number(videoDurationSec)
    : 0;

  const counts = new Map();
  for (const item of entries) {
    const sec = Number(item?.timestampSec);
    if (!Number.isFinite(sec) || sec < 0) continue;
    if (sec > maxSec) maxSec = sec;
    const minIdx = Math.floor(sec / 60);
    let bucket = counts.get(minIdx);
    if (!bucket) {
      bucket = { minute: minIdx, startSec: minIdx * 60, endSec: (minIdx + 1) * 60, count: 0, score: 0 };
      counts.set(minIdx, bucket);
    }
    bucket.count += 1;
    bucket.score += 1 + (item.isOwner ? 2 : 0) + (item.isModerator ? 1 : 0);
  }

  return Array.from(counts.values()).sort((a, b) => a.minute - b.minute);
}

/**
 * Binary search lower-bound: returns the first index in `entries` with `timestampSec >= targetSec`.
 * @param {Array<object>} entries
 * @param {number} targetSec
 * @returns {number}
 */
export function findChatEntryIndex(entries, targetSec) {
  if (!Array.isArray(entries) || entries.length === 0) return 0;
  const target = Number(targetSec) || 0;
  let lo = 0;
  let hi = entries.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (entries[mid].timestampSec < target) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Returns contiguous entries inside `[startSec, endSec]` in O(log n + k).
 * @param {Array<object>} entries
 * @param {number} startSec
 * @param {number} endSec
 * @returns {Array<object>}
 */
export function sliceChatTimeWindow(entries, startSec, endSec) {
  if (!Array.isArray(entries) || entries.length === 0 || endSec < startSec) {
    return [];
  }
  const out = [];
  let idx = findChatEntryIndex(entries, startSec);
  while (idx < entries.length) {
    const item = entries[idx];
    if (item.timestampSec > endSec) break;
    out.push(item);
    idx += 1;
  }
  return out;
}

/**
 * Applies a sync offset in seconds to immutable parsed entries without cloning excessively.
 * Filters out messages shifted before 0s (or past finite video duration if supplied).
 *
 * @param {Array<object>} baseEntries
 * @param {number} offsetSec
 * @param {number | null} [maxDurationSec]
 * @returns {Array<object>}
 */
export function applyTwitchOffset(baseEntries, offsetSec = 0, maxDurationSec = null) {
  if (!Array.isArray(baseEntries) || baseEntries.length === 0) return [];
  const shift = Number.isFinite(Number(offsetSec)) ? Number(offsetSec) : 0;
  const hasMax = Number.isFinite(maxDurationSec) && maxDurationSec > 0;

  if (shift === 0 && !hasMax) {
    return baseEntries;
  }

  const shifted = [];
  for (const item of baseEntries) {
    const rawSec = Number.isFinite(item.rawTimestampSec) ? item.rawTimestampSec : item.timestampSec;
    const nextSec = Math.round((rawSec + shift) * 1000) / 1000;
    if (nextSec < 0) continue;
    if (hasMax && nextSec > maxDurationSec) continue;

    const tsFormatted = formatTimestamp(Math.floor(nextSec));
    shifted.push({
      ...item,
      timestamp: nextSec,
      timestampSec: nextSec,
      timestampText: tsFormatted,
      timestampFormatted: tsFormatted
    });
  }

  return shifted;
}

/**
 * Parses a TwitchDownloaderCLI export or simple chronological chat JSON string/object.
 *
 * @param {string | object | Array<any>} rawInput
 * @param {{ videoDurationSec?: number | null }} [options]
 */
export function parseTwitchChatJson(rawInput, options = {}) {
  let data = rawInput;
  if (typeof rawInput === 'string') {
    const trimmed = rawInput.trim();
    if (!trimmed) {
      throw new TwitchChatParseError('EMPTY_FILE', 'Empty JSON file.');
    }
    if (trimmed.length > MAX_TWITCH_JSON_BYTES) {
      throw new TwitchChatParseError('FILE_TOO_LARGE', 'File exceeds maximum supported size.');
    }
    try {
      data = JSON.parse(trimmed);
    } catch {
      throw new TwitchChatParseError('INVALID_JSON', 'Malformed JSON file.');
    }
  }

  let rawComments = null;
  let streamerName = '';

  if (Array.isArray(data)) {
    rawComments = data;
  } else if (data && typeof data === 'object') {
    if (Array.isArray(data.comments)) {
      rawComments = data.comments;
    } else if (Array.isArray(data.data?.comments)) {
      rawComments = data.data.comments;
    }
    streamerName = sanitizePlainText(
      data.streamer?.name || data.video?.user_name || ''
    );
  }

  if (!rawComments) {
    throw new TwitchChatParseError('UNSUPPORTED_FORMAT', 'Unsupported Twitch chat JSON structure.');
  }

  const entries = [];
  for (let i = 0; i < rawComments.length; i += 1) {
    const parsed = parseSingleMessage(rawComments[i], i);
    if (parsed) {
      entries.push(parsed);
    }
  }

  if (entries.length === 0) {
    throw new TwitchChatParseError('NO_MESSAGES', 'No valid timestamped messages found in file.');
  }

  entries.sort((a, b) => a.rawTimestampSec - b.rawTimestampSec);

  const minuteBuckets = computeTwitchMinuteBuckets(entries, options.videoDurationSec ?? null);
  const durationSec = entries[entries.length - 1].rawTimestampSec;

  return {
    entries,
    minuteBuckets,
    totalCount: entries.length,
    durationSec,
    streamerName
  };
}

function readFileTextCompat(file) {
  if (typeof file.text === 'function') {
    return file.text();
  }
  return new Promise((resolve, reject) => {
    if (typeof FileReader === 'undefined') {
      reject(new TwitchChatParseError('READ_FAILED', 'FileReader is unavailable.'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new TwitchChatParseError('READ_FAILED', 'Failed to read file.'));
    reader.readAsText(file);
  });
}

/**
 * Reads and parses a local File object without leaving the browser.
 * @param {File} file
 * @param {{ videoDurationSec?: number | null }} [options]
 */
export async function readTwitchChatFile(file, options = {}) {
  if (!file) {
    throw new TwitchChatParseError('EMPTY_FILE', 'No file provided.');
  }
  if (typeof file.size === 'number' && file.size <= 0) {
    throw new TwitchChatParseError('EMPTY_FILE', 'File is empty.');
  }
  if (typeof file.size === 'number' && file.size > MAX_TWITCH_JSON_BYTES) {
    throw new TwitchChatParseError('FILE_TOO_LARGE', 'File exceeds 100 MB safety limit.');
  }

  const text = await readFileTextCompat(file);
  const parsed = parseTwitchChatJson(text, options);
  return {
    ...parsed,
    fileName: sanitizePlainText(file.name || 'chat.json')
  };
}
