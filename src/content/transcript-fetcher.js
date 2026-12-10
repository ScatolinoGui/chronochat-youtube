/**
 * On-demand first-party YouTube transcript fetcher and binary-search snippet extractor.
 *
 * - Reads captionTracks from the active player via page-bridge.js (GET_CAPTION_TRACKS).
 * - Selects the best manual or automatic (ASR) track and fetches same-origin json3 (with XML fallback).
 * - Decodes HTML/XML entities safely without innerHTML and caches per videoId in memory.
 */

import { logger } from '../shared/defaults.js';
import { sanitizeHttpsUrl, sanitizePlainText } from '../shared/timestamp-parser.js';
import { callPageBridge } from './comment-fetcher.js';

const MAX_TRANSCRIPT_CACHE = 10;
const transcriptCache = new Map();

const NAMED_HTML_ENTITIES = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: '\'',
  '#39': '\'',
  nbsp: ' '
});

/**
 * Decodes common XML/HTML character entities safely without touching innerHTML.
 * @param {string} raw
 * @returns {string}
 */
export function decodeHtmlEntitiesSafe(raw) {
  if (typeof raw !== 'string' || !raw) return '';
  return raw.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (full, entity) => {
    const key = String(entity);
    if (Object.prototype.hasOwnProperty.call(NAMED_HTML_ENTITIES, key)) {
      return NAMED_HTML_ENTITIES[key];
    }
    const lower = key.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(NAMED_HTML_ENTITIES, lower)) {
      return NAMED_HTML_ENTITIES[lower];
    }
    if (key.startsWith('#x') || key.startsWith('#X')) {
      const cp = Number.parseInt(key.slice(2), 16);
      if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) {
        return String.fromCodePoint(cp);
      }
      return full;
    }
    if (key.startsWith('#')) {
      const cp = Number.parseInt(key.slice(1), 10);
      if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) {
        return String.fromCodePoint(cp);
      }
      return full;
    }
    return full;
  });
}

function cleanCueText(raw) {
  const withoutTags = String(raw || '').replace(/<[^>]+>/g, '');
  const decoded = decodeHtmlEntitiesSafe(withoutTags);
  return sanitizePlainText(decoded)
    .replace(/\u200b/g, '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeLangPrefix(lang) {
  return String(lang || '').trim().toLowerCase().split(/[-_]/)[0];
}

/**
 * Selects the best caption track prioritizing active player track, then manual tracks before ASR.
 * @param {Array<{ baseUrl: string, languageCode?: string, kind?: string }>} tracks
 * @param {{ videoLanguage?: string | null, uiLanguage?: string | null, activePlayerTrack?: object | null }} [options]
 * @returns {object | null}
 */
export function selectBestCaptionTrack(tracks, options = {}) {
  if (!Array.isArray(tracks) || tracks.length === 0) return null;

  const validTracks = tracks.filter((tr) => {
    const safe = sanitizeHttpsUrl(tr?.baseUrl);
    if (!safe) return false;
    try {
      const parsed = new URL(safe);
      return parsed.hostname === 'youtube.com' || parsed.hostname.endsWith('.youtube.com');
    } catch {
      return false;
    }
  });
  if (validTracks.length === 0) return null;

  const active = options.activePlayerTrack;
  if (active?.languageCode) {
    const exactActive = validTracks.find(
      (tr) => tr.languageCode === active.languageCode && (tr.kind || '') === (active.kind || '')
    );
    if (exactActive) return exactActive;
    const prefixActive = validTracks.find(
      (tr) => normalizeLangPrefix(tr.languageCode) === normalizeLangPrefix(active.languageCode)
    );
    if (prefixActive) return prefixActive;
  }

  const videoPrefix = normalizeLangPrefix(options.videoLanguage);
  const uiPrefix = normalizeLangPrefix(options.uiLanguage);

  const scoreTrack = (tr) => {
    const isAsr = tr.kind === 'asr';
    const langPrefix = normalizeLangPrefix(tr.languageCode);
    let score = isAsr ? 0 : 100;
    if (videoPrefix && langPrefix === videoPrefix) score += 40;
    else if (uiPrefix && langPrefix === uiPrefix) score += 25;
    else if (langPrefix === 'en') score += 10;
    return score;
  };

  return [...validTracks].sort((a, b) => scoreTrack(b) - scoreTrack(a))[0] || null;
}

/**
 * Builds a safe YouTube timedtext URL with the requested format ('json3' or XML default).
 * @param {string} baseUrl
 * @param {'json3' | 'xml'} [format]
 * @returns {string | null}
 */
export function buildCaptionTrackUrl(baseUrl, format = 'json3') {
  const safe = sanitizeHttpsUrl(baseUrl);
  if (!safe) return null;
  try {
    const url = new URL(safe);
    if (url.hostname !== 'youtube.com' && !url.hostname.endsWith('.youtube.com')) {
      return null;
    }
    if (format === 'json3') {
      url.searchParams.set('fmt', 'json3');
    } else {
      url.searchParams.delete('fmt');
    }
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * Parses YouTube `fmt=json3` timedtext response into sorted transcript segments.
 * @param {object} jsonData
 * @returns {Array<{ startSec: number, endSec: number, durationSec: number, text: string }>}
 */
export function parseJson3Transcript(jsonData) {
  const events = jsonData?.events;
  if (!Array.isArray(events) || events.length === 0) return [];

  const segments = [];
  for (const ev of events) {
    if (!ev || !Array.isArray(ev.segs) || ev.segs.length === 0) continue;
    const rawText = ev.segs.map((s) => (typeof s?.utf8 === 'string' ? s.utf8 : '')).join('');
    const text = cleanCueText(rawText);
    if (!text) continue;

    const startMs = Number(ev.tStartMs);
    if (!Number.isFinite(startMs) || startMs < 0) continue;
    const rawDurMs = Number(ev.dDurationMs);
    const durationSec = Number.isFinite(rawDurMs) && rawDurMs > 0 ? rawDurMs / 1000 : 2.5;
    const startSec = startMs / 1000;

    segments.push({
      startSec,
      durationSec,
      endSec: startSec + durationSec,
      text
    });
  }

  segments.sort((a, b) => a.startSec - b.startSec);
  return segments;
}

/**
 * Parses both YouTube XML formats:
 * 1) Classic `<text start="sec" dur="sec">...</text>`
 * 2) TimedText v3 (srv3) `<p t="ms" d="ms"><s>...</s></p>`
 * @param {string} xmlText
 * @returns {Array<{ startSec: number, endSec: number, durationSec: number, text: string }>}
 */
export function parseXmlTranscript(xmlText) {
  if (typeof xmlText !== 'string' || (!xmlText.includes('<text') && !xmlText.includes('<p'))) {
    return [];
  }

  const segments = [];
  const textTagRe = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
  let match;
  while ((match = textTagRe.exec(xmlText)) !== null) {
    const attrs = match[1] || '';
    const startMatch = attrs.match(/\bstart=["']([^"']+)["']/i);
    if (!startMatch) continue;
    const startSec = Number.parseFloat(startMatch[1]);
    if (!Number.isFinite(startSec) || startSec < 0) continue;

    const durMatch = attrs.match(/\bdur=["']([^"']+)["']/i);
    const rawDur = durMatch ? Number.parseFloat(durMatch[1]) : 2.5;
    const durationSec = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : 2.5;

    const text = cleanCueText(match[2] || '');
    if (!text) continue;

    segments.push({
      startSec,
      durationSec,
      endSec: startSec + durationSec,
      text
    });
  }

  if (segments.length === 0 && xmlText.includes('<p')) {
    const pTagRe = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
    while ((match = pTagRe.exec(xmlText)) !== null) {
      const attrs = match[1] || '';
      const tMatch = attrs.match(/\bt=["']([^"']+)["']/i);
      if (!tMatch) continue;
      const startMs = Number.parseFloat(tMatch[1]);
      if (!Number.isFinite(startMs) || startMs < 0) continue;

      const dMatch = attrs.match(/\bd=["']([^"']+)["']/i);
      const rawDurMs = dMatch ? Number.parseFloat(dMatch[1]) : 2500;
      const durationSec = Number.isFinite(rawDurMs) && rawDurMs > 0 ? rawDurMs / 1000 : 2.5;

      const innerXml = match[2] || '';
      const sMatches = [...innerXml.matchAll(/<s\b[^>]*>([\s\S]*?)<\/s>/gi)];
      const rawJoined = sMatches.length > 0 ? sMatches.map((m) => m[1] || '').join('') : innerXml;
      const text = cleanCueText(rawJoined);
      if (!text) continue;

      const startSec = startMs / 1000;
      segments.push({
        startSec,
        durationSec,
        endSec: startSec + durationSec,
        text
      });
    }
  }

  segments.sort((a, b) => a.startSec - b.startSec);
  return segments;
}

function parseVttTimeToSec(token) {
  const clean = String(token || '').trim().replace(',', '.');
  const parts = clean.split(':');
  if (parts.length < 2 || parts.length > 3) return NaN;
  const nums = parts.map((p) => Number.parseFloat(p));
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) return NaN;
  if (nums.length === 3) return nums[0] * 3600 + nums[1] * 60 + nums[2];
  return nums[0] * 60 + nums[1];
}

/**
 * Parses WebVTT (`WEBVTT`, `HH:MM:SS.mmm --> HH:MM:SS.mmm`) transcripts safely.
 * @param {string} vttText
 * @returns {Array<{ startSec: number, endSec: number, durationSec: number, text: string }>}
 */
export function parseVttTranscript(vttText) {
  if (typeof vttText !== 'string' || !vttText.includes('-->')) return [];

  const lines = vttText.replace(/\r\n/g, '\n').split('\n');
  const segments = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line.includes('-->')) continue;

    const [startRaw, endPartRaw] = line.split('-->');
    const endRaw = String(endPartRaw || '').trim().split(/\s+/)[0];
    const startSec = parseVttTimeToSec(startRaw);
    const endSec = parseVttTimeToSec(endRaw);
    if (!Number.isFinite(startSec) || startSec < 0) continue;

    const cueLines = [];
    while (i + 1 < lines.length && lines[i + 1].trim() !== '') {
      i += 1;
      cueLines.push(lines[i].trim());
    }

    const text = cleanCueText(cueLines.join(' '));
    if (!text) continue;

    const safeEnd = Number.isFinite(endSec) && endSec > startSec ? endSec : startSec + 2.5;
    segments.push({
      startSec,
      durationSec: safeEnd - startSec,
      endSec: safeEnd,
      text
    });
  }

  segments.sort((a, b) => a.startSec - b.startSec);
  return segments;
}

/**
 * Extracts transcript segments from InnerTube `/youtubei/v1/get_transcript` payloads.
 * Supports `transcriptSegmentRenderer` (`startMs`, `endMs`, `snippet.runs`) and
 * `transcriptCueRenderer` (`startOffsetMs`, `durationMs`, `cue`).
 * @param {object} jsonData
 * @returns {Array<{ startSec: number, endSec: number, durationSec: number, text: string }>}
 */
export function parseGetTranscriptResponse(jsonData) {
  if (!jsonData || typeof jsonData !== 'object') return [];

  const segments = [];
  const queue = [jsonData];
  const visited = new Set();
  let steps = 0;

  while (queue.length > 0 && steps < 10000) {
    steps += 1;
    const curr = queue.shift();
    if (!curr || typeof curr !== 'object' || visited.has(curr)) continue;
    visited.add(curr);

    const segRenderer = curr.transcriptSegmentRenderer;
    if (segRenderer && typeof segRenderer === 'object') {
      const startMs = Number(segRenderer.startMs);
      const endMs = Number(segRenderer.endMs);
      const runs = segRenderer.snippet?.runs;
      const rawText = Array.isArray(runs)
        ? runs.map((r) => (typeof r?.text === 'string' ? r.text : '')).join('')
        : String(segRenderer.snippet?.simpleText || '');
      const text = cleanCueText(rawText);
      if (Number.isFinite(startMs) && startMs >= 0 && text) {
        const startSec = startMs / 1000;
        const endSec = Number.isFinite(endMs) && endMs > startMs ? endMs / 1000 : startSec + 2.5;
        segments.push({
          startSec,
          endSec,
          durationSec: endSec - startSec,
          text
        });
      }
      continue;
    }

    const cueRenderer = curr.transcriptCueRenderer;
    if (cueRenderer && typeof cueRenderer === 'object') {
      const startMs = Number(cueRenderer.startOffsetMs);
      const durMs = Number(cueRenderer.durationMs);
      const runs = cueRenderer.cue?.runs;
      const rawText = Array.isArray(runs)
        ? runs.map((r) => (typeof r?.text === 'string' ? r.text : '')).join('')
        : String(cueRenderer.cue?.simpleText || '');
      const text = cleanCueText(rawText);
      if (Number.isFinite(startMs) && startMs >= 0 && text) {
        const durationSec = Number.isFinite(durMs) && durMs > 0 ? durMs / 1000 : 2.5;
        const startSec = startMs / 1000;
        segments.push({
          startSec,
          durationSec,
          endSec: startSec + durationSec,
          text
        });
      }
      continue;
    }

    if (Array.isArray(curr)) {
      for (const item of curr) {
        if (item && typeof item === 'object') queue.push(item);
      }
    } else {
      for (const val of Object.values(curr)) {
        if (val && typeof val === 'object') queue.push(val);
      }
    }
  }

  segments.sort((a, b) => a.startSec - b.startSec);
  return segments;
}

/**
 * Binary search for the first segment index whose `startSec >= targetSec`.
 * Assumes `segments` are sorted ascending by `startSec`.
 */
function lowerBoundSegmentsByStart(segments, targetSec) {
  let lo = 0;
  let hi = segments.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (segments[mid].startSec < targetSec) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Extracts spoken transcript around `centerSec` using O(log n) binary search.
 * Deduplicates consecutive repeated ASR cue lines cleanly.
 * @param {Array<{ startSec: number, endSec: number, text: string }>} segments
 * @param {number} centerSec
 * @param {number} [windowBeforeSec]
 * @param {number} [windowAfterSec]
 * @returns {{ text: string, segmentCount: number, startSec: number, endSec: number }}
 */
export function getTranscriptSnippet(segments, centerSec, windowBeforeSec = 15, windowAfterSec = 15) {
  if (!Array.isArray(segments) || segments.length === 0 || !Number.isFinite(centerSec)) {
    return { text: '', segmentCount: 0, startSec: 0, endSec: 0 };
  }

  const fromSec = Math.max(0, centerSec - Math.max(0, windowBeforeSec));
  const toSec = Math.max(fromSec, centerSec + Math.max(0, windowAfterSec));

  let idx = lowerBoundSegmentsByStart(segments, fromSec);
  // Look back up to a few preceding cues that started before `fromSec` but overlap into the window.
  const lookbackFloor = Math.max(0, idx - 8);
  while (idx > lookbackFloor && segments[idx - 1].endSec >= fromSec) {
    idx -= 1;
  }

  const picked = [];
  let minStart = Infinity;
  let maxEnd = 0;
  let prevLineNorm = '';

  for (let i = idx; i < segments.length; i += 1) {
    const seg = segments[i];
    if (seg.startSec > toSec) break;
    if (seg.endSec < fromSec) continue;

    const line = String(seg.text || '').trim();
    if (!line) continue;

    const norm = line.toLowerCase();
    if (norm === prevLineNorm) continue;
    prevLineNorm = norm;

    picked.push(line);
    if (seg.startSec < minStart) minStart = seg.startSec;
    if (seg.endSec > maxEnd) maxEnd = seg.endSec;
  }

  const text = picked.join(' ').replace(/\s+/g, ' ').trim();
  return {
    text,
    segmentCount: picked.length,
    startSec: Number.isFinite(minStart) ? minStart : fromSec,
    endSec: maxEnd || toSec
  };
}

function setTranscriptCache(videoId, record) {
  if (transcriptCache.has(videoId)) {
    transcriptCache.delete(videoId);
  }
  transcriptCache.set(videoId, record);
  while (transcriptCache.size > MAX_TRANSCRIPT_CACHE) {
    const oldestKey = transcriptCache.keys().next().value;
    transcriptCache.delete(oldestKey);
  }
}

/**
 * Fetches and caches the transcript for `videoId` on demand via MAIN-world page-bridge.js
 * (`/youtubei/v1/get_transcript` primary, `captionTracks` inside MAIN world fallback).
 * Never throws; returns `{ available: false, segments: [], reason }` when absent.
 * @param {string} videoId
 * @param {{ preferredLanguage?: string, signal?: AbortSignal }} [options]
 * @returns {Promise<{ available: boolean, languageCode: string, isAutoGenerated: boolean, segments: Array<object>, strategy?: string | null, reason?: string | null }>}
 */
export async function fetchVideoTranscript(videoId, options = {}) {
  const empty = {
    available: false,
    languageCode: '',
    isAutoGenerated: false,
    segments: [],
    strategy: null,
    reason: 'MISSING_VIDEO_ID'
  };
  if (!videoId) return empty;

  if (transcriptCache.has(videoId)) {
    const cached = transcriptCache.get(videoId);
    setTranscriptCache(videoId, cached);
    logger.debug(
      'transcript',
      `Cache hit for ${videoId}: strategy=${cached.strategy || 'cache'}, segments=${cached.segments?.length || 0}`
    );
    return cached;
  }

  const signal = options.signal;
  try {
    const bridgeRes = await callPageBridge(
      'GET_TRANSCRIPT_SEGMENTS',
      {
        videoId,
        preferredLanguage: options.preferredLanguage || ''
      },
      signal
    );

    const segments = Array.isArray(bridgeRes?.segments)
      ? bridgeRes.segments.filter((s) => s && typeof s.text === 'string' && s.text.trim())
      : [];

    const result = {
      available: Boolean(bridgeRes?.available && segments.length > 0),
      trackLabel: String(bridgeRes?.trackLabel || ''),
      languageCode: String(bridgeRes?.languageCode || ''),
      isAutoGenerated: Boolean(bridgeRes?.isAutoGenerated),
      segments,
      attempts: Array.isArray(bridgeRes?.attempts) ? bridgeRes.attempts : [],
      strategy: bridgeRes?.strategy || null,
      reason: bridgeRes?.reason || null,
      status: bridgeRes?.status ?? null
    };

    if (result.attempts.length > 0) {
      logger.debug(
        'transcript',
        `Attempts for ${videoId}:`,
        result.attempts.map((a) => `${a.attempt}[status=${a.status ?? 'N/A'},bytes=${a.bytes},ok=${a.ok}]`).join(' -> ')
      );
    }

    if (result.available) {
      setTranscriptCache(videoId, result);
      logger.debug(
        'transcript',
        `Loaded transcript for ${videoId}: strategy=${result.strategy}, segments=${result.segments.length}, track=${result.trackLabel || result.languageCode || 'auto'}, auto=${result.isAutoGenerated}`
      );
    } else {
      logger.debug(
        'transcript',
        `Transcript unavailable for ${videoId}: reason=${result.reason || 'UNKNOWN'}, status=${result.status ?? 'N/A'}`
      );
    }

    return result;
  } catch (err) {
    if (err?.name === 'AbortError' || signal?.aborted) {
      throw err;
    }
    logger.debug('transcript', `Could not load transcript for ${videoId}:`, err?.message || err);
    return { ...empty, reason: err?.message || 'BRIDGE_ERROR' };
  }
}

/**
 * Clears cached transcripts (for SPA cleanup or tests).
 * @param {string} [videoId]
 */
export function clearTranscriptCache(videoId) {
  if (videoId) {
    transcriptCache.delete(videoId);
  } else {
    transcriptCache.clear();
  }
}
