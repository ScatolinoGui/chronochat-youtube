/**
 * Local HTML5 Canvas screenshot capture combining the current YouTube <video> frame
 * and a rendered comment card (plus optional discreet footer watermark).
 */

import { logger } from '../shared/defaults.js';
import { t } from '../shared/i18n.js';
import { formatTimestamp, sanitizeHttpsUrl, stripLeadingRedundantTimestamp } from '../shared/timestamp-parser.js';

const AVATAR_TIMEOUT_MS = 1200;

/**
 * Scales video frame dimensions proportionally into [maxWidth x maxHeight].
 * @param {number} videoWidth
 * @param {number} videoHeight
 * @param {number} [maxWidth]
 * @param {number} [maxHeight]
 * @returns {{ width: number, height: number }}
 */
export function computeTargetCanvasSize(videoWidth, videoHeight, maxWidth = 1920, maxHeight = 1080) {
  const w = Number(videoWidth);
  const h = Number(videoHeight);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    return { width: 1280, height: 720 };
  }
  const scale = Math.min(1, maxWidth / w, maxHeight / h);
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale))
  };
}

/**
 * Builds a sanitized screenshot filename: chronochat-{videoId}-{H-MM-SS}.{ext}.
 * @param {{ videoId?: string | null, timestampSec?: number, format?: string }} params
 * @returns {string}
 */
export function buildScreenshotFilename({ videoId, timestampSec, format = 'png' }) {
  const safeVid = String(videoId || 'video').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'video';
  const ts = formatTimestamp(Math.max(0, Number(timestampSec) || 0)).replace(/:/g, '-');
  const ext = format === 'jpeg' ? 'jpg' : 'png';
  return `chronochat-${safeVid}-${ts}.${ext}`;
}

/**
 * Wraps multi-line text cleanly for Canvas 2D using a caller-provided width measurer.
 * @param {(text: string) => number} measureWidthFn
 * @param {string} text
 * @param {number} maxWidth
 * @param {number} [maxLines]
 * @returns {string[]}
 */
export function wrapCanvasText(measureWidthFn, text, maxWidth, maxLines = 6) {
  const clean = String(text || '').trim();
  if (!clean) return [''];
  const limitWidth = Math.max(40, Number(maxWidth) || 300);
  const lineCap = Math.max(1, Number(maxLines) || 6);
  const paragraphs = clean.split(/\r?\n/);
  const lines = [];
  let truncated = false;

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) continue;
    const words = trimmed.split(/\s+/);
    let current = '';

    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (measureWidthFn(candidate) <= limitWidth) {
        current = candidate;
        continue;
      }

      if (current) {
        lines.push(current);
        current = '';
        if (lines.length >= lineCap) {
          truncated = true;
          break;
        }
      }

      // Split single oversized token when narrower width is exceeded.
      if (measureWidthFn(word) > limitWidth) {
        let chunk = '';
        for (const ch of word) {
          if (measureWidthFn(chunk + ch) > limitWidth && chunk) {
            lines.push(chunk);
            chunk = ch;
            if (lines.length >= lineCap) {
              truncated = true;
              break;
            }
          } else {
            chunk += ch;
          }
        }
        current = truncated ? '' : chunk;
        if (truncated) break;
      } else {
        current = word;
      }
    }

    if (truncated) break;
    if (current) {
      lines.push(current);
      if (lines.length >= lineCap) {
        if (paragraphs.indexOf(para) < paragraphs.length - 1) {
          truncated = true;
        }
        break;
      }
    }
  }

  if (lines.length === 0) return [''];
  if (truncated && lines.length > 0) {
    let last = lines[lines.length - 1];
    while (last.length > 1 && measureWidthFn(`${last}...`) > limitWidth) {
      last = last.slice(0, -1);
    }
    lines[lines.length - 1] = `${last}...`;
  }
  return lines;
}

/**
 * Computes card (x, y) on the canvas from 3x3 preset, spotlight mode, or custom %.
 * @param {{
 *   positionPreset: string,
 *   customPosition?: { xPercent?: number, yPercent?: number },
 *   displayMode?: string,
 *   canvasWidth: number,
 *   canvasHeight: number,
 *   cardWidth: number,
 *   cardHeight: number,
 *   margin?: number,
 *   bottomReserve?: number
 * }} params
 * @returns {{ x: number, y: number }}
 */
export function resolveCardRect({
  positionPreset,
  customPosition,
  displayMode,
  canvasWidth,
  canvasHeight,
  cardWidth,
  cardHeight,
  margin = 24,
  bottomReserve = 0
}) {
  const usableBottom = Math.max(margin + cardHeight, canvasHeight - margin - bottomReserve);
  const maxX = Math.max(margin, canvasWidth - cardWidth - margin);
  const maxY = Math.max(margin, usableBottom - cardHeight);

  if (displayMode === 'spotlight') {
    return {
      x: Math.round((canvasWidth - cardWidth) / 2),
      y: Math.round(maxY)
    };
  }

  if (positionPreset === 'custom' && customPosition) {
    const rawX = ((Number(customPosition.xPercent) || 4) / 100) * canvasWidth;
    const rawY = ((Number(customPosition.yPercent) || 74) / 100) * canvasHeight;
    return {
      x: Math.round(Math.min(maxX, Math.max(margin, rawX))),
      y: Math.round(Math.min(maxY, Math.max(margin, rawY)))
    };
  }

  const preset = positionPreset || 'bottom-left';
  let x = margin;
  if (preset.endsWith('center')) {
    x = Math.round((canvasWidth - cardWidth) / 2);
  } else if (preset.endsWith('right')) {
    x = maxX;
  }

  let y = maxY;
  if (preset.startsWith('top')) {
    y = margin;
  } else if (preset.startsWith('middle')) {
    y = Math.round((canvasHeight - cardHeight - bottomReserve) / 2);
  }

  return {
    x: Math.round(Math.min(maxX, Math.max(margin, x))),
    y: Math.round(Math.min(maxY, Math.max(margin, y)))
  };
}

function toRgba(hexOrColor, opacity) {
  const alpha = Math.min(1, Math.max(0, Number(opacity) ?? 0.8));
  if (typeof hexOrColor !== 'string') return `rgba(15, 18, 29, ${alpha})`;
  const hex = hexOrColor.trim();
  const full = /^#([0-9a-f]{6})$/i.exec(hex);
  if (full) {
    const num = parseInt(full[1], 16);
    return `rgba(${(num >> 16) & 255}, ${(num >> 8) & 255}, ${num & 255}, ${alpha})`;
  }
  const short = /^#([0-9a-f]{3})$/i.exec(hex);
  if (short) {
    const r = parseInt(short[1][0] + short[1][0], 16);
    const g = parseInt(short[1][1] + short[1][1], 16);
    const b = parseInt(short[1][2] + short[1][2], 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  return hex;
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/**
 * Loads an avatar URL with crossOrigin='anonymous' so Canvas export is never tainted.
 * Returns null immediately on timeout, network error, or missing CORS headers.
 * @param {string | null | undefined} avatarUrl
 * @returns {Promise<HTMLImageElement | null>}
 */
function loadCorsSafeAvatar(avatarUrl) {
  const safeUrl = sanitizeHttpsUrl(avatarUrl);
  if (!safeUrl || typeof Image === 'undefined') {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    let settled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.referrerPolicy = 'no-referrer';

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      resolve(result);
    };

    const timer = setTimeout(() => finish(null), AVATAR_TIMEOUT_MS);
    img.onload = () => finish(img.naturalWidth > 0 ? img : null);
    img.onerror = () => finish(null);
    img.src = safeUrl;
  });
}

function drawVectorHeart(ctx, cx, cy, size, color) {
  const s = size / 2;
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(cx, cy + s * 0.7);
  ctx.bezierCurveTo(cx - s * 1.3, cy - s * 0.1, cx - s * 0.9, cy - s * 1.05, cx, cy - s * 0.35);
  ctx.bezierCurveTo(cx + s * 0.9, cy - s * 1.05, cx + s * 1.3, cy - s * 0.1, cx, cy + s * 0.7);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawVectorPin(ctx, cx, cy, size, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.6;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(cx, cy - size * 0.15, size * 0.25, 0, Math.PI * 2);
  ctx.moveTo(cx, cy + size * 0.1);
  ctx.lineTo(cx, cy + size * 0.52);
  ctx.stroke();
  ctx.restore();
}

function drawVectorThumb(ctx, x, y, size, color) {
  ctx.save();
  ctx.fillStyle = color;
  const s = size;
  ctx.fillRect(x, y + s * 0.38, s * 0.28, s * 0.56);
  ctx.beginPath();
  ctx.moveTo(x + s * 0.34, y + s * 0.38);
  ctx.lineTo(x + s * 0.55, y + s * 0.05);
  ctx.lineTo(x + s * 0.7, y + s * 0.05);
  ctx.lineTo(x + s * 0.65, y + s * 0.35);
  ctx.lineTo(x + s * 0.96, y + s * 0.35);
  ctx.lineTo(x + s * 0.88, y + s * 0.94);
  ctx.lineTo(x + s * 0.34, y + s * 0.94);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function flashPlayerBorder(playerEl) {
  if (!playerEl || typeof document === 'undefined') return;
  const flash = document.createElement('div');
  flash.style.cssText = [
    'position:absolute',
    'inset:0',
    'pointer-events:none',
    'z-index:220',
    'border:3px solid rgba(255,255,255,0.85)',
    'background:rgba(255,255,255,0.12)',
    'transition:opacity 280ms ease',
    'opacity:1'
  ].join(';');
  playerEl.appendChild(flash);
  requestAnimationFrame(() => {
    flash.style.opacity = '0';
  });
  setTimeout(() => flash.remove(), 320);
}

function canvasToBlob(canvas, mimeType, quality) {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            reject(new Error('Failed to encode canvas image'));
            return;
          }
          resolve(blob);
        },
        mimeType,
        quality
      );
    } catch (err) {
      reject(err);
    }
  });
}

function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function getWatchVideoTitle() {
  const titleNode =
    document.querySelector('h1.ytd-watch-metadata yt-formatted-string') ||
    document.querySelector('#title h1 yt-formatted-string');
  const raw = titleNode?.textContent?.trim() || document.title.replace(/\s*-\s*YouTube$/i, '').trim();
  return raw;
}

/**
 * Captures the current video frame + styled comment card and executes copy/download.
 *
 * @param {object} params
 * @param {HTMLVideoElement} params.videoEl
 * @param {HTMLElement} params.playerEl
 * @param {object} params.entry
 * @param {object} params.settings
 * @param {string | null} params.videoId
 * @param {(msg: string) => void} [params.onToast]
 * @returns {Promise<{ ok: boolean, copied?: boolean, downloaded?: boolean, reason?: string }>}
 */
export async function captureCommentScreenshot({
  videoEl,
  playerEl,
  entry,
  settings,
  videoId,
  onToast
}) {
  const lang = settings?.language || 'pt-BR';
  if (!videoEl || !entry) {
    onToast?.(t('toastScreenshotNoComment', {}, lang));
    return { ok: false, reason: 'missing' };
  }

  const { width, height } = computeTargetCanvasSize(videoEl.videoWidth, videoEl.videoHeight, 1920, 1080);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { ok: false, reason: 'no-context' };
  }

  // 1. Draw current <video> frame cleanly and fail fast on DRM-tainted pixels.
  try {
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(videoEl, 0, 0, width, height);
    ctx.getImageData(0, 0, 1, 1);
  } catch (err) {
    logger.warn('screenshot', 'Video frame protected or tainted:', err);
    onToast?.(t('toastScreenshotDrmError', {}, lang));
    return { ok: false, reason: 'drm' };
  }

  // 2. Load avatar safely (CORS anonymous + short timeout, fallback to monogram).
  const avatarImg = settings.showAvatar ? await loadCorsSafeAvatar(entry.avatarUrl) : null;

  // 3. Measure & draw comment card using configured theme/typography.
  const scale = Math.max(0.72, width / 1280);
  const fontSizePx = Math.round((Number(settings.fontSize) || 13) * 1.28 * scale);
  const lineHeight = Math.round(fontSizePx * 1.42);
  const fontFamily = settings.fontFamily || 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  const accentColor = settings.accentColor || '#ff3b5c';
  const textColor = settings.textColor || '#f8fafc';
  const bgColor = toRgba(settings.bgColor || '#0f121d', settings.bgOpacity ?? 0.8);
  const borderColor = settings.borderColor || 'rgba(255,255,255,0.16)';
  const borderWidth = Math.max(0, Number(settings.borderWidth) ?? 1) * scale;
  const padX = Math.round(16 * scale);
  const padY = Math.round(13 * scale);
  const baseCardWidth = Math.round((Number(settings.maxWidth) || 380) * 1.25 * scale);
  const cardWidth = Math.min(width - Math.round(48 * scale), Math.max(Math.round(280 * scale), baseCardWidth));
  const innerWidth = cardWidth - padX * 2;

  const displayText =
    settings.stripLeadingTimestamp !== false
      ? stripLeadingRedundantTimestamp(entry.text || '', entry.timestampSec) || entry.text || ''
      : (entry.lineText || entry.text || '');

  ctx.font = `400 ${fontSizePx}px ${fontFamily}`;
  const bodyLines = wrapCanvasText(
    (str) => ctx.measureText(str).width,
    displayText,
    innerWidth,
    8
  );

  const hasHeader =
    settings.showAvatar ||
    settings.showTimestampBadge ||
    settings.showAuthor ||
    (settings.showLikes && entry.likes > 0) ||
    (settings.showPinnedBadge && entry.isPinned) ||
    (settings.showCreatorHeart && entry.isCreatorHearted);

  const avatarSize = Math.round(26 * scale);
  const headerHeight = hasHeader ? Math.round(Math.max(avatarSize, fontSizePx * 1.35) + 9 * scale) : 0;
  const cardHeight = padY * 2 + headerHeight + bodyLines.length * lineHeight;
  const borderRadius =
    settings.displayMode === 'pill'
      ? Math.round(Math.min(cardHeight / 2, 32 * scale))
      : Math.round((Number(settings.borderRadius) ?? 14) * scale);

  const watermarkHeight = settings.screenshotWatermark ? Math.round(34 * scale) : 0;
  const { x, y } = resolveCardRect({
    positionPreset: settings.positionPreset || 'bottom-left',
    customPosition: settings.customPosition,
    displayMode: settings.displayMode,
    canvasWidth: width,
    canvasHeight: height,
    cardWidth,
    cardHeight,
    margin: Math.round(24 * scale),
    bottomReserve: watermarkHeight
  });

  // Card shadow & background
  ctx.save();
  ctx.shadowColor = `rgba(0, 0, 0, ${Math.min(0.85, (Number(settings.shadowIntensity) ?? 0.45) * 1.2)})`;
  ctx.shadowBlur = Math.round(22 * scale);
  ctx.shadowOffsetY = Math.round(6 * scale);
  drawRoundedRect(ctx, x, y, cardWidth, cardHeight, borderRadius);
  ctx.fillStyle = bgColor;
  ctx.fill();
  ctx.restore();

  if (borderWidth > 0) {
    ctx.save();
    drawRoundedRect(ctx, x, y, cardWidth, cardHeight, borderRadius);
    ctx.lineWidth = borderWidth;
    ctx.strokeStyle = borderColor;
    ctx.stroke();
    ctx.restore();
  }

  // Header row
  let cursorX = x + padX;
  const headerCenterY = y + padY + (hasHeader ? Math.round((headerHeight - 9 * scale) / 2) : 0);

  if (settings.showAvatar) {
    const r = avatarSize / 2;
    const cx = cursorX + r;
    const cy = headerCenterY;
    if (avatarImg) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.closePath();
      ctx.clip();
      ctx.drawImage(avatarImg, cursorX, cy - r, avatarSize, avatarSize);
      ctx.restore();
    } else {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = accentColor;
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = `700 ${Math.round(12 * scale)}px ${fontFamily}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const initial = String(entry.author || 'C').trim().charAt(0).toUpperCase() || 'C';
      ctx.fillText(initial, cx, cy + 1);
      ctx.restore();
    }
    cursorX += avatarSize + Math.round(8 * scale);
  }

  if (settings.showTimestampBadge) {
    const tsText = entry.timestampFormatted || formatTimestamp(entry.timestampSec || 0);
    const tsFontSize = Math.round(fontSizePx * 0.85);
    ctx.font = `700 ${tsFontSize}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
    const tsTextWidth = ctx.measureText(tsText).width;
    const badgePadX = Math.round(8 * scale);
    const badgeW = tsTextWidth + badgePadX * 2;
    const badgeH = Math.round(tsFontSize * 1.55);

    ctx.save();
    drawRoundedRect(ctx, cursorX, headerCenterY - badgeH / 2, badgeW, badgeH, Math.round(6 * scale));
    ctx.fillStyle = accentColor;
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(tsText, cursorX + badgePadX, headerCenterY + 0.5);
    ctx.restore();

    cursorX += badgeW + Math.round(8 * scale);
  }

  // Right-side metadata (likes / heart / pinned)
  let rightX = x + cardWidth - padX;
  const metaFontSize = Math.round(fontSizePx * 0.82);
  ctx.font = `600 ${metaFontSize}px ${fontFamily}`;

  if (settings.showLikes && entry.likes > 0) {
    const likesStr = String(entry.likesFormatted || entry.likes);
    const likesW = ctx.measureText(likesStr).width;
    const iconSz = Math.round(12 * scale);
    rightX -= likesW;
    ctx.save();
    ctx.fillStyle = textColor;
    ctx.globalAlpha = 0.9;
    ctx.textBaseline = 'middle';
    ctx.fillText(likesStr, rightX, headerCenterY + 0.5);
    rightX -= iconSz + Math.round(4 * scale);
    drawVectorThumb(ctx, rightX, headerCenterY - iconSz / 2, iconSz, textColor);
    ctx.restore();
    rightX -= Math.round(10 * scale);
  }

  if (settings.showCreatorHeart && entry.isCreatorHearted) {
    const heartSz = Math.round(13 * scale);
    rightX -= heartSz / 2;
    drawVectorHeart(ctx, rightX, headerCenterY, heartSz, '#ff3b5c');
    rightX -= heartSz / 2 + Math.round(8 * scale);
  }

  if (settings.showPinnedBadge && entry.isPinned) {
    const pinSz = Math.round(13 * scale);
    rightX -= pinSz / 2;
    drawVectorPin(ctx, rightX, headerCenterY, pinSz, textColor);
    rightX -= pinSz / 2 + Math.round(8 * scale);
  }

  if (settings.showAuthor && rightX - cursorX > Math.round(40 * scale)) {
    const authorText = entry.author || 'Anonymous';
    ctx.save();
    ctx.font = `700 ${Math.round(fontSizePx * 0.92)}px ${fontFamily}`;
    ctx.fillStyle = textColor;
    ctx.globalAlpha = 0.95;
    ctx.textBaseline = 'middle';
    let drawn = authorText;
    const maxAuthorW = rightX - cursorX - Math.round(8 * scale);
    if (ctx.measureText(drawn).width > maxAuthorW) {
      while (drawn.length > 1 && ctx.measureText(`${drawn}...`).width > maxAuthorW) {
        drawn = drawn.slice(0, -1);
      }
      drawn = `${drawn}...`;
    }
    ctx.fillText(drawn, cursorX, headerCenterY + 0.5);
    ctx.restore();
  }

  // Comment body lines
  ctx.save();
  ctx.font = `400 ${fontSizePx}px ${fontFamily}`;
  ctx.fillStyle = textColor;
  ctx.textBaseline = 'top';
  let textY = y + padY + headerHeight;
  for (const line of bodyLines) {
    ctx.fillText(line, x + padX, textY);
    textY += lineHeight;
  }
  ctx.restore();

  // 4. Discreet optional footer watermark
  if (settings.screenshotWatermark) {
    const barH = Math.round(30 * scale);
    const barY = height - barH;
    ctx.save();
    ctx.fillStyle = 'rgba(13, 17, 26, 0.72)';
    ctx.fillRect(0, barY, width, barH);
    const wmFont = Math.round(12 * scale);
    ctx.font = `600 ${wmFont}px system-ui, sans-serif`;
    ctx.textBaseline = 'middle';
    const centerBarY = barY + barH / 2;

    ctx.fillStyle = '#eef2f8';
    ctx.textAlign = 'right';
    ctx.fillText('ChronoChat', width - Math.round(14 * scale), centerBarY);
    const brandW = ctx.measureText('ChronoChat').width + Math.round(28 * scale);

    const title = getWatchVideoTitle();
    if (title) {
      let clipped = title;
      const maxTitleW = Math.max(80, width - brandW - Math.round(28 * scale));
      if (ctx.measureText(clipped).width > maxTitleW) {
        while (clipped.length > 1 && ctx.measureText(`${clipped}...`).width > maxTitleW) {
          clipped = clipped.slice(0, -1);
        }
        clipped = `${clipped}...`;
      }
      ctx.fillStyle = '#8f9bb3';
      ctx.textAlign = 'left';
      ctx.fillText(clipped, Math.round(14 * scale), centerBarY);
    }
    ctx.restore();
  }

  // 5. Export PNG / JPEG and run configured action (copy / download / both)
  const action = settings.screenshotAction || 'copy';
  const format = settings.screenshotFormat === 'jpeg' ? 'jpeg' : 'png';
  const filename = buildScreenshotFilename({
    videoId,
    timestampSec: entry.timestampSec ?? videoEl.currentTime,
    format
  });

  let copied = false;
  let downloaded = false;
  let clipboardFallback = false;

  try {
    const wantsCopy = action === 'copy' || action === 'copy-and-download';
    let wantsDownload = action === 'download' || action === 'copy-and-download';
    const hasClipboardApi =
      typeof navigator !== 'undefined' &&
      typeof navigator.clipboard?.write === 'function' &&
      typeof window !== 'undefined' &&
      typeof window.ClipboardItem !== 'undefined';

    if (wantsCopy && hasClipboardApi) {
      try {
        const pngBlob = await canvasToBlob(canvas, 'image/png', 1);
        await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': pngBlob })]);
        copied = true;
      } catch (clipErr) {
        logger.warn('screenshot', 'Clipboard write failed, falling back to file download:', clipErr);
        clipboardFallback = true;
        if (action === 'copy') {
          wantsDownload = true;
        }
      }
    } else if (wantsCopy && action === 'copy') {
      clipboardFallback = true;
      wantsDownload = true;
    }

    if (wantsDownload) {
      const mime = format === 'jpeg' ? 'image/jpeg' : 'image/png';
      const downloadBlob = await canvasToBlob(canvas, mime, format === 'jpeg' ? 0.92 : 1);
      triggerBlobDownload(downloadBlob, filename);
      downloaded = true;
    }
  } catch (err) {
    if (err?.name === 'SecurityError') {
      onToast?.(t('toastScreenshotDrmError', {}, lang));
      return { ok: false, reason: 'drm' };
    }
    logger.error('screenshot', 'Export error:', err);
    return { ok: false, reason: err?.message || 'export-failed' };
  }

  flashPlayerBorder(playerEl);

  if (copied && downloaded) {
    onToast?.(t('toastScreenshotCopiedAndSaved', {}, lang));
  } else if (copied) {
    onToast?.(t('toastScreenshotCopied', {}, lang));
  } else if (downloaded) {
    onToast?.(
      t(clipboardFallback ? 'toastScreenshotClipboardFallback' : 'toastScreenshotSaved', {}, lang)
    );
  }

  return { ok: true, copied, downloaded, filename };
}
