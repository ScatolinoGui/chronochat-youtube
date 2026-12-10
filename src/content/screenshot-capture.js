/**
 * Local HTML5 Canvas screenshot capture supporting:
 * - Video frame + comment bubble overlay
 * - Editorial Clean Card (dark, light, and transparent PNG) rendered at 2x scale
 */

import { logger, SCREENSHOT_CARD_THEMES, SCREENSHOT_MODES } from '../shared/defaults.js';
import { isAllowedInlineAssetUrl, tokenizeRichComment } from '../shared/emote-manager.js';
import { t } from '../shared/i18n.js';
import { formatTimestamp, sanitizeHttpsUrl, stripLeadingRedundantTimestamp } from '../shared/timestamp-parser.js';

const AVATAR_TIMEOUT_MS = 1200;
const INLINE_ASSET_TIMEOUT_MS = 2500;

const CLEAN_CARD_PALETTES = Object.freeze({
  dark: Object.freeze({
    outerBg: '#0b0f17',
    outerPad: 40,
    cardBg: '#131823',
    cardBorder: '#232c3d',
    text: '#eef2f8',
    muted: '#8f9bb3',
    divider: 'rgba(255, 255, 255, 0.1)',
    shadow: 'rgba(0, 0, 0, 0.48)'
  }),
  light: Object.freeze({
    outerBg: '#eef2f7',
    outerPad: 40,
    cardBg: '#ffffff',
    cardBorder: '#dce3ec',
    text: '#111827',
    muted: '#526071',
    divider: 'rgba(17, 24, 39, 0.1)',
    shadow: 'rgba(15, 23, 42, 0.14)'
  })
});

/**
 * Resolves effective mode, card theme, and image format (forcing PNG for transparent cards).
 * @param {{ settings?: object, modeOverride?: { screenshotMode?: string, screenshotCardTheme?: string } | null }} [params]
 * @returns {{ mode: 'video-frame' | 'card-only', cardTheme: 'dark' | 'light' | 'transparent', format: 'png' | 'jpeg' }}
 */
export function resolveScreenshotExportSpec({ settings = {}, modeOverride = null } = {}) {
  const rawMode = modeOverride?.screenshotMode ?? settings.screenshotMode;
  const mode = SCREENSHOT_MODES.includes(rawMode) ? rawMode : 'video-frame';
  const rawTheme = modeOverride?.screenshotCardTheme ?? settings.screenshotCardTheme;
  const cardTheme = SCREENSHOT_CARD_THEMES.includes(rawTheme) ? rawTheme : 'dark';
  const format =
    mode === 'card-only' && cardTheme === 'transparent'
      ? 'png'
      : settings.screenshotFormat === 'jpeg'
        ? 'jpeg'
        : 'png';

  return { mode, cardTheme, format };
}

/**
 * Computes editorial Clean Card width between 540px and 680px based on comment length.
 * @param {number} textLength
 * @returns {number}
 */
export function computeCleanCardWidth(textLength) {
  const len = Math.max(0, Number(textLength) || 0);
  if (len <= 90) return 540;
  if (len >= 260) return 680;
  return Math.round(540 + ((len - 90) / 170) * 140);
}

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

function clipTextToWidth(ctx, text, maxWidth) {
  const str = String(text || '');
  if (!str || maxWidth <= 10) return '';
  if (ctx.measureText(str).width <= maxWidth) return str;
  let clipped = str;
  while (clipped.length > 1 && ctx.measureText(`${clipped}...`).width > maxWidth) {
    clipped = clipped.slice(0, -1);
  }
  return `${clipped}...`;
}

function loadImageElement(srcUrl, { crossOrigin = null, timeoutMs = INLINE_ASSET_TIMEOUT_MS } = {}) {
  if (!srcUrl || typeof Image === 'undefined') {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    let settled = false;
    const img = new Image();
    if (crossOrigin) {
      img.crossOrigin = crossOrigin;
    }
    img.referrerPolicy = 'no-referrer';

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      resolve(result);
    };

    const timer = setTimeout(() => finish(null), timeoutMs);
    img.onload = () => finish((img.naturalWidth || img.width) > 0 ? img : null);
    img.onerror = () => finish(null);
    img.src = srcUrl;
  });
}

/**
 * Loads an inline asset for Canvas 2D safely without hitting Chromium's non-CORS image cache collision.
 * Primary path: CORS fetch -> Blob -> ObjectURL (returned revoker must be called in finally).
 * Fallback path: crossOrigin='anonymous' Image element with optional harmless cache bypass.
 */
export async function loadInlineAssetForCanvas(
  rawUrl,
  { timeoutMs = INLINE_ASSET_TIMEOUT_MS, fetchFn = null, allowFn = isAllowedInlineAssetUrl } = {}
) {
  const safeUrl = allowFn(rawUrl);
  if (!safeUrl) {
    return { img: null, revoke: null };
  }

  const requester = typeof fetchFn === 'function'
    ? fetchFn
    : typeof globalThis.fetch === 'function'
      ? (...args) => globalThis.fetch(...args)
      : null;

  if (requester && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = setTimeout(() => controller?.abort(), timeoutMs);
    try {
      const res = await requester(safeUrl, {
        mode: 'cors',
        credentials: 'omit',
        cache: 'no-store',
        ...(controller ? { signal: controller.signal } : {})
      });
      if (res && res.ok) {
        const blob = await res.blob();
        const objectUrl = URL.createObjectURL(blob);
        const img = typeof Image !== 'undefined'
          ? await loadImageElement(objectUrl, { timeoutMs })
          : typeof createImageBitmap === 'function'
            ? await createImageBitmap(blob).catch(() => null)
            : null;
        if (img) {
          return {
            img,
            revoke: () => {
              try {
                URL.revokeObjectURL(objectUrl);
              } catch {
                // Ignore revoke cleanup errors.
              }
            }
          };
        }
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {
          // Ignore revoke cleanup errors.
        }
      }
    } catch {
      // Fall through to crossOrigin Image fallback.
    } finally {
      clearTimeout(timer);
    }
  }

  // Fallback Image with crossOrigin='anonymous' (append cache-buster only when safe non-signed CDN).
  let fallbackUrl = safeUrl;
  try {
    const parsed = new URL(safeUrl);
    if (parsed.hostname !== 'yt3.ggpht.com' && !parsed.searchParams.has('cc_cors')) {
      parsed.searchParams.set('cc_cors', '1');
      fallbackUrl = parsed.toString();
    }
  } catch {
    fallbackUrl = safeUrl;
  }

  const fallbackImg = await loadImageElement(fallbackUrl, {
    crossOrigin: 'anonymous',
    timeoutMs
  });
  return { img: fallbackImg, revoke: null };
}

function loadCorsSafeAvatar(avatarUrl) {
  return loadImageElement(sanitizeHttpsUrl(avatarUrl), {
    crossOrigin: 'anonymous',
    timeoutMs: AVATAR_TIMEOUT_MS
  });
}

/**
 * Tokenizes, preloads inline YouTube emojis + BTTV/FFZ/7TV emotes, and wraps mixed lines
 * preserving real aspect ratios and falling back to plain text on failed loads.
 */
export async function prepareRichCanvasLines(
  ctx,
  text,
  emoteMap,
  maxWidth,
  fontSizePx,
  maxLines = 8,
  options = {}
) {
  const plainLines = wrapCanvasText((str) => ctx.measureText(str).width, text, maxWidth, maxLines);
  const entry = options.entry || null;

  const tokens = tokenizeRichComment({
    text,
    runs: entry?.runs || entry?.messageRuns || options.runs || null,
    youtubeEmojis: entry?.youtubeEmojis || options.youtubeEmojis || null,
    emoteMap
  });

  const emoteTokens = tokens.filter((t) => t.type === 'emote');
  if (emoteTokens.length === 0) {
    return { bodyLines: plainLines, richLines: null, revokers: [] };
  }

  const uniqueUrls = Array.from(new Set(emoteTokens.map((t) => t.url)));
  const imgMap = new Map();
  const revokers = [];

  const assetLoader = typeof options.assetLoader === 'function'
    ? options.assetLoader
    : (url) => loadInlineAssetForCanvas(url, { timeoutMs: INLINE_ASSET_TIMEOUT_MS, fetchFn: options.fetchFn });

  const settled = await Promise.allSettled(
    uniqueUrls.map(async (url) => {
      const loaded = await assetLoader(url);
      if (loaded?.img) {
        imgMap.set(url, loaded.img);
      }
      if (typeof loaded?.revoke === 'function') {
        revokers.push(loaded.revoke);
      }
    })
  );
  void settled;

  if (imgMap.size === 0) {
    return { bodyLines: plainLines, richLines: null, revokers };
  }

  const drawHeight = Math.round(fontSizePx * 1.32);
  const segList = [];
  for (const tok of tokens) {
    if (tok.type === 'text') {
      const chunks = tok.value.split(/(\r?\n|\s+)/);
      for (const ch of chunks) {
        if (!ch) continue;
        if (ch === '\n' || ch === '\r\n') {
          segList.push({ type: 'newline' });
        } else {
          segList.push({ type: 'text', value: ch, width: ctx.measureText(ch).width });
        }
      }
    } else {
      const img = imgMap.get(tok.url);
      if (img) {
        const natW = Number(img.naturalWidth || img.width) || drawHeight;
        const natH = Math.max(1, Number(img.naturalHeight || img.height) || drawHeight);
        const aspect = natW / natH;
        const w = Math.min(
          Math.round(drawHeight * 2.5),
          Math.max(Math.round(drawHeight * 0.5), Math.round(drawHeight * aspect))
        );
        segList.push({ type: 'emote', name: tok.name, img, width: w, height: drawHeight });
      } else {
        segList.push({ type: 'text', value: tok.name, width: ctx.measureText(tok.name).width });
      }
    }
  }

  const lines = [[]];
  let currW = 0;
  const limitW = Math.max(40, maxWidth);

  for (const seg of segList) {
    if (seg.type === 'newline') {
      if (lines.length >= maxLines) break;
      lines.push([]);
      currW = 0;
      continue;
    }
    const isSpace = seg.type === 'text' && /^\s+$/.test(seg.value);
    if (currW === 0 && isSpace) continue;

    if (currW > 0 && currW + seg.width > limitW) {
      if (lines.length >= maxLines) break;
      lines.push([]);
      currW = 0;
      if (isSpace) continue;
    }
    lines[lines.length - 1].push(seg);
    currW += seg.width;
  }

  return { bodyLines: plainLines, richLines: lines, revokers };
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
  return titleNode?.textContent?.trim() || document.title.replace(/\s*-\s*YouTube$/i, '').trim();
}

function getWatchChannelName() {
  const el = document.querySelector(
    'ytd-watch-metadata ytd-channel-name #text a, #owner #channel-name a, #upload-info #channel-name a'
  );
  return el?.textContent?.trim() || '';
}

function resolveDisplayText(entry, settings) {
  if (settings?.stripLeadingTimestamp !== false) {
    return stripLeadingRedundantTimestamp(entry.text || '', entry.timestampSec) || entry.text || '';
  }
  return entry.lineText || entry.text || '';
}

function drawCommentCardBody({
  ctx,
  entry,
  avatarImg,
  settings,
  x,
  y,
  cardWidth,
  cardHeight,
  padX,
  padY,
  scale,
  bodyLines,
  richLines,
  lineHeight,
  fontSizePx,
  fontFamily,
  avatarSize,
  headerHeight,
  hasHeader,
  borderRadius,
  borderWidth,
  cardBg,
  borderColor,
  shadowColor,
  shadowBlur,
  shadowOffsetY,
  textColor,
  mutedColor,
  accentColor
}) {
  ctx.save();
  if (shadowColor) {
    ctx.shadowColor = shadowColor;
    ctx.shadowBlur = shadowBlur;
    ctx.shadowOffsetY = shadowOffsetY;
  }
  drawRoundedRect(ctx, x, y, cardWidth, cardHeight, borderRadius);
  ctx.fillStyle = cardBg;
  ctx.fill();
  ctx.restore();

  if (borderWidth > 0 && borderColor) {
    ctx.save();
    drawRoundedRect(ctx, x, y, cardWidth, cardHeight, borderRadius);
    ctx.lineWidth = borderWidth;
    ctx.strokeStyle = borderColor;
    ctx.stroke();
    ctx.restore();
  }

  let cursorX = x + padX;
  const headerGap = Math.round(10 * scale);
  const headerCenterY = y + padY + (hasHeader ? Math.round((headerHeight - headerGap) / 2) : 0);

  if (settings?.showAvatar !== false) {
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

  if (settings?.showTimestampBadge !== false) {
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

  let rightX = x + cardWidth - padX;
  const metaFontSize = Math.round(fontSizePx * 0.82);
  ctx.font = `600 ${metaFontSize}px ${fontFamily}`;
  const metaColor = mutedColor || textColor;

  if (settings?.showLikes !== false && entry.likes > 0) {
    const likesStr = String(entry.likesFormatted || entry.likes);
    const likesW = ctx.measureText(likesStr).width;
    const iconSz = Math.round(12 * scale);
    rightX -= likesW;
    ctx.save();
    ctx.fillStyle = metaColor;
    ctx.textBaseline = 'middle';
    ctx.fillText(likesStr, rightX, headerCenterY + 0.5);
    rightX -= iconSz + Math.round(4 * scale);
    drawVectorThumb(ctx, rightX, headerCenterY - iconSz / 2, iconSz, metaColor);
    ctx.restore();
    rightX -= Math.round(10 * scale);
  }

  if (settings?.showCreatorHeart !== false && entry.isCreatorHearted) {
    const heartSz = Math.round(13 * scale);
    rightX -= heartSz / 2;
    drawVectorHeart(ctx, rightX, headerCenterY, heartSz, '#ff3b5c');
    rightX -= heartSz / 2 + Math.round(8 * scale);
  }

  if (settings?.showPinnedBadge !== false && entry.isPinned) {
    const pinSz = Math.round(13 * scale);
    rightX -= pinSz / 2;
    drawVectorPin(ctx, rightX, headerCenterY, pinSz, metaColor);
    rightX -= pinSz / 2 + Math.round(8 * scale);
  }

  if (settings?.showAuthor !== false && rightX - cursorX > Math.round(40 * scale)) {
    const authorText = entry.author || 'Anonymous';
    ctx.save();
    ctx.font = `700 ${Math.round(fontSizePx * 0.92)}px ${fontFamily}`;
    ctx.fillStyle = textColor;
    ctx.textBaseline = 'middle';
    const drawn = clipTextToWidth(ctx, authorText, rightX - cursorX - Math.round(8 * scale));
    ctx.fillText(drawn, cursorX, headerCenterY + 0.5);
    ctx.restore();
  }

  ctx.save();
  ctx.font = `400 ${fontSizePx}px ${fontFamily}`;
  ctx.fillStyle = textColor;
  ctx.textBaseline = 'top';
  let textY = y + padY + headerHeight;
  if (Array.isArray(richLines) && richLines.length > 0) {
    for (const segs of richLines) {
      let drawX = x + padX;
      for (const seg of segs) {
        if (seg.type === 'emote' && seg.img) {
          const imgY = textY + Math.max(0, Math.round((lineHeight - seg.height) / 2) - 1);
          ctx.drawImage(seg.img, drawX, imgY, seg.width, seg.height);
          drawX += seg.width;
        } else if (seg.type === 'text' && seg.value) {
          ctx.fillText(seg.value, drawX, textY);
          drawX += seg.width;
        }
      }
      textY += lineHeight;
    }
  } else {
    for (const line of bodyLines) {
      ctx.fillText(line, x + padX, textY);
      textY += lineHeight;
    }
  }
  ctx.restore();
}

/**
 * Renders an editorial Clean Card (dark, light, or transparent) onto an HTML5 Canvas
 * at high-DPI scale without reading <video> pixels (works even on DRM-protected videos).
 *
 * @param {object} entry
 * @param {object} settings
 * @param {{ title?: string, channelName?: string }} [videoMeta]
 * @returns {Promise<{ canvas: HTMLCanvasElement, width: number, height: number, cardTheme: string }>}
 */
export async function renderCleanCommentCard(entry, settings = {}, videoMeta = {}, emoteMap = null) {
  const deviceScale = Math.min(3, Math.max(1, Number(settings?.screenshotCardScale) || 2));
  const rawTheme = settings?.screenshotCardTheme;
  const cardTheme = SCREENSHOT_CARD_THEMES.includes(rawTheme) ? rawTheme : 'dark';
  const isTransparent = cardTheme === 'transparent';
  const palette = isTransparent ? CLEAN_CARD_PALETTES.dark : CLEAN_CARD_PALETTES[cardTheme];

  const cardBg = isTransparent
    ? toRgba(settings?.bgColor || '#131823', Math.max(0.88, Number(settings?.bgOpacity) ?? 0.92))
    : palette.cardBg;
  const borderColor = isTransparent
    ? (settings?.borderColor || '#232c3d')
    : palette.cardBorder;
  const textColor = isTransparent ? (settings?.textColor || '#eef2f8') : palette.text;
  const mutedColor = isTransparent ? 'rgba(238, 242, 248, 0.78)' : palette.muted;
  const accentColor = settings?.accentColor || '#ff3b5c';
  const fontFamily =
    settings?.fontFamily || 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

  const displayText = resolveDisplayText(entry, settings);
  const cardWidth = computeCleanCardWidth(displayText.length);
  const padX = 26;
  const padY = 22;
  const innerWidth = cardWidth - padX * 2;
  const fontSizePx = Math.min(20, Math.max(14, Math.round((Number(settings?.fontSize) || 14) * 1.12)));
  const lineHeight = Math.round(fontSizePx * 1.48);

  const measureCanvas = document.createElement('canvas');
  const measureCtx = measureCanvas.getContext('2d');
  measureCtx.font = `400 ${fontSizePx}px ${fontFamily}`;
  const activeEmotes = settings?.emotesEnabled && emoteMap instanceof Map ? emoteMap : null;
  const { bodyLines, richLines, revokers } = await prepareRichCanvasLines(
    measureCtx,
    displayText,
    activeEmotes,
    innerWidth,
    fontSizePx,
    14,
    { entry }
  );
  const effectiveLinesCount = richLines ? richLines.length : bodyLines.length;

  const avatarSize = 30;
  const hasHeader =
    settings?.showAvatar !== false ||
    settings?.showTimestampBadge !== false ||
    settings?.showAuthor !== false ||
    (settings?.showLikes !== false && entry.likes > 0) ||
    (settings?.showPinnedBadge !== false && entry.isPinned) ||
    (settings?.showCreatorHeart !== false && entry.isCreatorHearted);
  const headerHeight = hasHeader ? Math.round(Math.max(avatarSize, fontSizePx * 1.4) + 14) : 0;

  const videoTitle = String(videoMeta?.title || '').trim();
  const channelName = String(videoMeta?.channelName || '').trim();
  const showWatermark = Boolean(settings?.screenshotWatermark);
  const showContextFooter =
    !isTransparent &&
    settings?.screenshotCardShowContext !== false &&
    Boolean(videoTitle || channelName || showWatermark);
  const footerHeight = showContextFooter ? 38 : 0;

  const cardHeight = padY * 2 + headerHeight + effectiveLinesCount * lineHeight + footerHeight;
  const outerPad = isTransparent ? 18 : palette.outerPad;
  const logicalWidth = cardWidth + outerPad * 2;
  const logicalHeight = cardHeight + outerPad * 2;

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(logicalWidth * deviceScale);
  canvas.height = Math.round(logicalHeight * deviceScale);
  const ctx = canvas.getContext('2d');

  ctx.save();
  ctx.scale(deviceScale, deviceScale);

  if (!isTransparent) {
    ctx.fillStyle = palette.outerBg;
    ctx.fillRect(0, 0, logicalWidth, logicalHeight);
  } else {
    ctx.clearRect(0, 0, logicalWidth, logicalHeight);
  }

  try {
    const avatarImg = settings?.showAvatar !== false ? await loadCorsSafeAvatar(entry.avatarUrl) : null;
    const borderRadius = isTransparent ? Math.min(24, Math.max(12, Number(settings?.borderRadius) ?? 16)) : 16;

    drawCommentCardBody({
      ctx,
      entry,
      avatarImg,
      settings,
      x: outerPad,
      y: outerPad,
      cardWidth,
      cardHeight,
      padX,
      padY,
      scale: 1,
      bodyLines,
      richLines,
      lineHeight,
      fontSizePx,
      fontFamily,
      avatarSize,
      headerHeight,
      hasHeader,
      borderRadius,
      borderWidth: 1,
      cardBg,
      borderColor,
      shadowColor: palette.shadow,
      shadowBlur: isTransparent ? 18 : 28,
      shadowOffsetY: isTransparent ? 6 : 10,
      textColor,
      mutedColor,
      accentColor
    });
  } finally {
    for (const revoke of revokers) revoke();
  }

  if (showContextFooter) {
    const dividerY = outerPad + cardHeight - padY - footerHeight + 14;
    ctx.save();
    ctx.strokeStyle = palette.divider;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(outerPad + padX, dividerY);
    ctx.lineTo(outerPad + cardWidth - padX, dividerY);
    ctx.stroke();

    const footerY = dividerY + 18;
    ctx.font = `600 12px ${fontFamily}`;
    ctx.textBaseline = 'middle';

    let brandReserve = 0;
    if (showWatermark) {
      ctx.fillStyle = accentColor;
      ctx.textAlign = 'right';
      ctx.fillText('ChronoChat', outerPad + cardWidth - padX, footerY);
      brandReserve = ctx.measureText('ChronoChat').width + 16;
    }

    const contextLabel = [channelName, videoTitle].filter(Boolean).join('  |  ');
    if (contextLabel) {
      ctx.fillStyle = palette.muted;
      ctx.textAlign = 'left';
      const clipped = clipTextToWidth(ctx, contextLabel, innerWidth - brandReserve);
      ctx.fillText(clipped, outerPad + padX, footerY);
    }
    ctx.restore();
  }

  ctx.restore();

  return {
    canvas,
    width: canvas.width,
    height: canvas.height,
    cardTheme
  };
}

async function renderVideoFrameScreenshot({ videoEl, entry, settings, emoteMap = null }) {
  const { width, height } = computeTargetCanvasSize(videoEl.videoWidth, videoEl.videoHeight, 1920, 1080);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { canvas: null, reason: 'no-context' };
  }

  try {
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(videoEl, 0, 0, width, height);
    ctx.getImageData(0, 0, 1, 1);
  } catch (err) {
    logger.warn('screenshot', 'Video frame protected or tainted:', err);
    return { canvas: null, reason: 'drm' };
  }

  const avatarImg = settings.showAvatar ? await loadCorsSafeAvatar(entry.avatarUrl) : null;

  const scale = Math.max(0.72, width / 1280);
  const fontSizePx = Math.round((Number(settings.fontSize) || 13) * 1.28 * scale);
  const lineHeight = Math.round(fontSizePx * 1.42);
  const fontFamily =
    settings.fontFamily || 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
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

  const displayText = resolveDisplayText(entry, settings);
  ctx.font = `400 ${fontSizePx}px ${fontFamily}`;
  const activeEmotes = settings?.emotesEnabled && emoteMap instanceof Map ? emoteMap : null;
  const { bodyLines, richLines, revokers } = await prepareRichCanvasLines(
    ctx,
    displayText,
    activeEmotes,
    innerWidth,
    fontSizePx,
    8,
    { entry }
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
  const cardHeight = padY * 2 + headerHeight + (richLines ? richLines.length : bodyLines.length) * lineHeight;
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

  try {
    drawCommentCardBody({
      ctx,
      entry,
      avatarImg,
      settings,
      x,
      y,
      cardWidth,
      cardHeight,
      padX,
      padY,
      scale,
      bodyLines,
      richLines,
      lineHeight,
      fontSizePx,
      fontFamily,
      avatarSize,
      headerHeight,
      hasHeader,
      borderRadius,
      borderWidth,
      cardBg: bgColor,
      borderColor,
      shadowColor: `rgba(0, 0, 0, ${Math.min(0.85, (Number(settings.shadowIntensity) ?? 0.45) * 1.2)})`,
      shadowBlur: Math.round(22 * scale),
      shadowOffsetY: Math.round(6 * scale),
      textColor,
      mutedColor: textColor,
      accentColor
    });
  } finally {
    for (const revoke of revokers) revoke();
  }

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
      const clipped = clipTextToWidth(ctx, title, Math.max(80, width - brandW - Math.round(28 * scale)));
      ctx.fillStyle = '#8f9bb3';
      ctx.textAlign = 'left';
      ctx.fillText(clipped, Math.round(14 * scale), centerBarY);
    }
    ctx.restore();
  }

  return { canvas, reason: null };
}

/**
 * Captures the comment screenshot (video frame + bubble OR Clean Card) and runs copy/download.
 */
export async function captureCommentScreenshot({
  videoEl,
  playerEl,
  entry,
  settings,
  videoId,
  modeOverride = null,
  onToast,
  emoteMap = null
}) {
  const lang = settings?.language || 'pt-BR';
  if (!entry) {
    onToast?.(t('toastScreenshotNoComment', {}, lang));
    return { ok: false, reason: 'missing' };
  }

  const { mode, cardTheme, format } = resolveScreenshotExportSpec({ settings, modeOverride });
  let canvas = null;

  if (mode === 'card-only') {
    const cardResult = await renderCleanCommentCard(
      entry,
      { ...settings, screenshotMode: mode, screenshotCardTheme: cardTheme },
      { title: getWatchVideoTitle(), channelName: getWatchChannelName() },
      emoteMap
    );
    canvas = cardResult.canvas;
  } else {
    if (!videoEl) {
      onToast?.(t('toastScreenshotNoComment', {}, lang));
      return { ok: false, reason: 'missing' };
    }
    const frameResult = await renderVideoFrameScreenshot({ videoEl, entry, settings, emoteMap });
    if (!frameResult.canvas) {
      if (frameResult.reason === 'drm') {
        onToast?.(t('toastScreenshotDrmError', {}, lang));
      }
      return { ok: false, reason: frameResult.reason || 'failed' };
    }
    canvas = frameResult.canvas;
  }

  const action = settings.screenshotAction || 'copy';
  const filename = buildScreenshotFilename({
    videoId,
    timestampSec: entry.timestampSec ?? videoEl?.currentTime ?? 0,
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

  return { ok: true, copied, downloaded, filename, mode, cardTheme, format };
}
