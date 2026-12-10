/**
 * First-party YouTube Live Chat Replay fetcher with sliding-window buffering.
 * Fetches archived livestream and premiere chat via /youtubei/v1/live_chat/get_live_chat_replay.
 */

import { logger } from '../shared/defaults.js';
import { isAllowedInlineAssetUrl } from '../shared/emote-manager.js';
import { formatTimestamp, sanitizeHttpsUrl, sanitizePlainText } from '../shared/timestamp-parser.js';
import { callPageBridge, ensureBridgeReady } from './comment-fetcher.js';

export const LIVE_CHAT_LOOKAHEAD_SEC = 180;
export const LIVE_CHAT_EVICT_BEHIND_SEC = 90;
export const LIVE_CHAT_MAX_BUFFER = 3000;
const INTER_PAGE_DELAY_MS = 120;
const MAX_FETCH_PAGES_PER_SYNC = 12;

function sleepAbortable(ms, signal) {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  if (ms <= 0) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timerId);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timerId = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function extractSimpleOrRunsText(node) {
  if (!node) return '';
  if (typeof node.simpleText === 'string') {
    return sanitizePlainText(node.simpleText);
  }
  if (Array.isArray(node.runs)) {
    return sanitizePlainText(
      node.runs
        .map((run) => {
          if (typeof run?.text === 'string') return run.text;
          if (run?.emoji) {
            return run.emoji.shortcuts?.[0] || run.emoji.emojiId || '';
          }
          return '';
        })
        .join('')
    );
  }
  return '';
}

function extractSafeMessageRuns(runs) {
  if (!Array.isArray(runs)) return { text: '', messageRuns: [], youtubeEmojis: null };

  const messageRuns = [];
  const textParts = [];
  const youtubeEmojis = {};

  for (const run of runs) {
    if (!run || typeof run !== 'object') continue;
    if (typeof run.text === 'string' && run.text.length > 0) {
      // Preserve intentional spaces around emoji runs before joining full text.
      const clean = run.text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
      if (clean) {
        textParts.push(clean);
        messageRuns.push({ type: 'text', text: clean });
      }
      continue;
    }

    if (run.emoji && typeof run.emoji === 'object') {
      const shortcut = sanitizePlainText(
        run.emoji.shortcuts?.[0] || run.emoji.searchTerms?.[0] || run.emoji.emojiId || ''
      );
      const thumbs = run.emoji.image?.thumbnails;
      const rawThumb = Array.isArray(thumbs) && thumbs.length > 0
        ? thumbs[thumbs.length - 1]?.url || thumbs[0]?.url
        : '';
      const emojiUrl = isAllowedInlineAssetUrl(rawThumb) || sanitizeHttpsUrl(rawThumb);

      if (shortcut) {
        textParts.push(shortcut);
      }

      if (emojiUrl) {
        if (shortcut) {
          youtubeEmojis[shortcut] = emojiUrl;
        }
        messageRuns.push({
          type: 'emoji',
          text: shortcut || '',
          label: shortcut || '',
          url: emojiUrl,
          isCustom: Boolean(run.emoji.isCustomEmoji)
        });
      } else if (shortcut) {
        messageRuns.push({ type: 'text', text: shortcut });
      }
    }
  }

  return {
    text: sanitizePlainText(textParts.join('').replace(/\s+/g, ' ').trim()),
    messageRuns,
    youtubeEmojis: Object.keys(youtubeEmojis).length > 0 ? youtubeEmojis : null
  };
}

function pickAvatarUrl(authorPhoto) {
  const thumbs = authorPhoto?.thumbnails;
  if (!Array.isArray(thumbs) || thumbs.length === 0) return '';
  const best = thumbs[thumbs.length - 1]?.url || thumbs[0]?.url || '';
  return sanitizeHttpsUrl(best);
}

function extractAuthorBadges(authorBadges) {
  const flags = {
    isOwner: false,
    isModerator: false,
    isMember: false,
    isVerified: false
  };
  if (!Array.isArray(authorBadges)) return flags;

  for (const entry of authorBadges) {
    const badge = entry?.liveChatAuthorBadgeRenderer;
    if (!badge) continue;

    const iconType = String(badge.icon?.iconType || '').toUpperCase();
    const tooltip = String(
      badge.tooltip || badge.accessibility?.accessibilityData?.label || ''
    ).toLowerCase();

    if (iconType === 'OWNER') flags.isOwner = true;
    else if (iconType === 'MODERATOR') flags.isModerator = true;
    else if (iconType === 'VERIFIED') flags.isVerified = true;

    if (
      badge.customThumbnail ||
      iconType.includes('MEMBER') ||
      tooltip.includes('member') ||
      tooltip.includes('membro')
    ) {
      flags.isMember = true;
    }
  }

  return flags;
}

function argbIntToHex(colorInt) {
  if (typeof colorInt !== 'number' || !Number.isFinite(colorInt)) return '';
  const rgb = colorInt & 0xffffff;
  return `#${rgb.toString(16).padStart(6, '0')}`;
}

function parseRendererToEntry(item, timestampSec) {
  if (!item || typeof item !== 'object') return null;

  let renderer = null;
  let superChatAmount = '';
  let superChatColor = '';
  let forceMember = false;

  if (item.liveChatTextMessageRenderer) {
    renderer = item.liveChatTextMessageRenderer;
  } else if (item.liveChatPaidMessageRenderer) {
    renderer = item.liveChatPaidMessageRenderer;
    superChatAmount = extractSimpleOrRunsText(renderer.purchaseAmountText);
    superChatColor = argbIntToHex(renderer.headerBackgroundColor);
  } else if (item.liveChatMembershipItemRenderer) {
    renderer = item.liveChatMembershipItemRenderer;
    forceMember = true;
  } else if (item.liveChatPaidStickerRenderer) {
    renderer = item.liveChatPaidStickerRenderer;
    superChatAmount = extractSimpleOrRunsText(renderer.purchaseAmountText);
    superChatColor = argbIntToHex(renderer.backgroundColor);
  }

  if (!renderer) return null;

  const rawId = sanitizePlainText(renderer.id || '');
  const author = extractSimpleOrRunsText(renderer.authorName) || 'YouTube User';
  const avatarUrl = pickAvatarUrl(renderer.authorPhoto);
  const badges = extractAuthorBadges(renderer.authorBadges);
  if (forceMember) badges.isMember = true;

  let text = '';
  let messageRuns = [];
  let youtubeEmojis = null;

  if (renderer.message?.runs) {
    const parsed = extractSafeMessageRuns(renderer.message.runs);
    text = parsed.text;
    messageRuns = parsed.messageRuns;
    youtubeEmojis = parsed.youtubeEmojis;
  } else if (renderer.headerSubtext?.runs || renderer.headerPrimaryText?.runs) {
    const primary = extractSimpleOrRunsText(renderer.headerPrimaryText);
    const sub = extractSimpleOrRunsText(renderer.headerSubtext);
    text = sanitizePlainText([primary, sub].filter(Boolean).join(' '));
  }

  if (!text && superChatAmount) {
    text = superChatAmount;
  }
  if (!text) return null;

  const cleanTsSec = Math.max(0, Math.round(timestampSec * 1000) / 1000);
  const tsFormatted = formatTimestamp(Math.max(0, Math.floor(cleanTsSec)));
  const id = rawId || `lc_${Math.round(cleanTsSec * 1000)}_${author}`;
  const priorityScore =
    (superChatAmount ? 1000 : 0) +
    (badges.isOwner ? 500 : 0) +
    (badges.isModerator ? 250 : 0) +
    (badges.isMember ? 100 : 0) +
    Math.min(50, text.length);

  return {
    id: `lc:${id}`,
    commentId: id,
    source: 'live-chat',
    timestamp: cleanTsSec,
    timestampSec: cleanTsSec,
    timestampText: tsFormatted,
    timestampFormatted: tsFormatted,
    text,
    contextText: text,
    fullText: text,
    messageRuns,
    runs: messageRuns,
    youtubeEmojis,
    author,
    avatarUrl,
    likes: 0,
    priorityScore,
    isPinned: false,
    isHearted: badges.isOwner,
    isOwner: badges.isOwner,
    isModerator: badges.isModerator,
    isMember: badges.isMember,
    isVerified: badges.isVerified,
    superChatAmount,
    superChatColor,
    isReplayItem: true
  };
}

/**
 * Pure parser for InnerTube /youtubei/v1/live_chat/get_live_chat_replay responses.
 * @param {Record<string, any>} jsonData
 */
export function parseLiveChatReplayPayload(jsonData) {
  const continuationRoot = jsonData?.continuationContents?.liveChatContinuation || {};
  const rawActions = Array.isArray(continuationRoot.actions) ? continuationRoot.actions : [];
  const rawContinuations = Array.isArray(continuationRoot.continuations)
    ? continuationRoot.continuations
    : [];

  let nextContinuation = null;
  let seekContinuation = null;
  let timeoutMs = 1500;

  for (const cont of rawContinuations) {
    if (!cont || typeof cont !== 'object') continue;
    if (cont.liveChatReplayContinuationData?.continuation) {
      nextContinuation = cont.liveChatReplayContinuationData.continuation;
      if (Number.isFinite(cont.liveChatReplayContinuationData.timeUntilLastMessageMsec)) {
        timeoutMs = Math.max(200, cont.liveChatReplayContinuationData.timeUntilLastMessageMsec);
      }
    } else if (cont.timedContinuationData?.continuation && !nextContinuation) {
      nextContinuation = cont.timedContinuationData.continuation;
      if (Number.isFinite(cont.timedContinuationData.timeoutMs)) {
        timeoutMs = Math.max(200, cont.timedContinuationData.timeoutMs);
      }
    } else if (cont.invalidationContinuationData?.continuation && !nextContinuation) {
      nextContinuation = cont.invalidationContinuationData.continuation;
    } else if (cont.reloadContinuationData?.continuation && !nextContinuation) {
      nextContinuation = cont.reloadContinuationData.continuation;
    }

    if (cont.playerSeekContinuationData?.continuation) {
      seekContinuation = cont.playerSeekContinuationData.continuation;
    }
  }

  const messages = [];
  for (const action of rawActions) {
    const replayAction = action?.replayChatItemAction;
    if (!replayAction) continue;

    const offsetMs = Number(replayAction.videoOffsetTimeMsec);
    if (!Number.isFinite(offsetMs) || offsetMs < 0) continue;

    const timestampSec = offsetMs / 1000;
    const nestedActions = Array.isArray(replayAction.actions) ? replayAction.actions : [];

    for (const sub of nestedActions) {
      const item = sub?.addChatItemAction?.item;
      if (!item) continue;
      const entry = parseRendererToEntry(item, timestampSec);
      if (entry) {
        messages.push(entry);
      }
    }
  }

  messages.sort((a, b) => a.timestamp - b.timestamp);

  return {
    messages,
    nextContinuation,
    seekContinuation,
    timeoutMs,
    minTimestamp: messages.length > 0 ? messages[0].timestamp : null,
    maxTimestamp: messages.length > 0 ? messages[messages.length - 1].timestamp : null
  };
}

/**
 * Samples dense live chat streams per second bucket, keeping high-priority items first.
 * @param {Array<Record<string, any>>} messages
 * @param {number} maxPerSec
 */
export function sampleLiveChatMessages(messages, maxPerSec = 3) {
  if (!Array.isArray(messages) || messages.length === 0) return [];
  const cap = Math.max(1, Math.min(10, Math.round(Number(maxPerSec) || 3)));

  const buckets = new Map();
  for (const msg of messages) {
    const sec = Math.max(0, Math.floor(msg.timestamp || 0));
    let list = buckets.get(sec);
    if (!list) {
      list = [];
      buckets.set(sec, list);
    }
    list.push(msg);
  }

  const selected = [];
  for (const list of buckets.values()) {
    if (list.length <= cap) {
      for (const item of list) selected.push(item);
      continue;
    }

    const ranked = [...list].sort((a, b) => {
      const scoreA =
        (a.superChatAmount ? 1000 : 0) +
        (a.isOwner ? 500 : 0) +
        (a.isModerator ? 250 : 0) +
        (a.isMember ? 100 : 0);
      const scoreB =
        (b.superChatAmount ? 1000 : 0) +
        (b.isOwner ? 500 : 0) +
        (b.isModerator ? 250 : 0) +
        (b.isMember ? 100 : 0);
      if (scoreB !== scoreA) return scoreB - scoreA;
      return a.timestamp - b.timestamp;
    });

    const picked = ranked.slice(0, cap).sort((a, b) => a.timestamp - b.timestamp);
    for (const item of picked) selected.push(item);
  }

  selected.sort((a, b) => a.timestamp - b.timestamp);
  return selected;
}

/**
 * Sliding-window Live Chat Replay manager:
 * - Maintains [currentTime - 90s, currentTime + 180s] in memory (capped at 3000 items).
 * - Seeks outside the buffered window abort previous loads and re-anchor via playerOffsetMs.
 */
export class LiveChatReplayManager {
  constructor({
    videoId,
    maxPerSec = 3,
    onWindowUpdated,
    initFn,
    fetchPageFn
  } = {}) {
    this.videoId = videoId || '';
    this.maxPerSec = Math.max(1, Math.min(10, Math.round(Number(maxPerSec) || 3)));
    this.onWindowUpdated = typeof onWindowUpdated === 'function' ? onWindowUpdated : () => {};
    this.initFn = typeof initFn === 'function' ? initFn : null;
    this.fetchPageFn = typeof fetchPageFn === 'function' ? fetchPageFn : null;

    this.hasLiveChatReplay = false;
    this.initialContinuation = null;
    this.seekContinuation = null;
    this.currentContinuation = null;
    this.hasMore = false;
    this.isFetching = false;
    this.destroyed = false;

    this.buffer = [];
    this.seenIds = new Set();
    this.windowStartSec = null;
    this.fetchedUntilSec = null;

    /** @type {AbortController | null} */
    this.activeFetchController = null;
  }

  async _ensureBridge(signal) {
    if (this.initFn && this.fetchPageFn) return;
    await ensureBridgeReady(signal);
  }

  async _fetchInit(signal) {
    if (this.initFn) {
      return await this.initFn(this.videoId, signal);
    }
    await this._ensureBridge(signal);
    return await callPageBridge('GET_LIVE_CHAT_INIT', { videoId: this.videoId }, signal);
  }

  async _fetchReplayPage({ continuation, playerOffsetMs }, signal) {
    if (this.fetchPageFn) {
      return await this.fetchPageFn({ continuation, playerOffsetMs }, signal);
    }
    await this._ensureBridge(signal);
    return await callPageBridge(
      'INNERTUBE_LIVE_CHAT_REPLAY',
      { continuation, playerOffsetMs },
      signal
    );
  }

  /**
   * Checks whether this video has an archived Live Chat Replay stream.
   */
  async detect(seedInit = null, signal = null) {
    if (this.destroyed) return false;

    let initData = seedInit;
    if (!initData || !initData.continuation) {
      initData = await this._fetchInit(signal);
    }

    if (this.destroyed || signal?.aborted) return false;

    const continuation = initData?.continuation || null;
    if (!continuation) {
      this.hasLiveChatReplay = false;
      return false;
    }

    // Ongoing live streams without replay don't support replay offset fetching; verify if unsure.
    if (initData.isReplay) {
      this.hasLiveChatReplay = true;
      this.initialContinuation = continuation;
      this.currentContinuation = continuation;
      this.hasMore = true;
      return true;
    }

    try {
      const probeJson = await this._fetchReplayPage(
        { continuation, playerOffsetMs: 0 },
        signal
      );
      if (this.destroyed || signal?.aborted) return false;

      const parsed = parseLiveChatReplayPayload(probeJson);
      const looksLikeReplay = Boolean(
        parsed.messages.length > 0 ||
          parsed.seekContinuation ||
          probeJson?.continuationContents?.liveChatContinuation?.continuations?.some(
            (c) => c?.liveChatReplayContinuationData || c?.playerSeekContinuationData
          )
      );

      this.hasLiveChatReplay = looksLikeReplay;
      if (looksLikeReplay) {
        this.initialContinuation = continuation;
        this.seekContinuation = parsed.seekContinuation || continuation;
        this.currentContinuation = parsed.nextContinuation || continuation;
        this.hasMore = Boolean(this.currentContinuation);
        this._ingestParsed(parsed, 0);
      }
      return looksLikeReplay;
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      logger.debug('live-chat', 'Probe for live chat replay returned non-replay:', err?.message);
      this.hasLiveChatReplay = false;
      return false;
    }
  }

  _ingestParsed(parsed, anchorSec) {
    if (!parsed) return 0;

    let added = 0;
    for (const msg of parsed.messages) {
      if (this.seenIds.has(msg.id)) continue;
      this.seenIds.add(msg.id);
      this.buffer.push(msg);
      added += 1;
    }

    if (added > 0) {
      this.buffer.sort((a, b) => a.timestamp - b.timestamp);
    }

    const minTs = parsed.minTimestamp != null ? parsed.minTimestamp : anchorSec;
    const maxTs = parsed.maxTimestamp != null ? parsed.maxTimestamp : anchorSec;

    if (this.windowStartSec === null || minTs < this.windowStartSec) {
      this.windowStartSec = minTs;
    }
    if (this.fetchedUntilSec === null || maxTs > this.fetchedUntilSec) {
      this.fetchedUntilSec = maxTs;
    }

    if (parsed.seekContinuation) {
      this.seekContinuation = parsed.seekContinuation;
    }
    this.currentContinuation = parsed.nextContinuation;
    this.hasMore = Boolean(this.currentContinuation);

    return added;
  }

  /**
   * Drops messages older than currentTime - 90s and caps buffer at 3000 items.
   */
  pruneBuffer(currentTimeSec) {
    const cutoff = Math.max(0, currentTimeSec - LIVE_CHAT_EVICT_BEHIND_SEC);
    if (this.buffer.length === 0) return;

    let firstKeep = 0;
    while (firstKeep < this.buffer.length && this.buffer[firstKeep].timestamp < cutoff) {
      this.seenIds.delete(this.buffer[firstKeep].id);
      firstKeep += 1;
    }
    if (firstKeep > 0) {
      this.buffer = this.buffer.slice(firstKeep);
      this.windowStartSec = this.buffer.length > 0 ? this.buffer[0].timestamp : currentTimeSec;
    }

    if (this.buffer.length > LIVE_CHAT_MAX_BUFFER) {
      const overflow = this.buffer.length - LIVE_CHAT_MAX_BUFFER;
      const dropped = this.buffer.splice(0, overflow);
      for (const item of dropped) {
        this.seenIds.delete(item.id);
      }
      this.windowStartSec = this.buffer.length > 0 ? this.buffer[0].timestamp : currentTimeSec;
    }
  }

  _abortActiveFetch() {
    if (this.activeFetchController) {
      this.activeFetchController.abort();
      this.activeFetchController = null;
    }
    this.isFetching = false;
  }

  _isOutsideLoadedWindow(currentTimeSec) {
    if (this.windowStartSec === null || this.fetchedUntilSec === null) {
      return true;
    }
    return (
      currentTimeSec < this.windowStartSec - 2 ||
      currentTimeSec > this.fetchedUntilSec + 5
    );
  }

  /**
   * Keeps [currentTime, currentTime + 180s] buffered and handles out-of-window seeks immediately.
   */
  async syncToTime(currentTimeSec, { isSeek = false, signal = null } = {}) {
    if (this.destroyed || !this.hasLiveChatReplay || signal?.aborted) return;
    const safeTime = Math.max(0, Number(currentTimeSec) || 0);

    const outOfWindow = this._isOutsideLoadedWindow(safeTime) && (isSeek || Math.abs(safeTime - (this.fetchedUntilSec ?? 0)) > 20);

    if (outOfWindow) {
      this._abortActiveFetch();
      this.buffer = [];
      this.seenIds.clear();
      this.windowStartSec = safeTime;
      this.fetchedUntilSec = safeTime;
      this.currentContinuation = this.seekContinuation || this.initialContinuation;
      this.hasMore = Boolean(this.currentContinuation);
      this.onWindowUpdated([], { isSeek: true, currentTime: safeTime });
    } else {
      this.pruneBuffer(safeTime);
    }

    if (this.isFetching || !this.hasMore || !this.currentContinuation) {
      return;
    }

    const targetEndSec = safeTime + LIVE_CHAT_LOOKAHEAD_SEC;
    if (!outOfWindow && this.fetchedUntilSec !== null && this.fetchedUntilSec >= targetEndSec) {
      return;
    }
    if (this.buffer.length >= LIVE_CHAT_MAX_BUFFER) {
      return;
    }

    const fetchController = new AbortController();
    this.activeFetchController = fetchController;
    const combinedSignal =
      signal && typeof AbortSignal !== 'undefined' && typeof AbortSignal.any === 'function'
        ? AbortSignal.any([signal, fetchController.signal])
        : fetchController.signal;

    let forwardAbort = null;
    if (signal && combinedSignal === fetchController.signal) {
      if (signal.aborted) {
        fetchController.abort();
      } else {
        forwardAbort = () => fetchController.abort();
        signal.addEventListener('abort', forwardAbort, { once: true });
      }
    }

    this.isFetching = true;
    try {
      let pages = 0;
      let nextOffsetMs = outOfWindow ? Math.round(safeTime * 1000) : null;

      while (
        !this.destroyed &&
        !combinedSignal.aborted &&
        this.currentContinuation &&
        pages < MAX_FETCH_PAGES_PER_SYNC &&
        this.buffer.length < LIVE_CHAT_MAX_BUFFER &&
        (this.fetchedUntilSec === null || this.fetchedUntilSec < targetEndSec)
      ) {
        const json = await this._fetchReplayPage(
          {
            continuation: this.currentContinuation,
            ...(nextOffsetMs !== null ? { playerOffsetMs: nextOffsetMs } : {})
          },
          combinedSignal
        );

        nextOffsetMs = null;
        if (this.destroyed || combinedSignal.aborted) break;

        const parsed = parseLiveChatReplayPayload(json);
        const prevUntil = this.fetchedUntilSec;
        const added = this._ingestParsed(parsed, safeTime);
        this.pruneBuffer(safeTime);

        if (added > 0 || outOfWindow) {
          this.onWindowUpdated(this.getActiveMessages(), {
            isSeek: outOfWindow && pages === 0,
            currentTime: safeTime
          });
        }

        pages += 1;

        // Avoid spinning if replay reached the stream end with no timestamp progress.
        if (!this.currentContinuation) break;
        if (added === 0 && parsed.maxTimestamp == null && prevUntil === this.fetchedUntilSec) {
          if (pages >= 2) break;
        }

        await sleepAbortable(INTER_PAGE_DELAY_MS, combinedSignal);
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        logger.warn('live-chat', 'Live chat replay fetch error:', err?.message || err);
      }
    } finally {
      if (forwardAbort && signal) {
        signal.removeEventListener('abort', forwardAbort);
      }
      if (this.activeFetchController === fetchController) {
        this.activeFetchController = null;
      }
      this.isFetching = false;
    }
  }

  getActiveMessages() {
    return sampleLiveChatMessages(this.buffer, this.maxPerSec);
  }

  setMaxPerSec(nextMaxPerSec) {
    this.maxPerSec = Math.max(1, Math.min(10, Math.round(Number(nextMaxPerSec) || 3)));
    this.onWindowUpdated(this.getActiveMessages(), { isSeek: false });
  }

  getStats() {
    return {
      hasLiveChatReplay: this.hasLiveChatReplay,
      bufferedCount: this.buffer.length,
      windowStartSec: this.windowStartSec,
      fetchedUntilSec: this.fetchedUntilSec,
      isFetching: this.isFetching
    };
  }

  destroy() {
    this.destroyed = true;
    this._abortActiveFetch();
    this.buffer = [];
    this.seenIds.clear();
  }
}
