/**
 * Optional (opt-in) BetterTTV, FrankerFaceZ, and 7TV emote engine.
 * - Strictly disabled when settings.emotesEnabled !== true (zero network requests).
 * - Caches global and per-channel emote lists in IndexedDB for 24 hours.
 * - Validates every emote image URL against a closed CDN allowlist.
 * - Renders strictly via createTextNode + createElement('img') (zero innerHTML).
 */

import { logger } from './defaults.js';

export const EMOTE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const IDB_NAME = 'chronochat_emote_cache';
const IDB_VERSION = 1;
const IDB_STORE = 'emote_sets';

export const EMOTE_CDN_PREFIXES = Object.freeze([
  'https://cdn.betterttv.net/',
  'https://cdn.frankerfacez.com/',
  'https://cdn.7tv.app/'
]);

const EMOTE_CDN_HOSTS = Object.freeze([
  'cdn.betterttv.net',
  'cdn.frankerfacez.com',
  'cdn.7tv.app'
]);

export const EMOTE_OPTIONAL_ORIGINS = Object.freeze([
  'https://api.betterttv.net/*',
  'https://cdn.betterttv.net/*',
  'https://api.frankerfacez.com/*',
  'https://cdn.frankerfacez.com/*',
  'https://7tv.io/*',
  'https://cdn.7tv.app/*'
]);

export const INLINE_ASSET_CDN_PREFIXES = Object.freeze([
  'https://cdn.betterttv.net/',
  'https://cdn.frankerfacez.com/',
  'https://cdn.7tv.app/',
  'https://yt3.ggpht.com/',
  'https://www.youtube.com/s/gaming/emoji/',
  'https://www.youtube.com/s/ui/',
  'https://fonts.gstatic.com/s/e/notoemoji/'
]);

let idbPromise = null;

function normalizeHttpsCandidate(rawUrl) {
  if (typeof rawUrl !== 'string') return '';
  let candidate = rawUrl.trim();
  if (!candidate) return '';
  if (candidate.startsWith('//')) {
    candidate = `https:${candidate}`;
  }
  return candidate;
}

/**
 * Validates that an emote CDN URL uses HTTPS and belongs to BTTV/FFZ/7TV allowlist.
 * @param {unknown} rawUrl
 * @returns {string | null}
 */
export function isAllowedEmoteUrl(rawUrl) {
  const candidate = normalizeHttpsCandidate(rawUrl);
  if (!candidate) return null;

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:') return null;
    if (!EMOTE_CDN_HOSTS.includes(parsed.hostname)) return null;
    if (!EMOTE_CDN_PREFIXES.some((prefix) => parsed.href.startsWith(prefix))) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Validates HTTPS inline image URLs (BTTV/FFZ/7TV + restricted YouTube/Google emoji CDNs).
 * @param {unknown} rawUrl
 * @returns {string | null}
 */
export function isAllowedInlineAssetUrl(rawUrl) {
  const emoteSafe = isAllowedEmoteUrl(rawUrl);
  if (emoteSafe) return emoteSafe;

  const candidate = normalizeHttpsCandidate(rawUrl);
  if (!candidate) return null;

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:') return null;

    if (parsed.hostname === 'yt3.ggpht.com') {
      return parsed.href;
    }
    if (
      parsed.hostname === 'www.youtube.com' &&
      (parsed.pathname.startsWith('/s/gaming/emoji/') || parsed.pathname.startsWith('/s/ui/'))
    ) {
      return parsed.href;
    }
    if (parsed.hostname === 'fonts.gstatic.com' && parsed.pathname.startsWith('/s/e/notoemoji/')) {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function openEmoteDb() {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (idbPromise) return idbPromise;

  idbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'cacheKey' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  return idbPromise;
}

async function readEmoteCache(cacheKey) {
  const db = await openEmoteDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(cacheKey);
      req.onsuccess = () => {
        try {
          const rec = req.result;
          if (!rec) {
            resolve(null);
            return;
          }
          if (Date.now() - (rec.updatedAt || 0) > EMOTE_CACHE_TTL_MS) {
            store.delete(cacheKey);
            resolve(null);
            return;
          }
          resolve(rec);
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

async function writeEmoteCache(cacheKey, payload) {
  const db = await openEmoteDb();
  if (!db) return;
  await new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put({
        cacheKey,
        updatedAt: Date.now(),
        payload
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function clearEmoteCache() {
  const db = await openEmoteDb();
  if (!db) return;
  await new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * Normalizes BTTV API emote items into verified EmoteInfo objects.
 */
export function parseBttvEmotes(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item.code !== 'string' || typeof item.id !== 'string') continue;
    const code = item.code.trim();
    const id = item.id.trim();
    if (!code || !id) continue;

    const animated = Boolean(item.animated);
    const animUrl = isAllowedEmoteUrl(`https://cdn.betterttv.net/emote/${encodeURIComponent(id)}/2x.webp`);
    const staticUrl = animated
      ? isAllowedEmoteUrl(`https://cdn.betterttv.net/emote/${encodeURIComponent(id)}/static/2x.png`)
      : animUrl;

    if (!animUrl) continue;
    out.push({
      name: code,
      url: animUrl,
      staticUrl: staticUrl || animUrl,
      animated,
      provider: 'bttv'
    });
  }
  return out;
}

/**
 * Normalizes FrankerFaceZ API response (/v1/set/global or /v1/room/*) into EmoteInfo objects.
 */
export function parseFfzResponse(data) {
  const sets = data?.sets;
  if (!sets || typeof sets !== 'object') return { emotes: [], twitchId: null };

  const out = [];
  for (const setObj of Object.values(sets)) {
    const emoticons = Array.isArray(setObj?.emoticons) ? setObj.emoticons : [];
    for (const em of emoticons) {
      if (!em || typeof em.name !== 'string') continue;
      const name = em.name.trim();
      if (!name) continue;

      const staticRaw = em.urls?.['2'] || em.urls?.['1'] || em.urls?.['4'] || '';
      const animRaw = em.animated?.['2'] || em.animated?.['1'] || em.animated?.['4'] || '';
      const staticUrl = isAllowedEmoteUrl(staticRaw);
      const animUrl = isAllowedEmoteUrl(animRaw);
      const animated = Boolean(animUrl);
      const primaryUrl = animUrl || staticUrl;
      if (!primaryUrl) continue;

      out.push({
        name,
        url: primaryUrl,
        staticUrl: staticUrl || primaryUrl,
        animated,
        provider: 'ffz'
      });
    }
  }

  const rawTwitchId = data?.room?.twitch_id;
  const twitchId = Number.isFinite(Number(rawTwitchId)) && Number(rawTwitchId) > 0
    ? String(Math.floor(Number(rawTwitchId)))
    : null;

  return { emotes: out, twitchId };
}

/**
 * Normalizes 7TV v3 API response (/v3/emote-sets/global or /v3/users/twitch/*).
 */
export function parseSevenTvResponse(data) {
  const rawList = Array.isArray(data?.emotes)
    ? data.emotes
    : Array.isArray(data?.emote_set?.emotes)
      ? data.emote_set.emotes
      : [];

  const out = [];
  for (const entry of rawList) {
    const name = typeof entry?.name === 'string' ? entry.name.trim() : '';
    const host = entry?.data?.host;
    if (!name || !host?.url) continue;

    const files = Array.isArray(host.files) ? host.files : [];
    const preferredAnim =
      files.find((f) => f?.name === '2x.webp') ||
      files.find((f) => f?.name === '1x.webp') ||
      files.find((f) => f?.name === '2x.png') ||
      files[0];

    const animated = Boolean(entry?.data?.animated);
    const animUrl = preferredAnim?.name
      ? isAllowedEmoteUrl(`${host.url}/${preferredAnim.name}`)
      : isAllowedEmoteUrl(`${host.url}/2x.webp`);

    if (!animUrl) continue;

    let staticUrl = animUrl;
    if (animated) {
      const staticName = preferredAnim?.static_name ||
        files.find((f) => f?.name === '2x_static.webp')?.name ||
        files.find((f) => f?.name === '2x.png')?.name;
      if (staticName) {
        staticUrl = isAllowedEmoteUrl(`${host.url}/${staticName}`) || animUrl;
      }
    }

    out.push({
      name,
      url: animUrl,
      staticUrl,
      animated,
      provider: '7tv'
    });
  }
  return out;
}

function addEmotesToMap(targetMap, list, emoteAnimated) {
  if (!Array.isArray(list)) return;
  for (const em of list) {
    if (!em || !em.name) continue;
    const chosenUrl = isAllowedEmoteUrl(
      emoteAnimated || !em.animated ? em.url : em.staticUrl || em.url
    );
    if (!chosenUrl) continue;

    targetMap.set(em.name, {
      name: em.name,
      url: chosenUrl,
      animated: Boolean(em.animated && emoteAnimated),
      provider: em.provider
    });
  }
}

async function fetchJsonWithCache(cacheKey, url, fetchFn, signal) {
  const cached = await readEmoteCache(cacheKey);
  if (cached && cached.payload) {
    return cached.payload;
  }

  const res = await fetchFn(url, { method: 'GET', signal });
  if (!res || !res.ok) {
    throw new Error(`HTTP ${res?.status ?? 'ERR'} for ${url}`);
  }
  const json = await res.json();
  await writeEmoteCache(cacheKey, json);
  return json;
}

/**
 * Pure tokenizer splitting text on whitespace boundaries and matching exact emote names
 * (case-sensitive) against `emoteMap`.
 *
 * @param {string} text
 * @param {Map<string, { name: string, url: string, animated?: boolean }>} emoteMap
 * @returns {Array<{ type: 'text', value: string } | { type: 'emote', name: string, url: string, animated: boolean }>}
 */
export function tokenizeTextWithEmotes(text, emoteMap) {
  const raw = String(text ?? '');
  if (!raw) return [];
  if (!(emoteMap instanceof Map) || emoteMap.size === 0) {
    return [{ type: 'text', value: raw }];
  }

  const parts = raw.split(/(\s+)/);
  const tokens = [];
  let textBuffer = '';

  const flushText = () => {
    if (textBuffer) {
      tokens.push({ type: 'text', value: textBuffer });
      textBuffer = '';
    }
  };

  for (const part of parts) {
    if (!part) continue;
    if (/^\s+$/.test(part)) {
      textBuffer += part;
      continue;
    }

    const match = emoteMap.get(part);
    const safeUrl = match ? isAllowedEmoteUrl(match.url) : null;
    if (match && safeUrl) {
      flushText();
      tokens.push({
        type: 'emote',
        name: match.name || part,
        url: safeUrl,
        animated: Boolean(match.animated)
      });
    } else {
      textBuffer += part;
    }
  }

  flushText();
  return tokens;
}

function escapeRegexLiteral(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Splits a text segment against glued YouTube emoji shortcodes (no space required,
 * e.g. ":_CellHmm::_CellHmm::_CellHmm:"), then resolves BTTV/FFZ/7TV emotes in remaining text.
 *
 * @param {{
 *   text?: string,
 *   runs?: Array<{ type?: string, text?: string, label?: string, url?: string }> | null,
 *   youtubeEmojis?: Record<string, string> | Map<string, string> | null,
 *   emoteMap?: Map<string, any> | null
 * }} params
 */
export function tokenizeRichComment({ text = '', runs = null, youtubeEmojis = null, emoteMap = null } = {}) {
  const emojiLookup = new Map();

  if (youtubeEmojis instanceof Map) {
    for (const [shortcut, url] of youtubeEmojis.entries()) {
      const safeUrl = isAllowedInlineAssetUrl(url);
      if (shortcut && safeUrl) emojiLookup.set(shortcut, safeUrl);
    }
  } else if (youtubeEmojis && typeof youtubeEmojis === 'object') {
    for (const [shortcut, url] of Object.entries(youtubeEmojis)) {
      const safeUrl = isAllowedInlineAssetUrl(url);
      if (shortcut && safeUrl) emojiLookup.set(shortcut, safeUrl);
    }
  }

  if (Array.isArray(runs)) {
    for (const run of runs) {
      if (run?.type === 'emoji' && run.url) {
        const key = String(run.label || run.text || '').trim();
        const safeUrl = isAllowedInlineAssetUrl(run.url);
        if (key && safeUrl && !emojiLookup.has(key)) {
          emojiLookup.set(key, safeUrl);
        }
      }
    }
  }

  const rawText = String(text ?? '');
  if (!rawText) {
    return [];
  }

  const intermediate = [];
  if (emojiLookup.size > 0) {
    const keysDesc = Array.from(emojiLookup.keys()).sort((a, b) => b.length - a.length);
    const re = new RegExp(`(${keysDesc.map(escapeRegexLiteral).join('|')})`, 'g');
    let lastIndex = 0;
    let m;
    while ((m = re.exec(rawText)) !== null) {
      if (m.index > lastIndex) {
        intermediate.push({ type: 'text', value: rawText.slice(lastIndex, m.index) });
      }
      const matchedName = m[1];
      const matchedUrl = emojiLookup.get(matchedName);
      if (matchedUrl) {
        intermediate.push({
          type: 'emote',
          name: matchedName,
          url: matchedUrl,
          animated: false,
          kind: 'youtube'
        });
      } else {
        intermediate.push({ type: 'text', value: matchedName });
      }
      lastIndex = m.index + matchedName.length;
    }
    if (lastIndex < rawText.length) {
      intermediate.push({ type: 'text', value: rawText.slice(lastIndex) });
    }
  } else if (Array.isArray(runs) && runs.length > 0 && runs.map((r) => r?.text || r?.label || '').join('') === rawText) {
    for (const run of runs) {
      if (!run) continue;
      if (run.type === 'emoji' && run.url) {
        const safeUrl = isAllowedInlineAssetUrl(run.url);
        const name = run.label || run.text || '';
        if (safeUrl) {
          intermediate.push({ type: 'emote', name, url: safeUrl, animated: false, kind: 'youtube' });
          continue;
        }
      }
      if (run.text) {
        intermediate.push({ type: 'text', value: run.text });
      }
    }
  } else {
    intermediate.push({ type: 'text', value: rawText });
  }

  const hasThirdParty = emoteMap instanceof Map && emoteMap.size > 0;
  if (!hasThirdParty) {
    return intermediate;
  }

  const finalTokens = [];
  for (const tok of intermediate) {
    if (tok.type !== 'text') {
      finalTokens.push(tok);
      continue;
    }
    const sub = tokenizeTextWithEmotes(tok.value, emoteMap);
    for (const s of sub) {
      finalTokens.push(s.type === 'emote' ? { ...s, kind: 'emote' } : s);
    }
  }
  return finalTokens;
}

/**
 * Safely renders text + validated YouTube emoji & emote images into `container` without innerHTML.
 *
 * @param {HTMLElement} container
 * @param {string} text
 * @param {Map<string, any> | null} emoteMap
 * @param {{ height?: string, emoteClassName?: string, append?: boolean, runs?: Array<any> | null, youtubeEmojis?: Record<string, string> | Map<string, string> | null }} [opts]
 */
export function renderRichTextNodes(container, text, emoteMap, opts = {}) {
  if (!container) return;
  if (!opts.append) {
    container.textContent = '';
  }

  const tokens = tokenizeRichComment({
    text,
    runs: opts.runs || null,
    youtubeEmojis: opts.youtubeEmojis || null,
    emoteMap
  });
  const height = opts.height || '1.45em';

  for (const tok of tokens) {
    if (tok.type === 'text') {
      container.appendChild(document.createTextNode(tok.value));
      continue;
    }

    const safeUrl = isAllowedInlineAssetUrl(tok.url);
    if (!safeUrl) {
      container.appendChild(document.createTextNode(tok.name));
      continue;
    }

    const img = document.createElement('img');
    img.src = safeUrl;
    img.alt = tok.name;
    img.title = tok.name;
    img.loading = 'lazy';
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';
    if (opts.emoteClassName) {
      img.className = opts.emoteClassName;
    }
    img.style.height = height;
    img.style.width = 'auto';
    img.style.verticalAlign = 'middle';
    img.style.margin = tok.kind === 'youtube' ? '0 1px' : '0 2px';
    img.style.display = 'inline-block';
    img.addEventListener('error', () => {
      img.replaceWith(document.createTextNode(tok.name));
    });
    container.appendChild(img);
  }
}

/**
 * Resolves the mapped Twitch login/ID for a given YouTube channel name (case-insensitive match).
 * @param {Record<string, string> | null | undefined} channelTwitchMap
 * @param {string | null | undefined} channelName
 * @returns {string}
 */
export function resolveMappedTwitchChannel(channelTwitchMap, channelName) {
  if (!channelTwitchMap || typeof channelTwitchMap !== 'object' || !channelName) {
    return '';
  }
  const target = String(channelName).trim().toLowerCase();
  if (!target) return '';

  for (const [ytName, twLogin] of Object.entries(channelTwitchMap)) {
    if (String(ytName).trim().toLowerCase() === target) {
      return String(twLogin || '').trim().toLowerCase();
    }
  }
  return '';
}

/**
 * Manages loading and building an O(1) Emote Map strictly when `settings.emotesEnabled === true`.
 */
export class EmoteManager {
  /**
   * @param {{ fetchFn?: typeof fetch }} [options]
   */
  constructor(options = {}) {
    this.fetchFn = typeof options.fetchFn === 'function'
      ? options.fetchFn
      : (...args) => globalThis.fetch(...args);
    this.emoteMap = new Map();
    this.lastLoadKey = '';
  }

  getMap() {
    return this.emoteMap;
  }

  clear() {
    this.emoteMap.clear();
    this.lastLoadKey = '';
  }

  /**
   * Loads enabled global + mapped-channel emote sets with 24h IndexedDB caching.
   * Performs zero network requests when `settings.emotesEnabled !== true`.
   *
   * @param {object} settings
   * @param {string | null} [youtubeChannelName]
   * @param {AbortSignal} [signal]
   * @returns {Promise<Map<string, any>>}
   */
  async loadForSettings(settings, youtubeChannelName = null, signal = null) {
    if (!settings || settings.emotesEnabled !== true) {
      this.clear();
      return this.emoteMap;
    }

    const providers = {
      bttv: settings.emoteProviders?.bttv !== false,
      ffz: settings.emoteProviders?.ffz !== false,
      seventv: settings.emoteProviders?.seventv !== false
    };
    const animated = settings.emoteAnimated !== false;
    const twitchChannel = resolveMappedTwitchChannel(settings.channelTwitchMap, youtubeChannelName);

    const loadKey = JSON.stringify({ providers, animated, twitchChannel });
    if (loadKey === this.lastLoadKey && this.emoteMap.size > 0) {
      return this.emoteMap;
    }

    const nextMap = new Map();
    const tasks = [];

    if (providers.bttv) {
      tasks.push(
        fetchJsonWithCache(
          'global:bttv',
          'https://api.betterttv.net/3/cached/emotes/global',
          this.fetchFn,
          signal
        )
          .then((json) => {
            addEmotesToMap(nextMap, parseBttvEmotes(json), animated);
          })
          .catch((err) => {
            if (err?.name !== 'AbortError') {
              logger.debug('emotes', 'BTTV global load skipped:', err?.message || err);
            }
          })
      );
    }

    if (providers.ffz) {
      tasks.push(
        fetchJsonWithCache(
          'global:ffz',
          'https://api.frankerfacez.com/v1/set/global',
          this.fetchFn,
          signal
        )
          .then((json) => {
            const parsed = parseFfzResponse(json);
            addEmotesToMap(nextMap, parsed.emotes, animated);
          })
          .catch((err) => {
            if (err?.name !== 'AbortError') {
              logger.debug('emotes', 'FFZ global load skipped:', err?.message || err);
            }
          })
      );
    }

    if (providers.seventv) {
      tasks.push(
        fetchJsonWithCache(
          'global:7tv',
          'https://7tv.io/v3/emote-sets/global',
          this.fetchFn,
          signal
        )
          .then((json) => {
            addEmotesToMap(nextMap, parseSevenTvResponse(json), animated);
          })
          .catch((err) => {
            if (err?.name !== 'AbortError') {
              logger.debug('emotes', '7TV global load skipped:', err?.message || err);
            }
          })
      );
    }

    await Promise.all(tasks);

    // Optional per-channel Twitch emotes (mapped from YouTube channel name)
    if (twitchChannel && !signal?.aborted) {
      const cleanLogin = twitchChannel.replace(/[^a-zA-Z0-9_]/g, '').toLowerCase();
      if (cleanLogin) {
        let twitchUserId = /^\d+$/.test(cleanLogin) ? cleanLogin : null;

        if (providers.ffz || !twitchUserId) {
          const ffzRoomUrl = twitchUserId
            ? `https://api.frankerfacez.com/v1/room/id/${encodeURIComponent(twitchUserId)}`
            : `https://api.frankerfacez.com/v1/room/${encodeURIComponent(cleanLogin)}`;
          try {
            const roomJson = await fetchJsonWithCache(
              `channel:ffz:${cleanLogin}`,
              ffzRoomUrl,
              this.fetchFn,
              signal
            );
            const parsedRoom = parseFfzResponse(roomJson);
            if (!twitchUserId && parsedRoom.twitchId) {
              twitchUserId = parsedRoom.twitchId;
            }
            if (providers.ffz) {
              addEmotesToMap(nextMap, parsedRoom.emotes, animated);
            }
          } catch (err) {
            if (err?.name !== 'AbortError') {
              logger.debug('emotes', `FFZ channel lookup skipped (${cleanLogin}):`, err?.message || err);
            }
          }
        }

        if (twitchUserId && !signal?.aborted) {
          const channelTasks = [];
          if (providers.bttv) {
            channelTasks.push(
              fetchJsonWithCache(
                `channel:bttv:${twitchUserId}`,
                `https://api.betterttv.net/3/cached/users/twitch/${encodeURIComponent(twitchUserId)}`,
                this.fetchFn,
                signal
              )
                .then((json) => {
                  const combined = [
                    ...(Array.isArray(json?.channelEmotes) ? json.channelEmotes : []),
                    ...(Array.isArray(json?.sharedEmotes) ? json.sharedEmotes : [])
                  ];
                  addEmotesToMap(nextMap, parseBttvEmotes(combined), animated);
                })
                .catch((err) => {
                  if (err?.name !== 'AbortError') {
                    logger.debug('emotes', `BTTV channel load skipped (${twitchUserId}):`, err?.message || err);
                  }
                })
            );
          }

          if (providers.seventv) {
            channelTasks.push(
              fetchJsonWithCache(
                `channel:7tv:${twitchUserId}`,
                `https://7tv.io/v3/users/twitch/${encodeURIComponent(twitchUserId)}`,
                this.fetchFn,
                signal
              )
                .then((json) => {
                  addEmotesToMap(nextMap, parseSevenTvResponse(json), animated);
                })
                .catch((err) => {
                  if (err?.name !== 'AbortError') {
                    logger.debug('emotes', `7TV channel load skipped (${twitchUserId}):`, err?.message || err);
                  }
                })
            );
          }

          await Promise.all(channelTasks);
        }
      }
    }

    if (signal?.aborted) return this.emoteMap;

    this.emoteMap = nextMap;
    this.lastLoadKey = loadKey;
    return this.emoteMap;
  }
}
