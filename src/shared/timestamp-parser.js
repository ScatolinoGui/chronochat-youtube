/**
 * Robust YouTube timestamp parser, multi-timestamp line context extractor,
 * duration validator, and XSS-safe text/URL helpers.
 *
 * Security rule: Never use innerHTML or HTML string interpolation with user data.
 */

const TIMESTAMP_CANDIDATE_RE = /(\d{1,3}):([0-5]\d)(?::([0-5]\d))?/g;
const AM_PM_SUFFIX_RE = /^\s*(?:a\.?m\.?|p\.?m\.?)\b/i;

/**
 * Formats seconds into `M:SS`, `MM:SS`, or `H:MM:SS`.
 * @param {number} totalSeconds
 * @returns {string}
 */
export function formatTimestamp(totalSeconds) {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) {
    return '0:00';
  }
  const rounded = Math.floor(totalSeconds);
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const seconds = rounded % 60;

  const ss = String(seconds).padStart(2, '0');
  if (hours > 0) {
    const mm = String(minutes).padStart(2, '0');
    return `${hours}:${mm}:${ss}`;
  }
  return `${minutes}:${ss}`;
}

/**
 * Validates that a URL uses strict HTTPS (upgrading protocol-relative `//` URLs).
 * Rejects `javascript:`, `data:`, `blob:`, `http:`, etc.
 * @param {unknown} rawUrl
 * @returns {string | null}
 */
export function sanitizeHttpsUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  const candidate = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Strips unsafe control characters while keeping normal whitespace/newlines.
 * @param {unknown} input
 * @returns {string}
 */
export function sanitizePlainText(input) {
  if (input == null) return '';
  return String(input)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim();
}

/**
 * Safely creates a DOM Text node.
 * @param {unknown} text
 * @returns {Text}
 */
export function createSafeTextNode(text) {
  return document.createTextNode(sanitizePlainText(text));
}

/**
 * Checks whether a timestamp candidate at [start, end) in `line` has valid boundaries
 * and does not look like a score, date, version, decimal, or clock time (AM/PM).
 * @param {string} line
 * @param {number} start
 * @param {number} end
 * @returns {boolean}
 */
function hasValidBoundaries(line, start, end) {
  const prev = start > 0 ? line[start - 1] : '';
  const prev2 = start > 1 ? line[start - 2] : '';
  const next = end < line.length ? line[end] : '';
  const next2 = end + 1 < line.length ? line[end + 1] : '';

  // Reject alphanumeric attachments, colon chains (e.g. MAC/IPv6/12:34:56:78), or slashes.
  if (prev && /[a-zA-Z0-9_:/\\]/.test(prev)) {
    return false;
  }
  if (prev === '.' && prev2 && /\d/.test(prev2)) {
    return false;
  }

  if (next && /[a-zA-Z0-9_:/\\]/.test(next)) {
    return false;
  }
  if (next === '.' && next2 && /\d/.test(next2)) {
    return false;
  }

  // Reject clock times like "8:30 AM" or "10:45pm".
  const tail = line.slice(end);
  if (AM_PM_SUFFIX_RE.test(tail)) {
    return false;
  }

  return true;
}

/**
 * Parses a matched regex candidate into seconds, or returns null if invalid.
 * @param {RegExpExecArray} match
 * @param {number | null | undefined} videoDuration
 * @returns {{ seconds: number, hasHours: boolean } | null}
 */
function matchToSeconds(match, videoDuration) {
  const p1 = Number.parseInt(match[1], 10);
  const p2 = Number.parseInt(match[2], 10);
  const hasHours = match[3] !== undefined;
  const p3 = hasHours ? Number.parseInt(match[3], 10) : 0;

  if (!Number.isFinite(p1) || !Number.isFinite(p2) || !Number.isFinite(p3)) {
    return null;
  }

  if (hasHours) {
    // H:MM:SS -> minutes (p2) and seconds (p3) must be 00..59 (already enforced by regex).
    if (p2 >= 60 || p3 >= 60) return null;
    return { seconds: p1 * 3600 + p2 * 60 + p3, hasHours: true };
  }

  // M:SS / MM:SS -> seconds (p2) must be 00..59.
  if (p2 >= 60) return null;

  const totalSec = p1 * 60 + p2;
  // Values with minutes >= 60 (e.g. 75:20) are only accepted if confirmed within known video duration.
  if (p1 >= 60) {
    if (!Number.isFinite(videoDuration) || videoDuration <= 0 || totalSec > videoDuration) {
      return null;
    }
  }

  return { seconds: totalSec, hasHours: false };
}

/**
 * Validates a timestamp in seconds against a video's duration (when finite and positive).
 * @param {number} seconds
 * @param {number | null | undefined} videoDuration
 * @returns {boolean}
 */
export function isWithinVideoDuration(seconds, videoDuration) {
  if (!Number.isFinite(seconds) || seconds < 0) return false;
  if (Number.isFinite(videoDuration) && videoDuration > 0) {
    return seconds <= videoDuration;
  }
  return true;
}

const INCOMPLETE_TRAILING_WORD_RE = /\b(?:de|da|do|das|dos|em|no|na|nos|nas|com|sem|por|para|pra|pro|a|o|as|os|um|uma|e|ou|que|of|the|in|on|at|to|for|with|and|or)$/i;

/**
 * Cleans a context snippet around a timestamp, stripping redundant boundary separators
 * and markdown formatting tokens (*, _, ~, `).
 * @param {string} raw
 * @returns {string}
 */
function cleanContextSnippet(raw) {
  return raw
    .replace(/^[\s\-–—:|•·.,/()\[\]*_~`>]+/, '')
    .replace(/[\s\-–—:|•·/(\[*_~`<]+$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function isContextIncomplete(text) {
  const clean = String(text || '').trim();
  if (!clean) return true;
  return clean.length < 18 || INCOMPLETE_TRAILING_WORD_RE.test(clean);
}

/**
 * Builds clean context text for a match inside a single line.
 * Handles both single-timestamp lines and inline multi-timestamp lines (e.g. tracklists).
 * @param {string} line
 * @param {Array<{ start: number, end: number, seconds: number, raw: string }>} lineMatches
 * @param {number} index
 * @returns {string}
 */
function extractLineContext(line, lineMatches, index) {
  const current = lineMatches[index];

  if (lineMatches.length === 1) {
    const before = line.slice(0, current.start).trim();
    const after = line.slice(current.end).trim();

    if (!before && after) {
      const cleaned = cleanContextSnippet(after);
      return cleaned || line.trim();
    }
    if (before && !after) {
      const cleaned = cleanContextSnippet(before);
      return cleaned || line.trim();
    }
    // Embedded mid-sentence: preserve full sentence context so titles don't chop.
    return line.trim();
  }

  // Multiple timestamps on the same line: isolate slice from this timestamp to the next.
  const prevEnd = index > 0 ? lineMatches[index - 1].end : 0;
  const nextStart = index + 1 < lineMatches.length ? lineMatches[index + 1].start : line.length;

  const afterCurrent = cleanContextSnippet(line.slice(current.end, nextStart));
  if (afterCurrent && !isContextIncomplete(afterCurrent)) {
    return afterCurrent;
  }

  const beforeCurrent = cleanContextSnippet(line.slice(prevEnd, current.start));
  if (beforeCurrent && !isContextIncomplete(beforeCurrent)) {
    return beforeCurrent;
  }

  return afterCurrent || beforeCurrent || line.trim();
}

/**
 * Extracts all valid, deduplicated timestamps from a comment text,
 * associating each timestamp with its respective line/segment context.
 *
 * @param {string} commentText
 * @param {number | null} [videoDuration]
 * @returns {Array<{
 *   timestampSec: number,
 *   timestampFormatted: string,
 *   rawMatch: string,
 *   contextText: string,
 *   lineText: string
 * }>}
 */
export function extractTimestampsFromText(commentText, videoDuration = null) {
  const cleanText = sanitizePlainText(commentText);
  if (!cleanText) return [];

  const lines = cleanText.split(/\r?\n/);
  const bySecond = new Map();

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const line = lines[lineIdx].trim();
    if (!line) continue;

    TIMESTAMP_CANDIDATE_RE.lastIndex = 0;
    const lineMatches = [];
    let match;

    while ((match = TIMESTAMP_CANDIDATE_RE.exec(line)) !== null) {
      const start = match.index;
      const end = start + match[0].length;

      if (!hasValidBoundaries(line, start, end)) {
        continue;
      }

      const parsed = matchToSeconds(match, videoDuration);
      if (!parsed) {
        continue;
      }

      if (!isWithinVideoDuration(parsed.seconds, videoDuration)) {
        continue;
      }

      lineMatches.push({
        start,
        end,
        seconds: parsed.seconds,
        raw: match[0]
      });
    }

    if (lineMatches.length === 0) continue;

    // Look ahead one line if a timestamp line ends abruptly or leaves an incomplete fragment.
    let continuationNextLine = '';
    if (lineIdx + 1 < lines.length) {
      const nextRaw = lines[lineIdx + 1].trim();
      if (nextRaw) {
        TIMESTAMP_CANDIDATE_RE.lastIndex = 0;
        const nextHasTs = TIMESTAMP_CANDIDATE_RE.test(nextRaw);
        if (!nextHasTs) {
          continuationNextLine = nextRaw;
        }
      }
    }

    for (let i = 0; i < lineMatches.length; i += 1) {
      const item = lineMatches[i];
      let contextText = extractLineContext(line, lineMatches, i);
      let combinedLineText = line;
      if (
        continuationNextLine &&
        i === lineMatches.length - 1 &&
        isContextIncomplete(contextText)
      ) {
        contextText = `${contextText} ${continuationNextLine}`.replace(/\s{2,}/g, ' ').trim();
        combinedLineText = `${line} ${continuationNextLine}`.replace(/\s{2,}/g, ' ').trim();
      }
      const formatted = formatTimestamp(item.seconds);

      const existing = bySecond.get(item.seconds);
      if (!existing || contextText.length > existing.contextText.length) {
        bySecond.set(item.seconds, {
          timestampSec: item.seconds,
          timestampFormatted: formatted,
          rawMatch: item.raw,
          contextText,
          lineText: combinedLineText
        });
      }
    }
  }

  return Array.from(bySecond.values()).sort((a, b) => a.timestampSec - b.timestampSec);
}

/**
 * Filters already-extracted timestamp entries once a finite video.duration becomes available.
 * @template T extends { timestampSec: number }
 * @param {T[]} entries
 * @param {number | null | undefined} videoDuration
 * @returns {T[]}
 */
export function filterEntriesByDuration(entries, videoDuration) {
  if (!Array.isArray(entries)) return [];
  if (!Number.isFinite(videoDuration) || videoDuration <= 0) {
    return entries;
  }
  return entries.filter((entry) => isWithinVideoDuration(entry.timestampSec, videoDuration));
}

const LEADING_TS_RE = /^[\s(\[*_~`]*(\d{1,3}):([0-5]\d)(?::([0-5]\d))?[\s)\]*_~`\-–—:|/•·>.,]*/;

const BOOKMARK_PATTERNS = [
  /^(?:eu\s+)?parei(?:\s+(?:por\s+)?aqui)?(?:\s+(?:hj|hoje|agora|pra\s+ver\s+depois|para\s+ver\s+depois|pra\s+amanha))?$/,
  /^(?:eu\s+)?pausei(?:\s+(?:por\s+)?aqui)?(?:\s+(?:hj|hoje|agora|pra\s+ver\s+depois|para\s+ver\s+depois))?$/,
  /^(?:deixando\s+)?salvo(?:\s+(?:aqui|por\s+aqui|pra\s+(?:ver\s+)?depois|para\s+(?:ver\s+)?depois))?$/,
  /^salvando(?:\s+(?:aqui|pra\s+(?:ver\s+)?depois|para\s+(?:ver\s+)?depois))?$/,
  /^marcad[oa](?:\s+(?:aqui|por\s+aqui))?$/,
  /^marcando(?:\s+(?:aqui|o\s+tempo|tempo))?$/,
  /^volt(?:ar|o)(?:\s+(?:por\s+)?aqui)?(?:\s+(?:depois|amanha))?$/,
  /^continu(?:ar|o)\s+(?:d)?aqui(?:\s+depois)?$/,
  /^(?:meu\s+)?(?:checkpoint|check\s*point|bookmark|marcador)(?:\s+aqui)?$/,
  /^(?:save|saved|saving)(?:\s+(?:here|spot|for\s+later|to\s+watch\s+later))?$/,
  /^(?:i\s+)?(?:stopped|paused)\s+here(?:\s+(?:for\s+now|today|for\s+later))?$/,
  /^(?:where\s+i\s+)?left\s+off(?:\s+here)?$/,
  /^continu(?:e|ing)\s+(?:from\s+)?here$/,
  /^(?:mark|marked)(?:\s+(?:here|spot))?$/
];

/**
 * Strips all timestamps and isolated punctuation to count remaining alphanumeric chars.
 * @param {string} text
 * @returns {number}
 */
export function countMeaningfulChars(text) {
  const withoutTs = sanitizePlainText(text).replace(TIMESTAMP_CANDIDATE_RE, ' ');
  const matches = withoutTs.match(/[\p{L}\p{N}]/gu);
  return matches ? matches.length : 0;
}

/**
 * Returns true if the text is only timestamps/punctuation or has fewer than `minChars` real characters.
 * @param {string} text
 * @param {number} [minChars]
 * @returns {boolean}
 */
export function isEmptyTimestampNoise(text, minChars = 3) {
  const threshold = Math.max(0, Number(minChars) || 0);
  if (threshold === 0) return false;
  return countMeaningfulChars(text) < threshold;
}

/**
 * Detects short personal bookmark comments in PT-BR and EN (e.g. "47:29 parei aqui", "saved", "checkpoint").
 * @param {string} text
 * @returns {boolean}
 */
export function isBookmarkNoise(text) {
  const withoutTs = sanitizePlainText(text).replace(TIMESTAMP_CANDIDATE_RE, ' ');
  const normalized = withoutTs
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[-–—:|•·.,!?/()\[\]*~"']+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!normalized || normalized.length > 40) {
    return false;
  }

  return BOOKMARK_PATTERNS.some((re) => re.test(normalized));
}

/**
 * Removes redundant leading timestamp(s) matching `targetTimestampSec` and immediate separators.
 * Falls back to original text if stripping leaves nothing.
 * @param {string} text
 * @param {number} targetTimestampSec
 * @returns {string}
 */
export function stripLeadingRedundantTimestamp(text, targetTimestampSec) {
  const original = sanitizePlainText(text);
  if (!original || !Number.isFinite(targetTimestampSec)) return original;

  let current = original;
  for (let pass = 0; pass < 2; pass += 1) {
    const m = current.match(LEADING_TS_RE);
    if (!m) break;
    const parsed = matchToSeconds(m, null);
    // Allow minutes >= 60 if targetTimestampSec matches directly
    const p1 = Number.parseInt(m[1], 10);
    const p2 = Number.parseInt(m[2], 10);
    const p3 = m[3] !== undefined ? Number.parseInt(m[3], 10) : null;
    const secs = p3 !== null ? p1 * 3600 + p2 * 60 + p3 : p1 * 60 + p2;
    const matchesTarget = (parsed && parsed.seconds === targetTimestampSec) || secs === targetTimestampSec;
    if (!matchesTarget) break;

    const rest = current.slice(m[0].length).trim();
    if (!rest) break;
    current = rest;
  }

  return current || original;
}

/**
 * Applies anti-noise filters (empty timestamps, bookmark comments, likes, length, blocked channels)
 * and Top X curation ranking cleanly in one shared place for SyncEngine, Heatmap, and Radar.
 *
 * @param {Array<object>} entries
 * @param {object} settings
 * @returns {{
 *   validEntries: Array<object>,
 *   overlayEntries: Array<object>,
 *   filteredNoiseCount: number
 * }}
 */
export function curateEntries(entries, settings = {}) {
  if (!Array.isArray(entries) || entries.length === 0) {
    return { validEntries: [], overlayEntries: [], filteredNoiseCount: 0 };
  }

  const filterEmpty = settings.filterEmptyTimestamps !== false;
  const minChars = Number(settings.minCommentChars ?? 3);
  const filterBookmarks = settings.filterBookmarkComments !== false;
  const minLikes = Number(settings.minLikes) || 0;
  const minLen = Number(settings.minTextLength) || 0;
  const maxLen = Number(settings.maxTextLength) || 0;
  const blocked = new Set(
    (settings.blockedChannels || []).map((c) => String(c).trim().toLowerCase()).filter(Boolean)
  );

  let filteredNoiseCount = 0;
  const validEntries = [];

  for (const entry of entries) {
    if (!entry) continue;
    const txt = String(entry.text || '');

    if (filterEmpty && isEmptyTimestampNoise(txt, minChars)) {
      filteredNoiseCount += 1;
      continue;
    }
    if (filterBookmarks && isBookmarkNoise(txt)) {
      filteredNoiseCount += 1;
      continue;
    }

    if ((entry.likes || 0) < minLikes) continue;
    if (txt.length < minLen) continue;
    if (maxLen > 0 && txt.length > maxLen) continue;

    if (blocked.size > 0) {
      const authorLower = (entry.author || '').toLowerCase();
      const channelLower = (entry.authorChannelId || '').toLowerCase();
      if (blocked.has(authorLower) || (channelLower && blocked.has(channelLower))) {
        continue;
      }
    }

    validEntries.push(entry);
  }

  validEntries.sort((a, b) => a.timestampSec - b.timestampSec || (b.likes || 0) - (a.likes || 0));

  const topLimit = Number(settings.topCommentsLimit) || 0;
  if (topLimit <= 0 || validEntries.length <= topLimit) {
    return {
      validEntries,
      overlayEntries: validEntries,
      filteredNoiseCount
    };
  }

  const boostCreatorPinned = settings.alwaysIncludeCreatorAndPinned !== false;
  const ranked = [...validEntries].sort((a, b) => {
    if (boostCreatorPinned) {
      const aSpecial = a.isPinned || a.isCreatorHearted ? 1 : 0;
      const bSpecial = b.isPinned || b.isCreatorHearted ? 1 : 0;
      if (bSpecial !== aSpecial) return bSpecial - aSpecial;
      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
      if (a.isCreatorHearted !== b.isCreatorHearted) return a.isCreatorHearted ? -1 : 1;
    }
    if ((b.likes || 0) !== (a.likes || 0)) return (b.likes || 0) - (a.likes || 0);
    if (!boostCreatorPinned) {
      if (a.isCreatorHearted !== b.isCreatorHearted) return a.isCreatorHearted ? -1 : 1;
      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
    }
    return a.timestampSec - b.timestampSec;
  });

  const overlayEntries = ranked
    .slice(0, topLimit)
    .sort((a, b) => a.timestampSec - b.timestampSec || (b.likes || 0) - (a.likes || 0));

  return {
    validEntries,
    overlayEntries,
    filteredNoiseCount
  };
}

/**
 * Binary search O(log n) over chronologically sorted entries returning the index of the
 * latest item with `timestampSec <= currentTimeSec + lookaheadSec`, or -1 if none.
 * @param {Array<{ timestampSec: number }>} sortedEntries
 * @param {number} currentTimeSec
 * @param {number} [lookaheadSec]
 * @returns {number}
 */
export function findActiveTimelineIndex(sortedEntries, currentTimeSec, lookaheadSec = 1) {
  if (!Array.isArray(sortedEntries) || sortedEntries.length === 0) return -1;
  if (!Number.isFinite(currentTimeSec) || currentTimeSec < 0) return -1;

  const target = currentTimeSec + Math.max(0, Number(lookaheadSec) || 0);
  let lo = 0;
  let hi = sortedEntries.length - 1;
  let match = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const ts = Number(sortedEntries[mid]?.timestampSec);
    if (Number.isFinite(ts) && ts <= target) {
      match = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  return match;
}

/**
 * Builds a watch URL highlighting a specific YouTube comment via &lc=.
 * Omits lc when commentId is a synthetic DOM fallback ID.
 * When autoFocus is enabled, appends #cc-focus-comment (or #cc-reply-comment).
 * @param {string | null | undefined} videoId
 * @param {string | null | undefined} commentId
 * @param {boolean | { autoFocus?: boolean, reply?: boolean }} [options]
 * @returns {string}
 */
export function buildYouTubeCommentUrl(videoId, commentId, options = false) {
  const cleanVideoId = String(videoId || '').trim();
  if (!cleanVideoId) return '';
  const url = new URL('https://www.youtube.com/watch');
  url.searchParams.set('v', cleanVideoId);
  const cleanCommentId = String(commentId || '').trim();
  if (cleanCommentId && !cleanCommentId.startsWith('dom_')) {
    url.searchParams.set('lc', cleanCommentId);
  }
  const autoFocus = typeof options === 'boolean' ? options : Boolean(options?.autoFocus);
  const reply = typeof options === 'object' && options ? Boolean(options.reply) : false;
  if (autoFocus) {
    url.hash = reply ? 'cc-reply-comment' : 'cc-focus-comment';
  }
  return url.toString();
}
