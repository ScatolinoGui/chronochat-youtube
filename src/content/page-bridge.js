/**
 * MAIN-world bridge for ChronoChat for YouTube.
 * Runs as a classic script in the page's MAIN execution context (no ES module imports).
 * Safely reads YouTube's internal ytcfg / ytInitialData / SPA navigation payloads
 * and proxies same-origin /youtubei/v1/next requests with AbortController support.
 */
(() => {
  if (window.__CHRONOCHAT_BRIDGE_READY__) {
    return;
  }
  window.__CHRONOCHAT_BRIDGE_READY__ = true;

  const BRIDGE_CHANNEL = 'chronochat-bridge';
  const activeRequests = new Map();
  const timedtextMemory = new Map();

  let latestSpaPayload = null;

  function recordTimedtextUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl.includes('/api/timedtext')) return;
    try {
      const parsed = new URL(rawUrl, window.location.origin);
      const vid = parsed.searchParams.get('v') || getVideoIdFromLocation();
      if (!vid) return;
      const pot = parsed.searchParams.get('pot') || '';
      const lang = parsed.searchParams.get('lang') || '';
      const tlang = parsed.searchParams.get('tlang') || '';
      const kind = parsed.searchParams.get('kind') || '';
      const prev = timedtextMemory.get(vid);
      // Prefer keeping an entry with a valid pot token if a subsequent URL omits it.
      if (!pot && prev?.pot) return;
      timedtextMemory.delete(vid);
      timedtextMemory.set(vid, {
        pot,
        lang,
        tlang,
        kind,
        fullUrl: parsed.toString(),
        updatedAt: Date.now()
      });
      while (timedtextMemory.size > 15) {
        const oldestKey = timedtextMemory.keys().next().value;
        timedtextMemory.delete(oldestKey);
      }
    } catch {
      // Ignore malformed timedtext URLs.
    }
  }

  function installTimedtextObservers() {
    if (typeof window.fetch === 'function' && !window.fetch.__ccObserved) {
      const origFetch = window.fetch;
      const wrappedFetch = function (input, init) {
        try {
          const urlStr = typeof input === 'string' ? input : input?.url;
          if (urlStr && urlStr.includes('/api/timedtext')) {
            recordTimedtextUrl(urlStr);
          }
        } catch {
          // Never interfere with YouTube fetches.
        }
        return origFetch.call(this, input, init);
      };
      wrappedFetch.__ccObserved = true;
      window.fetch = wrappedFetch;
    }

    if (
      typeof XMLHttpRequest !== 'undefined' &&
      typeof XMLHttpRequest.prototype?.open === 'function' &&
      !XMLHttpRequest.prototype.open.__ccObserved
    ) {
      const origOpen = XMLHttpRequest.prototype.open;
      const wrappedOpen = function (method, url, ...rest) {
        try {
          if (typeof url === 'string' && url.includes('/api/timedtext')) {
            recordTimedtextUrl(url);
          }
        } catch {
          // Never interfere with YouTube XHR calls.
        }
        return origOpen.call(this, method, url, ...rest);
      };
      wrappedOpen.__ccObserved = true;
      XMLHttpRequest.prototype.open = wrappedOpen;
    }
  }

  installTimedtextObservers();

  function findCapturedTimedtextEntry(videoId) {
    if (videoId && timedtextMemory.has(videoId)) {
      const mem = timedtextMemory.get(videoId);
      if (mem?.pot) return mem;
    }

    try {
      const resources = performance.getEntriesByType?.('resource') || [];
      for (let i = resources.length - 1; i >= 0; i -= 1) {
        const name = resources[i]?.name;
        if (typeof name !== 'string' || !name.includes('/api/timedtext')) continue;
        if (videoId && !name.includes(`v=${videoId}`)) continue;
        recordTimedtextUrl(name);
        if (videoId && timedtextMemory.get(videoId)?.pot) {
          return timedtextMemory.get(videoId);
        }
      }
    } catch {
      // Ignore Performance API restrictions.
    }

    return videoId ? timedtextMemory.get(videoId) || null : null;
  }

  /**
   * Captures SPA navigation responses so new videos have immediate access
   * to fresh ytInitialData-equivalent payloads without stale window.ytInitialData.
   */
  window.addEventListener(
    'yt-navigate-finish',
    (event) => {
      try {
        const detail = event && event.detail ? event.detail : null;
        const response = detail && detail.response ? detail.response : null;
        const videoId =
          detail?.endpoint?.watchEndpoint?.videoId ||
          extractVideoIdFromResponse(response) ||
          getVideoIdFromLocation();

        if (response && videoId) {
          latestSpaPayload = { videoId, response, capturedAt: Date.now() };
        }
      } catch {
        // Ignore unexpected YouTube event structure changes.
      }
    },
    true
  );

  function getVideoIdFromLocation() {
    try {
      const url = new URL(window.location.href);
      return url.searchParams.get('v') || null;
    } catch {
      return null;
    }
  }

  function extractVideoIdFromResponse(data) {
    try {
      return (
        data?.currentVideoEndpoint?.watchEndpoint?.videoId ||
        data?.playerOverlays?.playerOverlayRenderer?.videoDetails?.playerOverlayVideoDetailsRenderer?.videoId ||
        data?.contents?.twoColumnWatchNextResults?.results?.results?.contents?.find(
          (c) => c?.videoPrimaryInfoRenderer
        )?.videoPrimaryInfoRenderer?.videoActions?.menuRenderer?.topLevelButtons?.[0]?.segmentedLikeDislikeButtonViewModel?.likeButtonViewModel?.likeButtonViewModel?.toggleButtonViewModel?.toggleButtonViewModel?.defaultButtonViewModel?.buttonViewModel?.onTap?.innertubeCommand?.modalWithTitleAndButtonRenderer?.button?.buttonRenderer?.navigationEndpoint?.signInEndpoint?.nextEndpoint?.watchEndpoint?.videoId ||
        null
      );
    } catch {
      return null;
    }
  }

  /**
   * Reads active player caption options and captionTracks (SPA-safe).
   */
  function readCaptionTracks(targetVideoId) {
    const candidates = [];
    let activePlayerTrack = null;
    let playerTracklist = [];

    try {
      const moviePlayer = document.querySelector('#movie_player');
      if (moviePlayer) {
        if (typeof moviePlayer.getPlayerResponse === 'function') {
          const resp = moviePlayer.getPlayerResponse();
          if (resp) candidates.push(resp);
        }
        if (typeof moviePlayer.getOption === 'function') {
          const curTrack = moviePlayer.getOption('captions', 'track');
          if (curTrack && typeof curTrack === 'object' && curTrack.languageCode) {
            activePlayerTrack = {
              languageCode: String(curTrack.languageCode || ''),
              kind: curTrack.kind ? String(curTrack.kind) : '',
              vssId: curTrack.vssId ? String(curTrack.vssId) : '',
              tlang: curTrack.translationLanguage?.languageCode
                ? String(curTrack.translationLanguage.languageCode)
                : '',
              name: curTrack.languageName || curTrack.displayName || ''
            };
          }
          const tl = moviePlayer.getOption('captions', 'tracklist');
          if (Array.isArray(tl)) {
            playerTracklist = tl;
          }
        }
      }
    } catch {
      // Ignore inaccessible player API.
    }

    try {
      const flexy = document.querySelector('ytd-watch-flexy');
      if (flexy?.playerResponse) candidates.push(flexy.playerResponse);
      if (flexy?.playerData) candidates.push(flexy.playerData);
    } catch {
      // Ignore missing watch flexy data.
    }

    if (window.ytInitialPlayerResponse) {
      candidates.push(window.ytInitialPlayerResponse);
    }

    let matchedResponse = null;
    for (const resp of candidates) {
      if (!resp || typeof resp !== 'object') continue;
      const vid = resp?.videoDetails?.videoId || null;
      if (!targetVideoId || !vid || vid === targetVideoId) {
        matchedResponse = resp;
        break;
      }
    }

    const rawTracks = matchedResponse?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
    const tracks = Array.isArray(rawTracks)
      ? rawTracks
          .filter((tr) => tr && typeof tr.baseUrl === 'string' && tr.baseUrl.startsWith('https://'))
          .map((tr) => ({
            baseUrl: tr.baseUrl,
            languageCode: String(tr.languageCode || ''),
            kind: tr.kind ? String(tr.kind) : '',
            vssId: tr.vssId ? String(tr.vssId) : '',
            name:
              tr.name?.simpleText ||
              tr.name?.runs?.map((r) => r?.text || '').join('') ||
              ''
          }))
      : [];

    const audioTracks = matchedResponse?.captions?.playerCaptionsTracklistRenderer?.audioTracks;
    let videoLanguage = null;
    if (Array.isArray(audioTracks) && audioTracks[0]?.captionTrackIndices?.length) {
      const defaultIdx = audioTracks[0].defaultCaptionTrackIndex ?? audioTracks[0].captionTrackIndices[0];
      if (typeof defaultIdx === 'number' && tracks[defaultIdx]?.languageCode) {
        videoLanguage = tracks[defaultIdx].languageCode;
      }
    }

    return { tracks, videoLanguage, activePlayerTrack, playerTracklist };
  }

  function findTranscriptParams(root) {
    if (!root || typeof root !== 'object') return null;
    const queue = [root];
    const visited = new Set();
    let steps = 0;

    while (queue.length > 0 && steps < 9000) {
      steps += 1;
      const curr = queue.shift();
      if (!curr || typeof curr !== 'object' || visited.has(curr)) continue;
      visited.add(curr);

      const directParams = curr?.getTranscriptEndpoint?.params;
      if (typeof directParams === 'string' && directParams.length > 0) {
        return directParams;
      }
      const nestedParams =
        curr?.continuationEndpoint?.getTranscriptEndpoint?.params ||
        curr?.showEngagementPanelEndpoint?.engagementPanel?.engagementPanelSectionListRenderer?.content?.continuationItemRenderer?.continuationEndpoint?.getTranscriptEndpoint?.params ||
        curr?.videoDescriptionTranscriptSectionRenderer?.primaryButton?.buttonRenderer?.onTap?.innertubeCommand?.getTranscriptEndpoint?.params ||
        curr?.videoDescriptionTranscriptSectionRenderer?.subHeaderText?.runs?.[0]?.navigationEndpoint?.getTranscriptEndpoint?.params;
      if (typeof nestedParams === 'string' && nestedParams.length > 0) {
        return nestedParams;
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
    return null;
  }

  function extractSegmentsFromTranscriptPayload(json) {
    const segments = [];
    const queue = [json];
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
        const text = decodeXmlEntitiesSafe(rawText).replace(/\u200b/g, '').replace(/\s+/g, ' ').trim();
        if (Number.isFinite(startMs) && startMs >= 0 && text) {
          const startSec = startMs / 1000;
          const endSec = Number.isFinite(endMs) && endMs > startMs ? endMs / 1000 : startSec + 2.5;
          segments.push({ startSec, endSec, durationSec: endSec - startSec, text });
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
        const text = decodeXmlEntitiesSafe(rawText).replace(/\u200b/g, '').replace(/\s+/g, ' ').trim();
        if (Number.isFinite(startMs) && startMs >= 0 && text) {
          const durationSec = Number.isFinite(durMs) && durMs > 0 ? durMs / 1000 : 2.5;
          const startSec = startMs / 1000;
          segments.push({ startSec, durationSec, endSec: startSec + durationSec, text });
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

  function normalizeLangPrefix(lang) {
    return String(lang || '').trim().toLowerCase().split(/[-_]/)[0];
  }

  function pickCaptionTrack(tracks, videoLanguage, preferredLanguage, activePlayerTrack = null) {
    if (!Array.isArray(tracks) || tracks.length === 0) return null;
    const vidPrefix = normalizeLangPrefix(videoLanguage);
    const uiPrefix = normalizeLangPrefix(preferredLanguage);

    if (activePlayerTrack?.languageCode) {
      const exactActive = tracks.find(
        (tr) =>
          tr.languageCode === activePlayerTrack.languageCode &&
          (tr.kind || '') === (activePlayerTrack.kind || '')
      );
      if (exactActive) {
        return { ...exactActive, tlang: activePlayerTrack.tlang || '' };
      }
      const langActive = tracks.find(
        (tr) => normalizeLangPrefix(tr.languageCode) === normalizeLangPrefix(activePlayerTrack.languageCode)
      );
      if (langActive) {
        return { ...langActive, tlang: activePlayerTrack.tlang || '' };
      }
    }

    const scoreTrack = (tr) => {
      const isAsr = tr.kind === 'asr';
      const prefix = normalizeLangPrefix(tr.languageCode);
      let score = isAsr ? 0 : 100;
      if (vidPrefix && prefix === vidPrefix) score += 40;
      else if (uiPrefix && prefix === uiPrefix) score += 25;
      else if (prefix === 'en') score += 10;
      return score;
    };

    return [...tracks].sort((a, b) => scoreTrack(b) - scoreTrack(a))[0] || null;
  }

  function decodeXmlEntitiesSafe(raw) {
    if (!raw) return '';
    return String(raw)
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, '\'')
      .replace(/&nbsp;/g, ' ')
      .replace(/&#(\d+);/g, (_, num) => {
        const cp = Number.parseInt(num, 10);
        return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : _;
      })
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
        const cp = Number.parseInt(hex, 16);
        return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : _;
      });
  }

  function cleanTimedtextText(raw) {
    return decodeXmlEntitiesSafe(String(raw || ''))
      .replace(/\u200b/g, '')
      .replace(/\r?\n+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function parseJson3SegmentsInBridge(jsonData) {
    const events = jsonData?.events;
    if (!Array.isArray(events)) return [];
    const segments = [];
    for (const ev of events) {
      if (!ev || !Array.isArray(ev.segs)) continue;
      const text = cleanTimedtextText(ev.segs.map((s) => (typeof s?.utf8 === 'string' ? s.utf8 : '')).join(''));
      if (!text) continue;
      const startMs = Number(ev.tStartMs);
      if (!Number.isFinite(startMs) || startMs < 0) continue;
      const durMs = Number(ev.dDurationMs);
      const durationSec = Number.isFinite(durMs) && durMs > 0 ? durMs / 1000 : 2.5;
      const startSec = startMs / 1000;
      segments.push({ startSec, durationSec, endSec: startSec + durationSec, text });
    }
    segments.sort((a, b) => a.startSec - b.startSec);
    return segments;
  }

  function parseXmlSegmentsInBridge(xmlText) {
    if (!xmlText || (!xmlText.includes('<text') && !xmlText.includes('<p'))) return [];
    const segments = [];
    try {
      const doc = new DOMParser().parseFromString(xmlText, 'text/xml');
      const classicNodes = doc.querySelectorAll('text');
      for (const node of classicNodes) {
        const startSec = Number.parseFloat(node.getAttribute('start') || '');
        if (!Number.isFinite(startSec) || startSec < 0) continue;
        const rawDur = Number.parseFloat(node.getAttribute('dur') || '2.5');
        const durationSec = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : 2.5;
        const text = cleanTimedtextText(node.textContent || '');
        if (!text) continue;
        segments.push({ startSec, durationSec, endSec: startSec + durationSec, text });
      }

      if (segments.length === 0) {
        const srv3Nodes = doc.querySelectorAll('p[t]');
        for (const node of srv3Nodes) {
          const startMs = Number.parseFloat(node.getAttribute('t') || '');
          if (!Number.isFinite(startMs) || startMs < 0) continue;
          const rawDurMs = Number.parseFloat(node.getAttribute('d') || '2500');
          const durationSec = Number.isFinite(rawDurMs) && rawDurMs > 0 ? rawDurMs / 1000 : 2.5;
          const sNodes = node.querySelectorAll('s');
          const rawText = sNodes.length > 0
            ? Array.from(sNodes).map((s) => s.textContent || '').join('')
            : (node.textContent || '');
          const text = cleanTimedtextText(rawText);
          if (!text) continue;
          const startSec = startMs / 1000;
          segments.push({ startSec, durationSec, endSec: startSec + durationSec, text });
        }
      }
    } catch {
      return [];
    }
    segments.sort((a, b) => a.startSec - b.startSec);
    return segments;
  }

  function parseVttTimeSec(token) {
    const clean = String(token || '').trim().replace(',', '.');
    const parts = clean.split(':');
    if (parts.length < 2 || parts.length > 3) return NaN;
    const nums = parts.map((p) => Number.parseFloat(p));
    if (nums.some((n) => !Number.isFinite(n) || n < 0)) return NaN;
    if (nums.length === 3) return nums[0] * 3600 + nums[1] * 60 + nums[2];
    return nums[0] * 60 + nums[1];
  }

  function parseVttSegmentsInBridge(vttText) {
    if (!vttText || !vttText.includes('-->')) return [];
    const lines = String(vttText).replace(/\r\n/g, '\n').split('\n');
    const segments = [];
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line.includes('-->')) continue;
      const [startPart, endPartRaw] = line.split('-->');
      const endPart = String(endPartRaw || '').trim().split(/\s+/)[0];
      const startSec = parseVttTimeSec(startPart);
      const endSec = parseVttTimeSec(endPart);
      if (!Number.isFinite(startSec) || startSec < 0) continue;

      const textLines = [];
      while (i + 1 < lines.length && lines[i + 1].trim() !== '') {
        i += 1;
        textLines.push(lines[i].trim());
      }
      const stripped = textLines.join(' ').replace(/<[^>]+>/g, '');
      const text = cleanTimedtextText(stripped);
      if (!text) continue;

      const safeEnd = Number.isFinite(endSec) && endSec > startSec ? endSec : startSec + 2.5;
      segments.push({ startSec, endSec: safeEnd, durationSec: safeEnd - startSec, text });
    }
    segments.sort((a, b) => a.startSec - b.startSec);
    return segments;
  }

  function buildTimedtextRequestUrl(baseUrl, { fmt = null, pot = '', tlang = '' } = {}) {
    const url = new URL(baseUrl, window.location.origin);
    url.searchParams.set('c', 'WEB');
    if (pot && !url.searchParams.get('pot')) {
      url.searchParams.set('pot', pot);
    }
    if (tlang && !url.searchParams.get('tlang')) {
      url.searchParams.set('tlang', tlang);
    }
    if (fmt) {
      url.searchParams.set('fmt', fmt);
    } else {
      url.searchParams.delete('fmt');
    }
    return url.toString();
  }

  async function tryFetchTimedtextUrl(urlStr, expectedFmt, signal, attempts, attemptLabel) {
    try {
      const resp = await fetch(urlStr, { credentials: 'same-origin', signal });
      const rawBody = resp.ok ? await resp.text() : '';
      const bytes = rawBody.length;
      let segments = [];

      if (resp.ok && bytes > 0) {
        const trimmed = rawBody.trim();
        if (expectedFmt === 'json3' || trimmed.startsWith('{')) {
          try {
            segments = parseJson3SegmentsInBridge(JSON.parse(trimmed));
          } catch {
            segments = [];
          }
        }
        if (segments.length === 0 && (trimmed.startsWith('<') || trimmed.includes('<p') || trimmed.includes('<text'))) {
          segments = parseXmlSegmentsInBridge(rawBody);
        }
        if (segments.length === 0 && (trimmed.startsWith('WEBVTT') || trimmed.includes('-->'))) {
          segments = parseVttSegmentsInBridge(rawBody);
        }
      }

      attempts.push({
        attempt: attemptLabel,
        status: resp.status,
        bytes,
        ok: segments.length > 0
      });
      return { segments, status: resp.status };
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      attempts.push({ attempt: attemptLabel, status: null, bytes: 0, ok: false });
      return { segments: [], status: null };
    }
  }

  async function tryFetchTrackFormats(track, { pot = '', tlang = '', signal, attempts, prefix }) {
    if (!track?.baseUrl) return { segments: [], strategy: null, status: null };

    const variants = [
      { fmt: 'json3', strategy: `${prefix}_json3` },
      { fmt: 'srv3', strategy: `${prefix}_srv3` },
      { fmt: null, strategy: `${prefix}_xml` }
    ];

    let lastStatus = null;
    for (const v of variants) {
      const reqUrl = buildTimedtextRequestUrl(track.baseUrl, {
        fmt: v.fmt,
        pot,
        tlang: tlang || track.tlang || ''
      });
      const res = await tryFetchTimedtextUrl(reqUrl, v.fmt, signal, attempts, v.strategy);
      lastStatus = res.status;
      if (res.segments.length > 0) {
        return { segments: res.segments, strategy: v.strategy, status: res.status };
      }
    }
    return { segments: [], strategy: null, status: lastStatus };
  }

  async function tryTriggerPotViaPlayer(videoId, track, signal) {
    const moviePlayer = document.querySelector('#movie_player');
    if (!moviePlayer || typeof moviePlayer.getOption !== 'function') return null;

    let hadTrack = false;
    let wasPressed = false;
    try {
      const cur = moviePlayer.getOption('captions', 'track');
      hadTrack = Boolean(cur && cur.languageCode);
      const subBtn = document.querySelector('.ytp-subtitles-button');
      wasPressed = subBtn?.getAttribute('aria-pressed') === 'true';
    } catch {
      // Ignore caption UI probes.
    }

    try {
      if (typeof moviePlayer.loadModule === 'function') {
        moviePlayer.loadModule('captions');
      }
      if (!hadTrack && track?.languageCode && typeof moviePlayer.setOption === 'function') {
        moviePlayer.setOption('captions', 'track', {
          languageCode: track.languageCode,
          kind: track.kind || undefined
        });
      }

      const deadline = Date.now() + 950;
      while (Date.now() < deadline) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        const captured = findCapturedTimedtextEntry(videoId);
        if (captured?.pot) return captured;
        await new Promise((r) => setTimeout(r, 120));
      }
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
    } finally {
      if (!hadTrack && !wasPressed) {
        try {
          moviePlayer.setOption?.('captions', 'track', {});
          moviePlayer.unloadModule?.('captions');
        } catch {
          // Ignore caption cleanup errors.
        }
      }
    }

    return findCapturedTimedtextEntry(videoId);
  }

  async function fetchTranscriptInBridge(requestId, payload) {
    const videoId = payload?.videoId ? String(payload.videoId) : getVideoIdFromLocation();
    const preferredLanguage = payload?.preferredLanguage || '';
    const cfg = readYtcfg();
    const controller = new AbortController();
    activeRequests.set(requestId, controller);

    const attempts = [];
    const diagnostics = {
      strategy: null,
      reason: null,
      status: null
    };

    try {
      const captionData = readCaptionTracks(videoId);
      const track = pickCaptionTrack(
        captionData.tracks,
        captionData.videoLanguage,
        preferredLanguage,
        captionData.activePlayerTrack
      );
      const trackMeta = track
        ? {
            trackLabel: track.name || track.languageCode || '',
            languageCode: track.languageCode || '',
            isAutoGenerated: track.kind === 'asr'
          }
        : {
            trackLabel: '',
            languageCode: preferredLanguage || '',
            isAutoGenerated: false
          };

      // Strategy 1: Reuse live player pot / timedtext resource URL (zero extra auth needed).
      let capturedEntry = findCapturedTimedtextEntry(videoId);
      if (capturedEntry?.pot) {
        if (track) {
          const trackRes = await tryFetchTrackFormats(track, {
            pot: capturedEntry.pot,
            tlang: capturedEntry.tlang || '',
            signal: controller.signal,
            attempts,
            prefix: 'timedtext_pot'
          });
          diagnostics.status = trackRes.status ?? diagnostics.status;
          if (trackRes.segments.length > 0) {
            return {
              available: true,
              strategy: trackRes.strategy,
              ...trackMeta,
              segments: trackRes.segments,
              attempts,
              reason: null,
              status: trackRes.status
            };
          }
        }

        if (capturedEntry.fullUrl) {
          const directUrl = buildTimedtextRequestUrl(capturedEntry.fullUrl, { fmt: 'json3' });
          const directRes = await tryFetchTimedtextUrl(
            directUrl,
            'json3',
            controller.signal,
            attempts,
            'timedtext_resource'
          );
          if (directRes.segments.length > 0) {
            return {
              available: true,
              strategy: 'timedtext_resource',
              trackLabel: track?.name || capturedEntry.lang || '',
              languageCode: capturedEntry.lang || trackMeta.languageCode,
              isAutoGenerated: capturedEntry.kind === 'asr' || trackMeta.isAutoGenerated,
              segments: directRes.segments,
              attempts,
              reason: null,
              status: directRes.status
            };
          }
        }
      }

      // Strategy 2: InnerTube POST /youtubei/v1/get_transcript with deep watch/SPA lookup.
      if (cfg?.apiKey && cfg?.context) {
        const flexy = document.querySelector('ytd-watch-flexy');
        const initialData = readInitialData(videoId);
        let params =
          findTranscriptParams(flexy?.data) ||
          findTranscriptParams(initialData?.engagementPanels || initialData);

        if (!params && videoId) {
          try {
            const nextJson = await performInnerTubeNext(`${requestId}_next`, { videoId });
            params = findTranscriptParams(nextJson?.engagementPanels || nextJson);
          } catch (nextErr) {
            diagnostics.reason = nextErr?.status ? `NEXT_HTTP_${nextErr.status}` : 'NEXT_FAILED';
          }
        }

        if (params) {
          const { headers } = await buildInnerTubeHeaders({ cfg, includeAuth: true });
          const gtUrl = `/youtubei/v1/get_transcript?key=${encodeURIComponent(cfg.apiKey)}&prettyPrint=false`;
          const gtResp = await fetch(gtUrl, {
            method: 'POST',
            credentials: 'same-origin',
            headers,
            body: JSON.stringify({ context: cfg.context, params }),
            signal: controller.signal
          });
          diagnostics.status = gtResp.status;

          if (gtResp.ok) {
            const rawGt = await gtResp.text();
            const gtJson = rawGt ? JSON.parse(rawGt) : null;
            const gtSegments = extractSegmentsFromTranscriptPayload(gtJson);
            attempts.push({
              attempt: 'get_transcript',
              status: gtResp.status,
              bytes: rawGt.length,
              ok: gtSegments.length > 0
            });
            if (gtSegments.length > 0) {
              return {
                available: true,
                strategy: 'get_transcript',
                ...trackMeta,
                segments: gtSegments,
                attempts,
                reason: null,
                status: gtResp.status
              };
            }
            diagnostics.reason = 'EMPTY_GET_TRANSCRIPT';
          } else {
            attempts.push({ attempt: 'get_transcript', status: gtResp.status, bytes: 0, ok: false });
            diagnostics.reason = `HTTP_${gtResp.status}`;
          }
        } else if (!diagnostics.reason) {
          diagnostics.reason = 'NO_TRANSCRIPT_PARAMS';
        }
      } else {
        diagnostics.reason = 'MISSING_YTCFG';
      }

      // Strategy 3: Try captionTracks inside MAIN world even without captured pot.
      if (track) {
        const plainRes = await tryFetchTrackFormats(track, {
          pot: '',
          signal: controller.signal,
          attempts,
          prefix: 'caption_tracks'
        });
        diagnostics.status = plainRes.status ?? diagnostics.status;
        if (plainRes.segments.length > 0) {
          return {
            available: true,
            strategy: plainRes.strategy,
            ...trackMeta,
            segments: plainRes.segments,
            attempts,
            reason: null,
            status: plainRes.status
          };
        }

        // Strategy 4: Trigger player captions module briefly (keeping CC UI off) to harvest fresh pot.
        if (!capturedEntry?.pot) {
          capturedEntry = await tryTriggerPotViaPlayer(videoId, track, controller.signal);
          if (capturedEntry?.pot) {
            const potRetry = await tryFetchTrackFormats(track, {
              pot: capturedEntry.pot,
              tlang: capturedEntry.tlang || '',
              signal: controller.signal,
              attempts,
              prefix: 'timedtext_player_pot'
            });
            diagnostics.status = potRetry.status ?? diagnostics.status;
            if (potRetry.segments.length > 0) {
              return {
                available: true,
                strategy: potRetry.strategy,
                ...trackMeta,
                segments: potRetry.segments,
                attempts,
                reason: null,
                status: potRetry.status
              };
            }
          }
        }
        diagnostics.reason = 'EMPTY_TIMEDTEXT';
      } else if (!diagnostics.reason) {
        diagnostics.reason = 'NO_CAPTION_TRACKS';
      }

      return {
        available: false,
        strategy: diagnostics.strategy,
        ...trackMeta,
        segments: [],
        attempts,
        reason: diagnostics.reason || 'NO_TRANSCRIPT_PARAMS',
        status: diagnostics.status
      };
    } finally {
      activeRequests.delete(requestId);
    }
  }

  /**
   * Safely extracts InnerTube client config from window.ytcfg.
   */
  function readYtcfg() {
    const ytcfg = window.ytcfg;
    if (!ytcfg || typeof ytcfg.get !== 'function') {
      return null;
    }

    const context = ytcfg.get('INNERTUBE_CONTEXT');
    const apiKey = ytcfg.get('INNERTUBE_API_KEY');
    const clientName = ytcfg.get('INNERTUBE_CONTEXT_CLIENT_NAME') ?? ytcfg.get('INNERTUBE_CLIENT_NAME');
    const clientVersion = ytcfg.get('INNERTUBE_CONTEXT_CLIENT_VERSION') ?? ytcfg.get('INNERTUBE_CLIENT_VERSION');
    const visitorData = ytcfg.get('VISITOR_DATA') || context?.client?.visitorData || null;

    if (!context || !apiKey) {
      return null;
    }

    return {
      apiKey,
      context,
      clientName: clientName != null ? String(clientName) : '1',
      clientVersion: clientVersion ? String(clientVersion) : null,
      visitorData: visitorData ? String(visitorData) : null,
      sessionIndex: String(ytcfg.get('SESSION_INDEX') ?? '0'),
      delegatedSessionId: ytcfg.get('DELEGATED_SESSION_ID') ? String(ytcfg.get('DELEGATED_SESSION_ID')) : null
    };
  }

  function readCookieValue(name) {
    const raw = document.cookie || '';
    if (!raw) return '';
    const prefix = `${name}=`;
    for (const part of raw.split('; ')) {
      if (part.startsWith(prefix)) {
        try {
          return decodeURIComponent(part.slice(prefix.length));
        } catch {
          return part.slice(prefix.length);
        }
      }
    }
    return '';
  }

  async function sha1Hex(input) {
    const bytes = new TextEncoder().encode(input);
    const hashBuffer = await crypto.subtle.digest('SHA-1', bytes);
    return Array.from(new Uint8Array(hashBuffer))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }

  async function buildSapisidAuthorizationHeader(origin) {
    const ts = Math.floor(Date.now() / 1000);
    const sapisid = readCookieValue('SAPISID');
    const sapisid1p = readCookieValue('__Secure-1PAPISID');
    const sapisid3p = readCookieValue('__Secure-3PAPISID');

    const primaryCookie = sapisid || sapisid3p || sapisid1p;
    if (!primaryCookie) return null;

    const schemes = [];
    const hashMain = await sha1Hex(`${ts} ${primaryCookie} ${origin}`);
    schemes.push(`SAPISIDHASH ${ts}_${hashMain}`);

    if (sapisid1p) {
      const hash1p = await sha1Hex(`${ts} ${sapisid1p} ${origin}`);
      schemes.push(`SAPISID1PHASH ${ts}_${hash1p}`);
    }
    if (sapisid3p) {
      const hash3p = await sha1Hex(`${ts} ${sapisid3p} ${origin}`);
      schemes.push(`SAPISID3PHASH ${ts}_${hash3p}`);
    }

    return schemes.join(' ');
  }

  async function buildInnerTubeHeaders({ cfg, payload = null, includeAuth = true } = {}) {
    const headers = {
      'Content-Type': 'application/json'
    };

    const clientName = payload?.clientName || cfg?.clientName;
    const clientVersion = payload?.clientVersion || cfg?.clientVersion || cfg?.context?.client?.clientVersion;
    const visitorData = payload?.visitorData || cfg?.visitorData || cfg?.context?.client?.visitorData;

    if (clientName) headers['X-YouTube-Client-Name'] = String(clientName);
    if (clientVersion) headers['X-YouTube-Client-Version'] = String(clientVersion);
    if (visitorData) headers['X-Goog-Visitor-Id'] = String(visitorData);

    let hasAuth = false;
    if (includeAuth) {
      const origin = window.location.origin;
      const authHeader = await buildSapisidAuthorizationHeader(origin);
      if (authHeader) {
        hasAuth = true;
        headers.Authorization = authHeader;
        headers['X-Origin'] = origin;
        headers['X-Goog-AuthUser'] = String(cfg?.sessionIndex ?? '0');
        if (cfg?.delegatedSessionId) {
          headers['X-Goog-PageId'] = String(cfg.delegatedSessionId);
        }
      }
    }

    return { headers, hasAuth };
  }

  async function executeCommentAction(payload) {
    const action = payload?.action ? String(payload.action) : '';
    if (!action) {
      return { ok: false, errorCode: 'ACTION_UNAVAILABLE', reason: 'NO_LIKE_TOKEN' };
    }

    const cfg = readYtcfg();
    if (!cfg?.apiKey || !cfg?.context) {
      return { ok: false, errorCode: 'ACTION_UNAVAILABLE', reason: 'MISSING_YTCFG' };
    }

    const { headers, hasAuth } = await buildInnerTubeHeaders({ cfg, payload, includeAuth: true });
    if (!hasAuth) {
      return { ok: false, errorCode: 'AUTH_REQUIRED', reason: 'NO_SAPISID_COOKIE' };
    }

    const url = `/youtubei/v1/comment/perform_comment_action?key=${encodeURIComponent(cfg.apiKey)}&prettyPrint=false`;
    const response = await fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({
        context: cfg.context,
        actions: [action]
      })
    });

    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        errorCode: 'AUTH_REQUIRED',
        reason: `HTTP_${response.status}`,
        status: response.status
      };
    }
    if (!response.ok) {
      return {
        ok: false,
        errorCode: 'ACTION_UNAVAILABLE',
        reason: `HTTP_${response.status}`,
        status: response.status
      };
    }

    const json = await response.json().catch(() => ({}));
    const actionStatus = json?.actionResults?.[0]?.status;
    if (actionStatus && actionStatus !== 'STATUS_SUCCEEDED') {
      return {
        ok: false,
        errorCode: 'ACTION_UNAVAILABLE',
        reason: `INNERTUBE_ERROR_${actionStatus}`,
        status: response.status
      };
    }

    return { ok: true, result: json };
  }

  /**
   * Extracts initial comment continuation tokens (and sort tokens) from a watch next response.
   */
  function extractCommentInitFromResponse(data) {
    const result = {
      defaultToken: null,
      sortTokens: { top: null, newest: null },
      commentsDisabled: false,
      youtubeTotalText: null,
      channelName: null
    };
    if (!data || typeof data !== 'object') return result;

    try {
      // Extract exact video owner channel name from response when available.
      const primaryBlocks = data?.contents?.twoColumnWatchNextResults?.results?.results?.contents;
      if (Array.isArray(primaryBlocks)) {
        for (const block of primaryBlocks) {
          const ownerTitle = block?.videoSecondaryInfoRenderer?.owner?.videoOwnerRenderer?.title;
          if (ownerTitle?.runs?.[0]?.text) {
            result.channelName = String(ownerTitle.runs[0].text).trim();
            break;
          }
          if (typeof ownerTitle?.simpleText === 'string') {
            result.channelName = ownerTitle.simpleText.trim();
            break;
          }
        }
      }
      // 1. Check engagementPanels for comments section + sort menu + total comment count.
      const panels = Array.isArray(data.engagementPanels) ? data.engagementPanels : [];
      for (const panel of panels) {
        const renderer = panel?.engagementPanelSectionListRenderer;
        const panelId = renderer?.panelIdentifier || renderer?.targetId || '';
        if (!panelId.includes('comments-section')) continue;

        const headerRenderer = renderer?.header?.engagementPanelTitleHeaderRenderer;
        const countRuns = headerRenderer?.contextualInfo?.runs;
        if (Array.isArray(countRuns) && countRuns.length > 0) {
          const joined = countRuns.map((r) => r?.text || '').join('').trim();
          if (joined) result.youtubeTotalText = joined;
        } else if (typeof headerRenderer?.contextualInfo?.simpleText === 'string') {
          result.youtubeTotalText = headerRenderer.contextualInfo.simpleText.trim();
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

        const sectionContents = renderer?.content?.sectionListRenderer?.contents;
        if (Array.isArray(sectionContents)) {
          for (const sec of sectionContents) {
            const itemSec = sec?.itemSectionRenderer;
            if (!itemSec) continue;
            for (const item of itemSec.contents || []) {
              const token = item?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
              if (token && !result.defaultToken) {
                result.defaultToken = token;
              }
              if (item?.messageRenderer) {
                result.commentsDisabled = true;
              }
            }
          }
        }
      }

      // 2. Check twoColumnWatchNextResults primary contents for comment-item-section.
      const primaryContents = data?.contents?.twoColumnWatchNextResults?.results?.results?.contents;
      if (Array.isArray(primaryContents)) {
        for (const block of primaryContents) {
          const itemSec = block?.itemSectionRenderer;
          if (!itemSec) continue;
          const isCommentSection =
            itemSec.sectionIdentifier === 'comment-item-section' ||
            itemSec.targetId === 'comments-section';
          if (!isCommentSection) continue;

          for (const item of itemSec.contents || []) {
            const token = item?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
            if (token && !result.defaultToken) {
              result.defaultToken = token;
            }
            if (item?.messageRenderer) {
              result.commentsDisabled = true;
            }
          }
        }
      }
    } catch {
      // Ignore partial structures; comment-fetcher will fall back to /youtubei/v1/next.
    }

    return result;
  }

  /**
   * Extracts initial Live Chat / Live Chat Replay continuation metadata from watch data.
   */
  function extractLiveChatInitFromResponse(data) {
    const empty = {
      hasLiveChat: false,
      isReplay: false,
      continuation: null
    };
    if (!data || typeof data !== 'object') return empty;

    try {
      const renderer =
        data?.contents?.twoColumnWatchNextResults?.conversationBar?.liveChatRenderer ||
        data?.conversationBar?.liveChatRenderer ||
        null;

      if (!renderer || typeof renderer !== 'object') {
        return empty;
      }

      const continuations = Array.isArray(renderer.continuations) ? renderer.continuations : [];
      let continuation = null;
      let hasReplayToken = Boolean(renderer.isReplay);

      for (const item of continuations) {
        if (!item || typeof item !== 'object') continue;
        if (item.liveChatReplayContinuationData?.continuation) {
          continuation = item.liveChatReplayContinuationData.continuation;
          hasReplayToken = true;
          break;
        }
        if (item.reloadContinuationData?.continuation) {
          continuation = item.reloadContinuationData.continuation;
          break;
        }
        if (item.timedContinuationData?.continuation) {
          continuation = item.timedContinuationData.continuation;
          break;
        }
        if (item.invalidationContinuationData?.continuation) {
          continuation = item.invalidationContinuationData.continuation;
          break;
        }
        if (item.playerSeekContinuationData?.continuation) {
          continuation = item.playerSeekContinuationData.continuation;
          hasReplayToken = true;
          break;
        }
      }

      if (!continuation && Array.isArray(renderer.header?.liveChatHeaderRenderer?.viewSelector?.sortFilterSubMenuRenderer?.subMenuItems)) {
        const subItems = renderer.header.liveChatHeaderRenderer.viewSelector.sortFilterSubMenuRenderer.subMenuItems;
        for (const sub of subItems) {
          const token = sub?.continuation?.reloadContinuationData?.continuation;
          if (token) {
            continuation = token;
            break;
          }
        }
      }

      return {
        hasLiveChat: Boolean(continuation),
        isReplay: hasReplayToken,
        continuation
      };
    } catch {
      return empty;
    }
  }

  /**
   * Returns initial watch data if it matches the requested videoId.
   */
  function readInitialData(targetVideoId) {
    if (latestSpaPayload && (!targetVideoId || latestSpaPayload.videoId === targetVideoId)) {
      return latestSpaPayload.response;
    }

    try {
      const ytdApp = document.querySelector('ytd-app');
      const appDataResponse = ytdApp && ytdApp.data ? ytdApp.data.response : null;
      if (appDataResponse) {
        const appVideoId = extractVideoIdFromResponse(appDataResponse);
        if (!targetVideoId || !appVideoId || appVideoId === targetVideoId) {
          return appDataResponse;
        }
      }
    } catch {
      // Fall through to window.ytInitialData.
    }

    if (window.ytInitialData) {
      const initialVideoId = extractVideoIdFromResponse(window.ytInitialData);
      if (!targetVideoId || !initialVideoId || initialVideoId === targetVideoId) {
        return window.ytInitialData;
      }
    }

    return null;
  }

  /**
   * Performs a same-origin InnerTube /youtubei/v1/next request in the MAIN world.
   */
  async function performInnerTubeNext(requestId, payload) {
    const cfg = readYtcfg();
    const apiKey = payload?.apiKey || cfg?.apiKey;
    const context = payload?.context || cfg?.context;

    if (!apiKey || !context) {
      throw new Error('Missing YouTube InnerTube configuration (ytcfg)');
    }

    const controller = new AbortController();
    activeRequests.set(requestId, controller);

    try {
      const body = { context };
      if (payload?.continuation) {
        body.continuation = payload.continuation;
      } else if (payload?.videoId) {
        body.videoId = payload.videoId;
      }

      const { headers } = await buildInnerTubeHeaders({
        cfg: {
          ...cfg,
          context,
          clientName: payload?.clientName || cfg?.clientName,
          clientVersion: payload?.clientVersion || cfg?.clientVersion,
          visitorData: payload?.visitorData || cfg?.visitorData
        },
        payload,
        includeAuth: true
      });

      const url = `/youtubei/v1/next?key=${encodeURIComponent(apiKey)}&prettyPrint=false`;
      const response = await fetch(url, {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal
      });

      if (!response.ok) {
        const httpErr = new Error(`InnerTube HTTP ${response.status}`);
        httpErr.name = 'HttpError';
        httpErr.status = response.status;
        throw httpErr;
      }

      return await response.json();
    } finally {
      activeRequests.delete(requestId);
    }
  }

  /**
   * Performs a same-origin InnerTube /youtubei/v1/live_chat/get_live_chat_replay request.
   */
  async function performLiveChatReplay(requestId, payload) {
    const cfg = readYtcfg();
    const apiKey = payload?.apiKey || cfg?.apiKey;
    const context = payload?.context || cfg?.context;
    const continuation = payload?.continuation;

    if (!apiKey || !context) {
      throw new Error('Missing YouTube InnerTube configuration (ytcfg)');
    }
    if (!continuation) {
      throw new Error('Missing live chat replay continuation token');
    }

    const controller = new AbortController();
    activeRequests.set(requestId, controller);

    try {
      const body = {
        context,
        continuation
      };

      if (payload?.playerOffsetMs !== undefined && payload?.playerOffsetMs !== null && Number.isFinite(Number(payload.playerOffsetMs))) {
        body.currentPlayerState = {
          playerOffsetMs: String(Math.max(0, Math.round(Number(payload.playerOffsetMs))))
        };
      }

      const { headers } = await buildInnerTubeHeaders({
        cfg: {
          ...cfg,
          context,
          clientName: payload?.clientName || cfg?.clientName,
          clientVersion: payload?.clientVersion || cfg?.clientVersion,
          visitorData: payload?.visitorData || cfg?.visitorData
        },
        payload,
        includeAuth: true
      });

      const url = `/youtubei/v1/live_chat/get_live_chat_replay?key=${encodeURIComponent(apiKey)}&prettyPrint=false`;
      const response = await fetch(url, {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal
      });

      if (!response.ok) {
        const httpErr = new Error(`Live Chat Replay HTTP ${response.status}`);
        httpErr.name = 'HttpError';
        httpErr.status = response.status;
        throw httpErr;
      }

      return await response.json();
    } finally {
      activeRequests.delete(requestId);
    }
  }

  function reply(requestId, ok, data, error) {
    window.postMessage(
      {
        channel: BRIDGE_CHANNEL,
        direction: 'to-content',
        requestId,
        ok,
        data: ok ? data : null,
        error: ok ? null : error
      },
      window.location.origin
    );
  }

  window.addEventListener('message', async (event) => {
    if (event.source !== window) return;
    if (event.origin !== window.location.origin) return;

    const msg = event.data;
    if (!msg || msg.channel !== BRIDGE_CHANNEL || msg.direction !== 'to-page') {
      return;
    }

    const { requestId, action, payload } = msg;
    if (!requestId) return;

    try {
      if (action === 'PING') {
        reply(requestId, true, { ready: true });
        return;
      }

      if (action === 'ABORT_REQUEST') {
        const targetId = payload?.targetRequestId;
        if (targetId && activeRequests.has(targetId)) {
          activeRequests.get(targetId).abort();
          activeRequests.delete(targetId);
        }
        reply(requestId, true, { aborted: true });
        return;
      }

      if (action === 'GET_PAGE_CONTEXT') {
        const cfg = readYtcfg();
        const initialData = readInitialData(payload?.videoId || null);
        const commentInit = extractCommentInitFromResponse(initialData);
        const liveChatInit = extractLiveChatInitFromResponse(initialData);
        const safeCfg = cfg ? JSON.parse(JSON.stringify(cfg)) : null;
        reply(requestId, true, {
          ytcfg: safeCfg,
          commentInit,
          liveChatInit
        });
        return;
      }

      if (action === 'GET_LIVE_CHAT_INIT') {
        const targetVideoId = payload?.videoId || getVideoIdFromLocation();
        const initialData = readInitialData(targetVideoId);
        let liveChatInit = extractLiveChatInitFromResponse(initialData);
        if (!liveChatInit.continuation && targetVideoId) {
          const nextJson = await performInnerTubeNext(requestId, { videoId: targetVideoId });
          liveChatInit = extractLiveChatInitFromResponse(nextJson);
        }
        reply(requestId, true, liveChatInit);
        return;
      }

      if (action === 'INNERTUBE_LIVE_CHAT_REPLAY') {
        const json = await performLiveChatReplay(requestId, payload);
        reply(requestId, true, json);
        return;
      }

      if (action === 'INNERTUBE_NEXT') {
        const json = await performInnerTubeNext(requestId, payload);
        reply(requestId, true, json);
        return;
      }

      if (action === 'PERFORM_COMMENT_ACTION') {
        const actionResult = await executeCommentAction(payload);
        reply(requestId, true, actionResult);
        return;
      }

      if (action === 'GET_CAPTION_TRACKS') {
        const captionData = readCaptionTracks(payload?.videoId || null);
        reply(requestId, true, captionData);
        return;
      }

      if (action === 'GET_TRANSCRIPT_SEGMENTS') {
        const transcriptResult = await fetchTranscriptInBridge(requestId, payload);
        reply(requestId, true, transcriptResult);
        return;
      }

      reply(requestId, false, null, { name: 'Error', message: `Unknown bridge action: ${action}` });
    } catch (err) {
      reply(requestId, false, null, {
        name: err?.name || 'Error',
        message: err?.message || String(err),
        status: err?.status ?? null
      });
    }
  });
})();
