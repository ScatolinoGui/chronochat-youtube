/**
 * Highlight cut detection and client-side NLE export utilities (YouTube Chapters,
 * CMX 3600 EDL, FCP7 XML xmeml v4, and UTF-8 BOM CSV).
 */

import { formatTimestamp, stripLeadingRedundantTimestamp } from './timestamp-parser.js';

export const SUPPORTED_FPS = Object.freeze([24, 25, 29.97, 30, 60]);
export const CUT_TOP_COUNT_OPTIONS = Object.freeze([5, 10, 15, 20, 30, 50]);

/**
 * Escapes XML special characters safely.
 * @param {unknown} value
 * @returns {string}
 */
export function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Escapes a CSV cell according to RFC 4180.
 * @param {unknown} value
 * @returns {string}
 */
export function escapeCsvCell(value) {
  const str = String(value ?? '').replace(/\r?\n/g, ' ');
  if (/[",]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Converts seconds into integer frame count for a given framerate.
 * @param {number} seconds
 * @param {number} [fps]
 * @returns {number}
 */
export function secondsToFrames(seconds, fps = 30) {
  const rate = Number(fps) > 0 ? Number(fps) : 30;
  const sec = Math.max(0, Number(seconds) || 0);
  return Math.max(0, Math.round(sec * rate));
}

/**
 * Converts seconds to SMPTE non-drop timecode HH:MM:SS:FF.
 * @param {number} seconds
 * @param {number} [fps]
 * @returns {string}
 */
export function secondsToSmpte(seconds, fps = 30) {
  const rate = Number(fps) > 0 ? Number(fps) : 30;
  const fpsBase = Math.max(1, Math.round(rate));
  const totalFrames = secondsToFrames(seconds, rate);
  const ff = totalFrames % fpsBase;
  const totalSec = Math.floor(totalFrames / fpsBase);
  const ss = totalSec % 60;
  const mm = Math.floor(totalSec / 60) % 60;
  const hh = Math.floor(totalSec / 3600);

  return [
    String(hh).padStart(2, '0'),
    String(mm).padStart(2, '0'),
    String(ss).padStart(2, '0'),
    String(ff).padStart(2, '0')
  ].join(':');
}

/**
 * Builds a clean, ~60-char suggested title from the top comment in a cluster.
 * @param {object | null | undefined} topEntry
 * @param {number} timestampSec
 * @returns {string}
 */
export function buildSuggestedCutTitle(topEntry, timestampSec) {
  if (!topEntry) {
    return `Pico ${formatTimestamp(timestampSec)}`;
  }
  const stripped = stripLeadingRedundantTimestamp(topEntry.text || '', topEntry.timestampSec ?? timestampSec);
  const normalized = stripped.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return `Pico ${formatTimestamp(timestampSec)}`;
  }

  const maxChars = 60;
  if (normalized.length <= maxChars) {
    return normalized;
  }

  const slice = normalized.slice(0, maxChars - 3);
  const lastSpace = slice.lastIndexOf(' ');
  const cut = lastSpace >= 28 ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[.,;:!?-]+$/, '')}...`;
}

function entryWeight(entry) {
  const likes = Math.max(0, Number(entry.likes) || 0);
  return 1 + Math.log10(1 + likes) * 2 + (entry.isCreatorHearted ? 3 : 0) + (entry.isPinned ? 4 : 0);
}

/**
 * Clusters timestamped comments into highlight cuts with non-overlapping gap enforcement.
 *
 * @param {Array<object>} entries
 * @param {object} [options]
 * @param {number} [options.peakWindowSec]
 * @param {number} [options.minPeakGapSec]
 * @param {number} [options.topCount]
 * @param {'chrono' | 'hype'} [options.sortBy]
 * @param {number} [options.preRollSec]
 * @param {number} [options.postRollSec]
 * @param {number | null} [options.videoDuration]
 * @returns {Array<{
 *   id: string,
 *   index: number,
 *   selected: boolean,
 *   timestampSec: number,
 *   timestampFormatted: string,
 *   inSec: number,
 *   outSec: number,
 *   score: number,
 *   commentCount: number,
 *   totalLikes: number,
 *   suggestedTitle: string,
 *   topComments: Array<object>
 * }>}
 */
/**
 * Computes minimum separation between consecutive peaks proportional to video duration:
 * ~45s on short videos (<30m), ~75s on 30m-1h, and 90s-120s on long 1h-5h+ videos.
 * @param {number | null | undefined} durationSec
 * @param {number | null | undefined} [explicitMinGap]
 * @returns {number}
 */
export function computeAdaptivePeakGapSec(durationSec, explicitMinGap = null) {
  const span = Number(durationSec);
  let adaptive = 45;
  if (Number.isFinite(span) && span >= 3600) {
    adaptive = Math.min(120, Math.max(90, Math.round(span * 0.008)));
  } else if (Number.isFinite(span) && span >= 1800) {
    adaptive = 75;
  }

  const explicit = Number(explicitMinGap);
  if (Number.isFinite(explicit) && explicit > 0) {
    return Math.max(adaptive, explicit);
  }
  return adaptive;
}

export function detectHighlightCuts(entries, options = {}) {
  if (!Array.isArray(entries) || entries.length === 0) {
    return [];
  }

  const sorted = entries
    .filter((e) => e && Number.isFinite(e.timestampSec) && e.timestampSec >= 0)
    .sort((a, b) => a.timestampSec - b.timestampSec);

  if (sorted.length === 0) return [];

  const finiteDuration = Number.isFinite(options.videoDuration) && options.videoDuration > 0
    ? Number(options.videoDuration)
    : null;
  const effectiveSpan = finiteDuration ?? sorted[sorted.length - 1].timestampSec;

  const peakWindowSec = Math.max(5, Number(options.peakWindowSec) || 25);
  const minPeakGapSec = computeAdaptivePeakGapSec(effectiveSpan, options.minPeakGapSec);
  const topCount = Math.max(1, Number(options.topCount) || 20);
  const sortBy = options.sortBy === 'hype' ? 'hype' : 'chrono';
  const preRollSec = Math.max(0, Number(options.preRollSec ?? 10));
  const postRollSec = Math.max(1, Number(options.postRollSec ?? 20));

  const halfWindow = peakWindowSec / 2;
  const candidates = [];
  const isLargeDataset = sorted.length > 2500;
  let left = 0;
  let right = 0;
  let runTotalLikes = 0;
  let runHeartedCount = 0;
  let runPinnedCount = 0;
  let lastBucketSec = -1;

  for (let i = 0; i < sorted.length; i += 1) {
    const centerSec = sorted[i].timestampSec;
    if (i > 0 && centerSec === sorted[i - 1].timestampSec) {
      continue;
    }
    // Step at 1-second resolution for dense chat logs so O(N) sliding window stays fast.
    if (isLargeDataset) {
      const bucketSec = Math.floor(centerSec);
      if (bucketSec === lastBucketSec) continue;
      lastBucketSec = bucketSec;
    }

    while (left < sorted.length && sorted[left].timestampSec < centerSec - halfWindow) {
      const removed = sorted[left];
      runTotalLikes -= Math.max(0, Number(removed.likes) || 0);
      if (removed.isCreatorHearted) runHeartedCount -= 1;
      if (removed.isPinned) runPinnedCount -= 1;
      left += 1;
    }
    while (right < sorted.length && sorted[right].timestampSec <= centerSec + halfWindow) {
      const added = sorted[right];
      runTotalLikes += Math.max(0, Number(added.likes) || 0);
      if (added.isCreatorHearted) runHeartedCount += 1;
      if (added.isPinned) runPinnedCount += 1;
      right += 1;
    }

    const clusterLen = right - left;
    if (clusterLen <= 0) continue;

    const score =
      Math.round(
        (clusterLen * 2 +
          Math.log10(1 + Math.max(0, runTotalLikes)) * 3 +
          runHeartedCount * 4 +
          runPinnedCount * 5) *
          10
      ) / 10;

    let anchorTimestamp = sorted[i].timestampSec;
    if (!isLargeDataset) {
      let bestWeight = -Infinity;
      let bestLikes = -Infinity;
      for (let k = left; k < right; k += 1) {
        const item = sorted[k];
        const w = entryWeight(item);
        const l = item.likes || 0;
        if (w > bestWeight || (w === bestWeight && l > bestLikes)) {
          bestWeight = w;
          bestLikes = l;
          anchorTimestamp = item.timestampSec;
        }
      }
    }

    candidates.push({
      timestampSec: anchorTimestamp,
      left,
      right,
      score,
      commentCount: clusterLen,
      totalLikes: Math.max(0, runTotalLikes)
    });
  }

  candidates.sort(
    (a, b) =>
      b.score - a.score ||
      b.totalLikes - a.totalLikes ||
      a.timestampSec - b.timestampSec
  );

  const picked = [];
  for (const cand of candidates) {
    if (picked.length >= topCount) break;
    const tooClose = picked.some((p) => Math.abs(p.timestampSec - cand.timestampSec) < minPeakGapSec);
    if (tooClose) continue;
    picked.push(cand);
  }

  if (sortBy === 'chrono') {
    picked.sort((a, b) => a.timestampSec - b.timestampSec || b.score - a.score);
  }

  return picked.map((p, idx) => {
    const rankedCluster = sorted.slice(p.left, p.right).sort((a, b) => {
      const diff = entryWeight(b) - entryWeight(a);
      if (diff !== 0) return diff;
      return (b.likes || 0) - (a.likes || 0);
    });

    const inSec = Math.max(0, Math.round(p.timestampSec - preRollSec));
    const rawOut = Math.round(p.timestampSec + postRollSec);
    const outSec = finiteDuration !== null
      ? Math.min(Math.round(finiteDuration), Math.max(inSec + 1, rawOut))
      : Math.max(inSec + 1, rawOut);

    const topComments = rankedCluster.slice(0, 3).map((c) => ({
      id: c.id,
      author: c.author || 'Anonymous',
      likes: c.likes || 0,
      likesFormatted: c.likesFormatted || String(c.likes || 0),
      timestampSec: c.timestampSec,
      timestampFormatted: c.timestampFormatted || formatTimestamp(c.timestampSec),
      cleanText: stripLeadingRedundantTimestamp(c.text || '', c.timestampSec)
    }));

    return {
      id: `cut_${Math.round(p.timestampSec)}_${idx}`,
      index: idx + 1,
      selected: true,
      timestampSec: p.timestampSec,
      timestampFormatted: formatTimestamp(p.timestampSec),
      inSec,
      outSec,
      score: p.score,
      commentCount: p.commentCount,
      totalLikes: p.totalLikes,
      suggestedTitle: buildSuggestedCutTitle(rankedCluster[0], p.timestampSec),
      topComments
    };
  });
}

function getSelectedSortedCuts(cuts, forceChrono = false) {
  const list = Array.isArray(cuts) ? cuts.filter((c) => c && c.selected !== false) : [];
  if (forceChrono) {
    return [...list].sort((a, b) => a.timestampSec - b.timestampSec);
  }
  return list;
}

function sanitizeEdlTitle(str) {
  return String(str || '')
    .replace(/[|\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Generates YouTube chapter timestamps ready to paste in a video description.
 * @param {Array<object>} cuts
 * @param {{ includeIntro?: boolean, introLabel?: string }} [options]
 * @returns {string}
 */
export function exportYouTubeChapters(cuts, options = {}) {
  const list = getSelectedSortedCuts(cuts, true);
  if (list.length === 0) return '';

  const includeIntro = options.includeIntro !== false;
  const introLabel = String(options.introLabel || 'Início').trim() || 'Início';
  const hasHours = list.some((c) => c.timestampSec >= 3600);
  const lines = [];

  if (includeIntro && list[0].timestampSec > 0) {
    lines.push(`${hasHours ? '0:00:00' : '0:00'} ${introLabel}`);
  }

  let prevFormatted = '';
  for (const cut of list) {
    const ts = formatTimestamp(cut.timestampSec);
    if (ts === prevFormatted) continue;
    prevFormatted = ts;
    const title = String(cut.suggestedTitle || `Corte ${ts}`).replace(/\r?\n/g, ' ').trim();
    lines.push(`${ts} ${title}`);
  }

  return lines.join('\n');
}

/**
 * Generates a CMX 3600 EDL file compatible with DaVinci Resolve and Adobe Premiere Pro.
 * Includes Resolve marker lines (|C:ResolveColorRed |M:... |D:1).
 * @param {Array<object>} cuts
 * @param {{ title?: string, fps?: number }} [options]
 * @returns {string}
 */
export function exportCmx3600Edl(cuts, options = {}) {
  const list = getSelectedSortedCuts(cuts, true);
  const fps = Number(options.fps) > 0 ? Number(options.fps) : 30;
  const title = sanitizeEdlTitle(options.title || 'ChronoChat Cuts') || 'ChronoChat Cuts';

  const lines = [
    `TITLE: ${title}`,
    'FCM: NON-DROP FRAME',
    ''
  ];

  list.forEach((cut, idx) => {
    const eventNum = String(idx + 1).padStart(3, '0');
    const inSec = Math.max(0, Number(cut.inSec) || 0);
    const outSec = Math.max(inSec + 1 / fps, Number(cut.outSec) || inSec + 10);
    const recIn = secondsToSmpte(inSec, fps);
    const recOut = secondsToSmpte(outSec, fps);
    const safeTitle = sanitizeEdlTitle(cut.suggestedTitle || `Cut ${eventNum}`);

    lines.push(`${eventNum}  AX       V     C        ${recIn} ${recOut} ${recIn} ${recOut}`);
    lines.push(`* FROM CLIP NAME: ${safeTitle}`);
    lines.push(`* COMMENT: Peak ${cut.timestampFormatted} | Likes: ${cut.totalLikes || 0} | Comments: ${cut.commentCount || 1}`);
    lines.push(`|C:ResolveColorRed |M:${safeTitle} |D:1`);
    lines.push('');
  });

  return lines.join('\n');
}

/**
 * Generates an FCP7 XML (<xmeml version="4">) timeline with sequence markers
 * for Adobe Premiere Pro and DaVinci Resolve.
 * @param {Array<object>} cuts
 * @param {{ title?: string, fps?: number, videoDuration?: number }} [options]
 * @returns {string}
 */
export function exportFcp7Xml(cuts, options = {}) {
  const list = getSelectedSortedCuts(cuts, true);
  const fps = Number(options.fps) > 0 ? Number(options.fps) : 30;
  const timebase = Math.max(1, Math.round(fps));
  const isNtsc = Math.abs(fps - 29.97) < 0.05 || Math.abs(fps - 23.976) < 0.05;
  const title = escapeXml(options.title || 'ChronoChat Cuts');

  let maxFrame = secondsToFrames(options.videoDuration || 0, fps);
  for (const cut of list) {
    const outFrame = secondsToFrames(cut.outSec ?? cut.timestampSec + 1, fps);
    if (outFrame > maxFrame) maxFrame = outFrame;
  }
  const durationFrames = Math.max(timebase * 10, maxFrame + timebase * 5);

  const markerXml = list
    .map((cut) => {
      const inFrame = secondsToFrames(cut.inSec ?? cut.timestampSec, fps);
      const outFrame = Math.max(inFrame + 1, secondsToFrames(cut.outSec ?? cut.timestampSec + 1, fps));
      const topBody = cut.topComments?.[0]?.cleanText || '';
      const comment = `Peak ${cut.timestampFormatted} | Likes: ${cut.totalLikes || 0} | Comments: ${cut.commentCount || 1}${topBody ? ` | ${topBody}` : ''}`;

      return [
        '    <marker>',
        `      <comment>${escapeXml(comment)}</comment>`,
        `      <name>${escapeXml(cut.suggestedTitle || cut.timestampFormatted)}</name>`,
        `      <in>${inFrame}</in>`,
        `      <out>${outFrame}</out>`,
        '    </marker>'
      ].join('\n');
    })
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE xmeml>',
    '<xmeml version="4">',
    '  <sequence id="chronochat-sequence">',
    `    <name>${title}</name>`,
    `    <duration>${durationFrames}</duration>`,
    '    <rate>',
    `      <timebase>${timebase}</timebase>`,
    `      <ntsc>${isNtsc ? 'TRUE' : 'FALSE'}</ntsc>`,
    '    </rate>',
    markerXml,
    '  </sequence>',
    '</xmeml>',
    ''
  ].join('\n');
}

/**
 * Generates a UTF-8 CSV with BOM so Excel opens PT-BR accents cleanly.
 * @param {Array<object>} cuts
 * @returns {string}
 */
export function exportCutsCsv(cuts) {
  const list = getSelectedSortedCuts(cuts, false);
  const header = [
    'Posicao',
    'Timestamp',
    'Inicio_Corte',
    'Fim_Corte',
    'Comentarios',
    'Likes',
    'Score',
    'Titulo_Sugerido',
    'Top_Comentario'
  ].join(',');

  const rows = list.map((cut, idx) => {
    const topComment = cut.topComments?.[0]?.cleanText || '';
    return [
      escapeCsvCell(idx + 1),
      escapeCsvCell(cut.timestampFormatted || formatTimestamp(cut.timestampSec)),
      escapeCsvCell(formatTimestamp(cut.inSec || 0)),
      escapeCsvCell(formatTimestamp(cut.outSec || cut.timestampSec || 0)),
      escapeCsvCell(cut.commentCount || 1),
      escapeCsvCell(cut.totalLikes || 0),
      escapeCsvCell(cut.score || 0),
      escapeCsvCell(cut.suggestedTitle || ''),
      escapeCsvCell(topComment)
    ].join(',');
  });

  return `\uFEFF${[header, ...rows].join('\n')}`;
}
