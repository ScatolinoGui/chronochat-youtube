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

  let latestSpaPayload = null;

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
      visitorData: visitorData ? String(visitorData) : null
    };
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

      const headers = {
        'Content-Type': 'application/json'
      };

      const clientName = payload?.clientName || cfg?.clientName;
      const clientVersion = payload?.clientVersion || cfg?.clientVersion || context?.client?.clientVersion;
      const visitorData = payload?.visitorData || cfg?.visitorData || context?.client?.visitorData;

      if (clientName) headers['X-YouTube-Client-Name'] = String(clientName);
      if (clientVersion) headers['X-YouTube-Client-Version'] = String(clientVersion);
      if (visitorData) headers['X-Goog-Visitor-Id'] = String(visitorData);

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
        const safeCfg = cfg ? JSON.parse(JSON.stringify(cfg)) : null;
        reply(requestId, true, {
          ytcfg: safeCfg,
          commentInit
        });
        return;
      }

      if (action === 'INNERTUBE_NEXT') {
        const json = await performInnerTubeNext(requestId, payload);
        reply(requestId, true, json);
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
