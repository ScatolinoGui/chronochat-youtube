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

/**
 * Cleans a context snippet around a timestamp, stripping redundant boundary separators.
 * @param {string} raw
 * @returns {string}
 */
function cleanContextSnippet(raw) {
  return raw
    .replace(/^[\s\-–—:|•·.,/()\[\]]+/, '')
    .replace(/[\s\-–—:|•·/(\[]+$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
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
    // If timestamp is at the start or end of the line, strip the marker cleanly;
    // if embedded mid-sentence, keep the full sentence so reading context stays natural.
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
    return line.trim();
  }

  // Multiple timestamps on the same line: isolate slice from this timestamp to the next.
  const prevEnd = index > 0 ? lineMatches[index - 1].end : 0;
  const nextStart = index + 1 < lineMatches.length ? lineMatches[index + 1].start : line.length;

  const afterCurrent = cleanContextSnippet(line.slice(current.end, nextStart));
  if (afterCurrent) {
    return afterCurrent;
  }

  const beforeCurrent = cleanContextSnippet(line.slice(prevEnd, current.start));
  if (beforeCurrent) {
    return beforeCurrent;
  }

  return line.trim();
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

  for (const rawLine of lines) {
    const line = rawLine.trim();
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

    for (let i = 0; i < lineMatches.length; i += 1) {
      const item = lineMatches[i];
      const contextText = extractLineContext(line, lineMatches, i);
      const formatted = formatTimestamp(item.seconds);

      const existing = bySecond.get(item.seconds);
      if (!existing || contextText.length > existing.contextText.length) {
        bySecond.set(item.seconds, {
          timestampSec: item.seconds,
          timestampFormatted: formatted,
          rawMatch: item.raw,
          contextText,
          lineText: line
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
