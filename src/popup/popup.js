/**
 * Popup controller for ChronoChat for YouTube.
 * Uses textContent and programmatic DOM only.
 */

import {
  createTab,
  getExtensionUrl,
  openOptionsPage,
  queryTabs,
  sendTabMessage
} from '../shared/browser-compat.js';
import { t } from '../shared/i18n.js';
import { getSettings, saveSettings } from '../shared/storage.js';
import { SUPPORT_LINKS } from '../shared/support-links.js';
import { sanitizeHttpsUrl } from '../shared/timestamp-parser.js';

const els = {
  tagline: document.getElementById('app-tagline'),
  btnLangPt: document.getElementById('btn-lang-pt'),
  btnLangEn: document.getElementById('btn-lang-en'),
  toggleEnabled: document.getElementById('toggle-enabled'),
  statusDot: document.getElementById('status-dot'),
  statusText: document.getElementById('status-text'),
  youtubeTotal: document.getElementById('youtube-total'),
  btnReload: document.getElementById('btn-reload'),
  labelReload: document.getElementById('label-reload'),
  fetchControls: document.getElementById('fetch-controls'),
  btnLoadMore: document.getElementById('btn-load-more'),
  btnLoadAll: document.getElementById('btn-load-all'),
  btnStop: document.getElementById('btn-stop'),
  sourceCard: document.getElementById('source-card'),
  labelSource: document.getElementById('label-source'),
  sourceButtons: Array.from(document.querySelectorAll('.source-btn')),
  btnSimulate: document.getElementById('btn-simulate'),
  labelSimulate: document.getElementById('label-simulate'),
  labelMode: document.getElementById('label-mode'),
  modeCards: Array.from(document.querySelectorAll('.mode-card')),
  labelPosition: document.getElementById('label-position'),
  btnResetPos: document.getElementById('btn-reset-pos'),
  posCells: Array.from(document.querySelectorAll('.pos-cell')),
  customPosRow: document.getElementById('custom-pos-row'),
  customPosBadge: document.getElementById('custom-pos-badge'),
  labelTheme: document.getElementById('label-theme'),
  themeChips: Array.from(document.querySelectorAll('.theme-chip')),
  labelOpacity: document.getElementById('label-opacity'),
  rangeOpacity: document.getElementById('range-opacity'),
  valOpacity: document.getElementById('val-opacity'),
  labelFontSize: document.getElementById('label-fontsize'),
  rangeFontSize: document.getElementById('range-fontsize'),
  valFontSize: document.getElementById('val-fontsize'),
  labelDuration: document.getElementById('label-duration'),
  rangeDuration: document.getElementById('range-duration'),
  valDuration: document.getElementById('val-duration'),
  labelHeatmap: document.getElementById('label-heatmap'),
  toggleHeatmap: document.getElementById('toggle-heatmap'),
  labelSpoiler: document.getElementById('label-spoiler'),
  toggleSpoiler: document.getElementById('toggle-spoiler'),
  rowMuteChannel: document.getElementById('row-mute-channel'),
  labelMuteChannel: document.getElementById('label-mute-channel'),
  toggleMuteChannel: document.getElementById('toggle-mute-channel'),
  labelTopLimit: document.getElementById('label-top-limit'),
  inputTopLimit: document.getElementById('input-top-limit'),
  topChips: Array.from(document.querySelectorAll('.top-chip')),
  chipTopAll: document.getElementById('chip-top-all'),
  btnOptions: document.getElementById('btn-options'),
  labelOptions: document.getElementById('label-options'),
  githubLink: document.getElementById('github-link'),
  btnSupport: document.getElementById('btn-support'),
  labelSupport: document.getElementById('label-support')
};

let currentSettings = null;
let activeTabId = null;
let activeChannelName = null;
let debounceTimer = null;

function debouncedSave(partial) {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(async () => {
    currentSettings = await saveSettings(partial);
  }, 110);
}

function applyLabels(lang) {
  els.tagline.textContent = t('tagline', {}, lang);
  els.labelReload.textContent = t('reloadCommentsBtn', {}, lang);
  els.btnLoadMore.textContent = t('loadMore500Btn', {}, lang);
  els.btnLoadAll.textContent = t('loadAllBtn', {}, lang);
  els.btnStop.textContent = t('stopLoadingBtn', {}, lang);
  els.labelSimulate.textContent = t('simulateBalloonBtn', {}, lang);
  els.labelSource.textContent = t('sourceModeLabel', {}, lang);
  for (const sBtn of els.sourceButtons) {
    const sSpan = sBtn.querySelector('.source-name');
    const sKey = sSpan?.getAttribute('data-i18n');
    if (sSpan && sKey) sSpan.textContent = t(sKey, {}, lang);
  }
  els.labelMode.textContent = t('displayModeLabel', {}, lang);

  for (const card of els.modeCards) {
    const span = card.querySelector('.mode-name');
    const key = span?.getAttribute('data-i18n');
    if (span && key) span.textContent = t(key, {}, lang);
  }

  els.labelPosition.textContent = t('positionLabel', {}, lang);
  els.btnResetPos.textContent = t('positionResetBtn', {}, lang);
  els.customPosBadge.textContent = t('positionCustomBadge', {}, lang);
  els.labelTheme.textContent = t('themeLabel', {}, lang);
  els.labelOpacity.textContent = t('quickOpacityLabel', {}, lang);
  els.labelFontSize.textContent = t('quickFontSizeLabel', {}, lang);
  els.labelDuration.textContent = t('quickDurationLabel', {}, lang);
  els.labelHeatmap.textContent = t('heatmapToggle', {}, lang);
  els.labelSpoiler.textContent = t('spoilerBlurToggle', {}, lang);
  els.labelMuteChannel.textContent = activeChannelName
    ? `${t('muteChannelToggle', {}, lang)} (${activeChannelName})`
    : t('muteChannelToggle', {}, lang);
  els.labelTopLimit.textContent = t('topLimitPopupLabel', {}, lang);
  els.chipTopAll.textContent = t('topLimitAllChip', {}, lang);
  els.labelOptions.textContent = t('openOptionsBtn', {}, lang);
  els.githubLink.textContent = t('githubLinkText', {}, lang);
  els.labelSupport.textContent = t('supportLinkText', {}, lang);
  const safeRepo = sanitizeHttpsUrl(SUPPORT_LINKS.githubRepo);
  if (safeRepo) {
    els.githubLink.href = safeRepo;
  } else {
    els.githubLink.hidden = true;
  }
}

function syncControlsFromSettings(s) {
  els.btnLangPt.classList.toggle('active', s.language === 'pt-BR');
  els.btnLangEn.classList.toggle('active', s.language === 'en');
  els.toggleEnabled.checked = Boolean(s.enabled);

  for (const sBtn of els.sourceButtons) {
    sBtn.classList.toggle('active', sBtn.dataset.source === (s.sourceMode || 'comments'));
  }

  for (const card of els.modeCards) {
    card.classList.toggle('active', card.dataset.mode === s.displayMode);
  }

  const isCustomPos = s.positionPreset === 'custom';
  els.customPosRow.hidden = !isCustomPos;
  for (const cell of els.posCells) {
    cell.classList.toggle('active', !isCustomPos && cell.dataset.pos === s.positionPreset);
  }

  for (const chip of els.themeChips) {
    chip.classList.toggle('active', chip.dataset.theme === s.themePreset);
  }

  const opacityPct = Math.round((Number(s.bgOpacity) ?? 0.72) * 100);
  els.rangeOpacity.value = String(opacityPct);
  els.valOpacity.textContent = `${opacityPct}%`;

  els.rangeFontSize.value = String(s.fontSize ?? 13);
  els.valFontSize.textContent = `${els.rangeFontSize.value}px`;

  els.rangeDuration.value = String(s.baseDurationSec ?? 5.5);
  els.valDuration.textContent = `${els.rangeDuration.value}s`;

  els.toggleHeatmap.checked = Boolean(s.heatmapEnabled && s.timelineStyle !== 'disabled');
  els.toggleSpoiler.checked = Boolean(s.spoilerBlurEnabled);

  const topLimit = Number(s.topCommentsLimit) || 0;
  els.inputTopLimit.value = String(topLimit);
  for (const chip of els.topChips) {
    chip.classList.toggle('active', Number(chip.dataset.top) === topLimit);
  }
}

function renderStatus(status) {
  const lang = currentSettings?.language || 'pt-BR';

  if (!status || !status.hasVideo) {
    activeChannelName = null;
    els.sourceCard.hidden = true;
    els.statusDot.dataset.state = 'idle';
    els.statusText.textContent = t('statusNoVideo', {}, lang);
    els.youtubeTotal.hidden = true;
    els.fetchControls.hidden = true;
    els.btnReload.disabled = true;
    els.btnSimulate.disabled = true;
    els.rowMuteChannel.classList.add('disabled-row');
    els.toggleMuteChannel.checked = false;
    els.labelMuteChannel.textContent = t('muteChannelToggle', {}, lang);
    return;
  }

  activeChannelName = status.channelName || null;
  els.rowMuteChannel.classList.toggle('disabled-row', !activeChannelName);
  els.toggleMuteChannel.checked = Boolean(status.channelMuted);
  els.labelMuteChannel.textContent = activeChannelName
    ? `${t('muteChannelToggle', {}, lang)} (${activeChannelName})`
    : t('muteChannelToggle', {}, lang);

  els.btnReload.disabled = Boolean(status.channelMuted);
  els.btnSimulate.disabled = Boolean(status.channelMuted || !currentSettings?.enabled);
  els.sourceCard.hidden = !(status.hasLiveChatReplay || status.hasImportedChat);
  for (const sBtn of els.sourceButtons) {
    if (sBtn.dataset.source === 'live-chat') {
      const span = sBtn.querySelector('.source-name');
      if (span) {
        const key = status.hasImportedChat && !status.hasLiveChatReplay ? 'sourceImportedChat' : 'sourceLiveChat';
        span.textContent = t(key, {}, lang);
      }
    }
  }
  els.statusDot.dataset.state = status.phase || 'idle';

  if (status.youtubeTotalText) {
    els.youtubeTotal.hidden = false;
    els.youtubeTotal.textContent = t('statusYoutubeTotal', { total: status.youtubeTotalText }, lang);
  } else {
    els.youtubeTotal.hidden = true;
  }

  const locale = lang === 'en' ? 'en-US' : 'pt-BR';
  const fetched = status.fetchedComments || 0;
  const validTs = status.validTimestampsCount ?? status.timestampEntriesCount ?? 0;
  const shownTs = status.displayedTimestampsCount ?? validTs;
  const topLimit = Number(status.topCommentsLimit ?? currentSettings?.topCommentsLimit ?? 0);
  const filteredNoise = status.filteredNoiseCount || 0;

  const fmtFetched = fetched.toLocaleString(locale);
  const fmtValidTs = validTs.toLocaleString(locale);
  const fmtShownTs = shownTs.toLocaleString(locale);
  const fmtFiltered = filteredNoise.toLocaleString(locale);

  els.statusText.title = filteredNoise > 0
    ? t('statusFilteredNoiseHint', { filtered: fmtFiltered }, lang)
    : '';

  if (status.phase === 'muted' || status.channelMuted) {
    els.statusText.textContent = t('statusMutedChannel', { channel: activeChannelName || '-' }, lang);
  } else if (status.phase === 'disabled') {
    els.statusText.textContent = t('statusCommentsDisabled', {}, lang);
  } else if (status.phase === 'error') {
    els.statusText.textContent = t('statusError', { reason: status.reason || 'Error' }, lang);
  } else if (status.phase === 'fallback') {
    els.statusText.textContent = t('statusFallbackDom', { timestamps: fmtValidTs }, lang);
  } else if (status.phase === 'retrying') {
    els.statusText.textContent = t('statusRetrying', { waitSec: status.waitSec || 2, fetched: fmtFetched }, lang);
  } else if (status.phase === 'stopped') {
    els.statusText.textContent = t('statusStopped', { fetched: fmtFetched, timestamps: fmtValidTs }, lang);
  } else if ((status.hasLiveChatReplay || status.hasImportedChat) && (currentSettings?.sourceMode || 'comments') === 'live-chat') {
    const buffered = (status.liveChatBufferedCount || 0).toLocaleString(locale);
    els.statusText.textContent = status.hasImportedChat && !status.hasLiveChatReplay
      ? t('importedChatStats', { count: buffered }, lang)
      : t('statusLiveChatActive', { buffered }, lang);
  } else if ((status.hasLiveChatReplay || status.hasImportedChat) && (currentSettings?.sourceMode || 'comments') === 'hybrid') {
    const chatCnt = (status.liveChatBufferedCount || 0).toLocaleString(locale);
    els.statusText.textContent = t('statusHybridActive', { comments: fmtValidTs, chat: chatCnt }, lang);
  } else if (status.phase === 'ready') {
    if (topLimit > 0 && validTs > shownTs) {
      els.statusText.textContent = t('statusReadyTop', { fetched: fmtFetched, shown: fmtShownTs, valid: fmtValidTs }, lang);
    } else {
      els.statusText.textContent = t('statusReady', { fetched: fmtFetched, timestamps: fmtValidTs }, lang);
    }
  } else {
    els.statusText.textContent = t('statusLoading', { fetched: fmtFetched, timestamps: fmtValidTs }, lang);
  }

  const isFetching = Boolean(status.isFetching);
  const hasMore = Boolean(status.hasMore);

  if (!status.channelMuted && (isFetching || hasMore)) {
    els.fetchControls.hidden = false;
    els.btnLoadMore.hidden = isFetching || !hasMore;
    els.btnLoadAll.hidden = isFetching || !hasMore;
    els.btnStop.hidden = !isFetching;
  } else {
    els.fetchControls.hidden = true;
  }
}

async function sendToActiveTab(message) {
  if (!activeTabId) return null;
  try {
    return await sendTabMessage(activeTabId, message);
  } catch {
    return null;
  }
}

async function refreshTabStatus() {
  try {
    const [tab] = await queryTabs({ active: true, currentWindow: true });
    if (!tab?.id) {
      renderStatus(null);
      return;
    }
    activeTabId = tab.id;
    const status = await sendTabMessage(tab.id, { type: 'CHRONOCHAT_GET_STATUS' });
    renderStatus(status);
  } catch {
    renderStatus(null);
  }
}

async function init() {
  currentSettings = await getSettings();
  applyLabels(currentSettings.language);
  syncControlsFromSettings(currentSettings);

  els.btnLangPt.addEventListener('click', async () => {
    currentSettings = await saveSettings({ language: 'pt-BR' });
    applyLabels('pt-BR');
    syncControlsFromSettings(currentSettings);
    refreshTabStatus();
  });

  els.btnLangEn.addEventListener('click', async () => {
    currentSettings = await saveSettings({ language: 'en' });
    applyLabels('en');
    syncControlsFromSettings(currentSettings);
    refreshTabStatus();
  });

  els.toggleEnabled.addEventListener('change', async () => {
    currentSettings = await saveSettings({ enabled: els.toggleEnabled.checked });
    syncControlsFromSettings(currentSettings);
    setTimeout(refreshTabStatus, 150);
  });

  for (const sBtn of els.sourceButtons) {
    sBtn.addEventListener('click', async () => {
      const nextSource = sBtn.dataset.source;
      currentSettings = await saveSettings({ sourceMode: nextSource });
      syncControlsFromSettings(currentSettings);
      setTimeout(refreshTabStatus, 140);
    });
  }

  for (const card of els.modeCards) {
    card.addEventListener('click', async () => {
      currentSettings = await saveSettings({ displayMode: card.dataset.mode });
      syncControlsFromSettings(currentSettings);
    });
  }

  for (const cell of els.posCells) {
    cell.addEventListener('click', async () => {
      currentSettings = await saveSettings({ positionPreset: cell.dataset.pos });
      syncControlsFromSettings(currentSettings);
    });
  }

  els.btnResetPos.addEventListener('click', async () => {
    currentSettings = await saveSettings({ positionPreset: 'bottom-left' });
    syncControlsFromSettings(currentSettings);
  });

  for (const chip of els.themeChips) {
    chip.addEventListener('click', async () => {
      currentSettings = await saveSettings({ themePreset: chip.dataset.theme });
      syncControlsFromSettings(currentSettings);
    });
  }

  els.rangeOpacity.addEventListener('input', () => {
    const pct = Number(els.rangeOpacity.value);
    els.valOpacity.textContent = `${pct}%`;
    debouncedSave({ themePreset: 'custom', bgOpacity: Math.round(pct) / 100 });
  });

  els.rangeFontSize.addEventListener('input', () => {
    const px = Number(els.rangeFontSize.value);
    els.valFontSize.textContent = `${px}px`;
    debouncedSave({ fontSize: px });
  });

  els.rangeDuration.addEventListener('input', () => {
    const sec = Number(els.rangeDuration.value);
    els.valDuration.textContent = `${sec}s`;
    debouncedSave({ baseDurationSec: sec });
  });

  els.toggleHeatmap.addEventListener('change', async () => {
    const on = els.toggleHeatmap.checked;
    currentSettings = await saveSettings({
      heatmapEnabled: on,
      timelineStyle: on && currentSettings.timelineStyle === 'disabled' ? 'full' : currentSettings.timelineStyle
    });
  });

  els.toggleSpoiler.addEventListener('change', async () => {
    currentSettings = await saveSettings({ spoilerBlurEnabled: els.toggleSpoiler.checked });
  });

  els.toggleMuteChannel.addEventListener('change', async () => {
    if (!activeChannelName) return;
    const list = Array.isArray(currentSettings.blockedChannels) ? [...currentSettings.blockedChannels] : [];
    const targetLower = activeChannelName.toLowerCase();
    const filtered = list.filter((c) => String(c).toLowerCase() !== targetLower);
    if (els.toggleMuteChannel.checked) {
      filtered.push(activeChannelName);
    }
    currentSettings = await saveSettings({ blockedChannels: filtered });
    setTimeout(refreshTabStatus, 180);
  });

  for (const chip of els.topChips) {
    chip.addEventListener('click', async () => {
      const val = Number.parseInt(chip.dataset.top || '0', 10);
      currentSettings = await saveSettings({ topCommentsLimit: val });
      syncControlsFromSettings(currentSettings);
      setTimeout(refreshTabStatus, 140);
    });
  }

  els.inputTopLimit.addEventListener('input', () => {
    const val = Math.max(0, Number.parseInt(els.inputTopLimit.value, 10) || 0);
    for (const chip of els.topChips) {
      chip.classList.toggle('active', Number(chip.dataset.top) === val);
    }
    debouncedSave({ topCommentsLimit: val });
    setTimeout(refreshTabStatus, 180);
  });

  els.btnSimulate.addEventListener('click', async () => {
    await sendToActiveTab({ type: 'CHRONOCHAT_TRIGGER_DEMO' });
  });

  els.btnReload.addEventListener('click', async () => {
    await sendToActiveTab({ type: 'CHRONOCHAT_RELOAD_COMMENTS' });
    setTimeout(refreshTabStatus, 250);
  });

  els.btnLoadMore.addEventListener('click', async () => {
    await sendToActiveTab({ type: 'CHRONOCHAT_LOAD_MORE', extraCount: 500 });
    setTimeout(refreshTabStatus, 150);
  });

  els.btnLoadAll.addEventListener('click', async () => {
    await sendToActiveTab({ type: 'CHRONOCHAT_LOAD_ALL' });
    setTimeout(refreshTabStatus, 150);
  });

  els.btnStop.addEventListener('click', async () => {
    await sendToActiveTab({ type: 'CHRONOCHAT_STOP_LOADING' });
    setTimeout(refreshTabStatus, 150);
  });

  els.btnOptions.addEventListener('click', () => {
    openOptionsPage();
  });

  els.btnSupport.addEventListener('click', () => {
    const url = getExtensionUrl('src/options/options.html?tab=about');
    createTab({ url }).catch(() => openOptionsPage());
  });

  await refreshTabStatus();
  const pollId = setInterval(refreshTabStatus, 800);
  window.addEventListener('unload', () => clearInterval(pollId));
}

init();
