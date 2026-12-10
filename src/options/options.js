/**
 * Full 5-Tab Customization Options Controller with Live Interactive Preview.
 * Zero innerHTML — uses textContent and programmatic DOM only.
 */

import { FONT_PRESETS, THEME_PRESETS } from '../shared/defaults.js';
import { t } from '../shared/i18n.js';
import { getSettings, mergeWithDefaults, resetSettings, saveSettings } from '../shared/storage.js';

const els = {
  subtitle: document.getElementById('options-subtitle'),
  savedToast: document.getElementById('saved-toast'),
  langPt: document.getElementById('opt-lang-pt'),
  langEn: document.getElementById('opt-lang-en'),
  navTabs: Array.from(document.querySelectorAll('.nav-tab')),
  tabPanels: Array.from(document.querySelectorAll('.tab-panel')),
  // Appearance
  badgeCustomTheme: document.getElementById('badge-custom-theme'),
  themeTiles: Array.from(document.querySelectorAll('.theme-tile')),
  bgColor: document.getElementById('opt-bg-color'),
  textColor: document.getElementById('opt-text-color'),
  accentColor: document.getElementById('opt-accent-color'),
  borderColor: document.getElementById('opt-border-color'),
  bgOpacity: document.getElementById('opt-bg-opacity'),
  valBgOpacity: document.getElementById('val-bg-opacity'),
  backdropBlur: document.getElementById('opt-backdrop-blur'),
  valBackdropBlur: document.getElementById('val-backdrop-blur'),
  borderWidth: document.getElementById('opt-border-width'),
  valBorderWidth: document.getElementById('val-border-width'),
  borderRadius: document.getElementById('opt-border-radius'),
  valBorderRadius: document.getElementById('val-border-radius'),
  shadowIntensity: document.getElementById('opt-shadow-intensity'),
  valShadowIntensity: document.getElementById('val-shadow-intensity'),
  fontFamily: document.getElementById('opt-font-family'),
  fontSize: document.getElementById('opt-font-size'),
  valFontSize: document.getElementById('val-font-size'),
  maxWidth: document.getElementById('opt-max-width'),
  valMaxWidth: document.getElementById('val-max-width'),
  maxLines: document.getElementById('opt-max-lines'),
  valMaxLines: document.getElementById('val-max-lines'),
  showAvatar: document.getElementById('opt-show-avatar'),
  showAuthor: document.getElementById('opt-show-author'),
  showLikes: document.getElementById('opt-show-likes'),
  showTs: document.getElementById('opt-show-ts'),
  showHeart: document.getElementById('opt-show-heart'),
  showPinned: document.getElementById('opt-show-pinned'),
  animType: document.getElementById('opt-anim-type'),
  animSpeed: document.getElementById('opt-anim-speed'),
  valAnimSpeed: document.getElementById('val-anim-speed'),
  // Behavior
  displayMode: document.getElementById('opt-display-mode'),
  posDots: Array.from(document.querySelectorAll('.pos-dot')),
  customPosNote: document.getElementById('opt-custom-pos-note'),
  resetPosBtn: document.getElementById('opt-reset-pos'),
  baseDuration: document.getElementById('opt-base-duration'),
  valBaseDuration: document.getElementById('val-base-duration'),
  dynamicReading: document.getElementById('opt-dynamic-reading'),
  wps: document.getElementById('opt-wps'),
  valWps: document.getElementById('val-wps'),
  timeOffset: document.getElementById('opt-time-offset'),
  valTimeOffset: document.getElementById('val-time-offset'),
  maxSimultaneous: document.getElementById('opt-max-simultaneous'),
  valMaxSimultaneous: document.getElementById('val-max-simultaneous'),
  priority: document.getElementById('opt-priority'),
  hoverFreeze: document.getElementById('opt-hover-freeze'),
  hideControls: document.getElementById('opt-hide-controls'),
  hidePause: document.getElementById('opt-hide-pause'),
  hideAds: document.getElementById('opt-hide-ads'),
  clickAction: document.getElementById('opt-click-action'),
  // Filters
  limit: document.getElementById('opt-limit'),
  sort: document.getElementById('opt-sort'),
  replies: document.getElementById('opt-replies'),
  minLikes: document.getElementById('opt-min-likes'),
  minLen: document.getElementById('opt-min-len'),
  maxLen: document.getElementById('opt-max-len'),
  topLimit: document.getElementById('opt-top-limit'),
  topPresets: Array.from(document.querySelectorAll('#opt-top-presets .preset-chip')),
  alwaysCreator: document.getElementById('opt-always-creator'),
  applyTopHm: document.getElementById('opt-apply-top-hm'),
  cooldownSec: document.getElementById('opt-cooldown-sec'),
  valCooldownSec: document.getElementById('val-cooldown-sec'),
  filterEmpty: document.getElementById('opt-filter-empty'),
  minChars: document.getElementById('opt-min-chars'),
  valMinChars: document.getElementById('val-min-chars'),
  filterBookmarks: document.getElementById('opt-filter-bookmarks'),
  stripLeadingTs: document.getElementById('opt-strip-leading-ts'),
  spoilerBlur: document.getElementById('opt-spoiler-blur'),
  inputSpoilerTag: document.getElementById('input-spoiler-tag'),
  btnAddSpoiler: document.getElementById('btn-add-spoiler'),
  spoilerTagsList: document.getElementById('spoiler-tags-list'),
  inputMutedChannel: document.getElementById('input-muted-channel'),
  btnAddChannel: document.getElementById('btn-add-channel'),
  mutedChannelsList: document.getElementById('muted-channels-list'),
  // Extras
  hmEnabled: document.getElementById('opt-hm-enabled'),
  hideYtHeatmap: document.getElementById('opt-hide-yt-heatmap'),
  timelineStyle: document.getElementById('opt-timeline-style'),
  ultraClean: document.getElementById('opt-ultra-clean'),
  hmTooltip: document.getElementById('opt-hm-tooltip'),
  hmColor: document.getElementById('opt-hm-color'),
  hmHeight: document.getElementById('opt-hm-height'),
  valHmHeight: document.getElementById('val-hm-height'),
  hmOpacity: document.getElementById('opt-hm-opacity'),
  valHmOpacity: document.getElementById('val-hm-opacity'),
  markerDensity: document.getElementById('opt-marker-density'),
  valMarkerDensity: document.getElementById('val-marker-density'),
  radarBtn: document.getElementById('opt-radar-btn'),
  quickTsBtn: document.getElementById('opt-quick-ts-btn'),
  hypeSound: document.getElementById('opt-hype-sound'),
  hypeVolume: document.getElementById('opt-hype-volume'),
  valHypeVolume: document.getElementById('val-hype-volume'),
  hypeThreshold: document.getElementById('opt-hype-threshold'),
  btnTestSound: document.getElementById('btn-test-sound'),
  // Shortcuts & Backup
  shortcutInputs: Array.from(document.querySelectorAll('.shortcut-input')),
  enabled: document.getElementById('opt-enabled'),
  debug: document.getElementById('opt-debug'),
  language: document.getElementById('opt-language'),
  btnExportJson: document.getElementById('btn-export-json'),
  btnImportJson: document.getElementById('btn-import-json'),
  fileImportJson: document.getElementById('file-import-json'),
  importStatus: document.getElementById('import-status'),
  btnResetDefaults: document.getElementById('btn-reset-defaults'),
  // Live Preview
  btnReplayAnim: document.getElementById('btn-replay-anim'),
  mockStage: document.getElementById('mock-stage'),
  mockBubble: document.getElementById('mock-bubble'),
  mockAvatar: document.getElementById('mock-avatar'),
  mockTs: document.getElementById('mock-ts'),
  mockAuthor: document.getElementById('mock-author'),
  mockBadges: document.getElementById('mock-badges'),
  mockPinned: document.getElementById('mock-pinned'),
  mockHeart: document.getElementById('mock-heart'),
  mockLikes: document.getElementById('mock-likes'),
  mockText: document.getElementById('mock-text'),
  mockTimeline: document.getElementById('mock-timeline'),
  mockHmSvg: document.getElementById('mock-hm-svg'),
  mockHmArea: document.getElementById('mock-hm-area')
};

let currentSettings = null;
let toastTimer = null;
let saveDebounceTimer = null;

/**
 * Converts #rgb, #rrggbb, or rgb(a) string into #rrggbb hex for <input type="color">.
 */
function colorToHex(color, fallback = '#ffffff') {
  if (typeof color !== 'string') return fallback;
  const c = color.trim();
  if (/^#[0-9a-f]{6}$/i.test(c)) return c;
  const m3 = c.match(/^#([0-9a-f]{3})$/i);
  if (m3) {
    return `#${m3[1].split('').map((x) => x + x).join('')}`;
  }
  const rgba = c.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgba) {
    const toHex = (n) => Math.min(255, Math.max(0, Number(n))).toString(16).padStart(2, '0');
    return `#${toHex(rgba[1])}${toHex(rgba[2])}${toHex(rgba[3])}`;
  }
  return fallback;
}

function toRgba(hex, opacity) {
  const alpha = Math.min(1, Math.max(0, Number(opacity) ?? 0.72));
  const clean = colorToHex(hex, '#0f121d');
  const num = parseInt(clean.slice(1), 16);
  return `rgba(${(num >> 16) & 255}, ${(num >> 8) & 255}, ${num & 255}, ${alpha})`;
}

function detectFontKey(fontFamilyStr) {
  const s = String(fontFamilyStr || '').toLowerCase();
  if (s.includes('mono') || s.includes('consolas')) return 'mono';
  if (s.includes('georgia') || s.includes('serif')) return 'serif';
  if (s.includes('comic') || s.includes('cursive')) return 'fun';
  if (s.includes('inter') || s.includes('youtube sans')) return 'sans';
  return 'system';
}

function showSavedNotice() {
  els.savedToast.textContent = t('savedNotice', {}, currentSettings?.language || 'pt-BR');
  els.savedToast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.savedToast.hidden = true;
  }, 1600);
}

async function applyAndSave(partial) {
  currentSettings = await saveSettings(partial);
  updateLivePreview(currentSettings);
  showSavedNotice();
}

function debouncedSave(partial) {
  // Update in-memory preview instantaneously before storage write completes.
  currentSettings = mergeWithDefaults({ ...currentSettings, ...partial });
  updateLivePreview(currentSettings);
  clearTimeout(saveDebounceTimer);
  saveDebounceTimer = setTimeout(() => {
    applyAndSave(partial);
  }, 110);
}

function applyLabels(lang) {
  els.subtitle.textContent = t('optionsSubtitle', {}, lang);
  for (const el of document.querySelectorAll('[data-i18n]')) {
    const key = el.getAttribute('data-i18n');
    if (key) el.textContent = t(key, {}, lang);
  }
  for (const el of document.querySelectorAll('[data-i18n-placeholder]')) {
    const key = el.getAttribute('data-i18n-placeholder');
    if (key) el.placeholder = t(key, {}, lang);
  }
}

function renderTagList(container, items, onRemove) {
  while (container.firstChild) {
    container.removeChild(container.firstChild);
  }
  for (const tag of items) {
    const chip = document.createElement('span');
    chip.className = 'tag-chip';

    const label = document.createElement('span');
    label.textContent = tag;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = '×';
    btn.addEventListener('click', () => onRemove(tag));

    chip.appendChild(label);
    chip.appendChild(btn);
    container.appendChild(chip);
  }
}

function renderMutedChannels(channels, lang) {
  while (els.mutedChannelsList.firstChild) {
    els.mutedChannelsList.removeChild(els.mutedChannelsList.firstChild);
  }

  if (!channels || channels.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'hint';
    empty.textContent = t('mutedChannelsEmpty', {}, lang);
    els.mutedChannelsList.appendChild(empty);
    return;
  }

  for (const ch of channels) {
    const li = document.createElement('li');
    li.className = 'muted-item';

    const name = document.createElement('span');
    name.textContent = ch;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-mini';
    btn.textContent = t('removeBtn', {}, lang);
    btn.addEventListener('click', async () => {
      const next = (currentSettings.blockedChannels || []).filter((x) => x !== ch);
      await applyAndSave({ blockedChannels: next });
      renderMutedChannels(next, currentSettings.language);
    });

    li.appendChild(name);
    li.appendChild(btn);
    els.mutedChannelsList.appendChild(li);
  }
}

function populateAllControls(s) {
  els.langPt.classList.toggle('active', s.language === 'pt-BR');
  els.langEn.classList.toggle('active', s.language === 'en');

  // Tab 1
  els.badgeCustomTheme.hidden = s.themePreset !== 'custom';
  for (const tile of els.themeTiles) {
    tile.classList.toggle('active', tile.dataset.theme === s.themePreset);
  }
  els.bgColor.value = colorToHex(s.bgColor, '#0f121d');
  els.textColor.value = colorToHex(s.textColor, '#f8fafc');
  els.accentColor.value = colorToHex(s.accentColor, '#ff3b5c');
  els.borderColor.value = colorToHex(s.borderColor, '#ffffff');

  const opPct = Math.round((Number(s.bgOpacity) ?? 0.72) * 100);
  els.bgOpacity.value = String(opPct);
  els.valBgOpacity.textContent = `${opPct}%`;

  els.backdropBlur.value = String(s.backdropBlur ?? 14);
  els.valBackdropBlur.textContent = `${els.backdropBlur.value}px`;

  els.borderWidth.value = String(s.borderWidth ?? 1);
  els.valBorderWidth.textContent = `${els.borderWidth.value}px`;

  els.borderRadius.value = String(s.borderRadius ?? 14);
  els.valBorderRadius.textContent = `${els.borderRadius.value}px`;

  const shPct = Math.round((Number(s.shadowIntensity) ?? 0.45) * 100);
  els.shadowIntensity.value = String(shPct);
  els.valShadowIntensity.textContent = `${shPct}%`;

  els.fontFamily.value = detectFontKey(s.fontFamily);
  els.fontSize.value = String(s.fontSize ?? 13);
  els.valFontSize.textContent = `${els.fontSize.value}px`;

  els.maxWidth.value = String(s.maxWidth ?? 360);
  els.valMaxWidth.textContent = `${els.maxWidth.value}px`;

  els.maxLines.value = String(s.maxLines ?? 4);
  els.valMaxLines.textContent = String(els.maxLines.value);

  els.showAvatar.checked = Boolean(s.showAvatar);
  els.showAuthor.checked = Boolean(s.showAuthor);
  els.showLikes.checked = Boolean(s.showLikes);
  els.showTs.checked = Boolean(s.showTimestampBadge);
  els.showHeart.checked = Boolean(s.showCreatorHeart);
  els.showPinned.checked = Boolean(s.showPinnedBadge);

  els.animType.value = s.animationType || 'slide-up';
  els.animSpeed.value = String(s.animationSpeedMs ?? 240);
  els.valAnimSpeed.textContent = `${els.animSpeed.value}ms`;

  // Tab 2
  els.displayMode.value = s.displayMode || 'stack';
  const isCustomPos = s.positionPreset === 'custom';
  els.customPosNote.hidden = !isCustomPos;
  els.resetPosBtn.hidden = !isCustomPos;
  for (const dot of els.posDots) {
    dot.classList.toggle('active', !isCustomPos && dot.dataset.pos === s.positionPreset);
  }
  els.baseDuration.value = String(s.baseDurationSec ?? 5.5);
  els.valBaseDuration.textContent = `${els.baseDuration.value}s`;
  els.dynamicReading.checked = Boolean(s.dynamicReadingTime);
  els.wps.value = String(s.wordsPerSecond ?? 3.2);
  els.valWps.textContent = String(els.wps.value);
  els.timeOffset.value = String(s.timeOffsetSec ?? 0);
  els.valTimeOffset.textContent = `${els.timeOffset.value}s`;
  els.maxSimultaneous.value = String(s.maxSimultaneous ?? 3);
  els.valMaxSimultaneous.textContent = String(els.maxSimultaneous.value);
  els.priority.value = s.priorityMode || 'top-likes';
  els.hoverFreeze.checked = Boolean(s.hoverToFreeze);
  els.hideControls.checked = Boolean(s.hideOnControlsHover);
  els.hidePause.checked = Boolean(s.hideOnPause);
  els.hideAds.checked = Boolean(s.hideDuringAds);
  els.clickAction.value = s.clickAction || 'scroll-to-comment';

  // Tab 3
  els.limit.value = String(s.maxCommentsToFetch ?? 400);
  els.sort.value = s.sortOrder || 'top';
  els.replies.checked = Boolean(s.includeReplies);
  els.minLikes.value = String(s.minLikes ?? 0);
  els.minLen.value = String(s.minTextLength ?? 2);
  els.maxLen.value = String(s.maxTextLength ?? 500);
  const topVal = Number(s.topCommentsLimit) || 0;
  els.topLimit.value = String(topVal);
  for (const btn of els.topPresets) {
    btn.classList.toggle('active', Number(btn.dataset.top) === topVal);
  }
  els.alwaysCreator.checked = s.alwaysIncludeCreatorAndPinned !== false;
  els.applyTopHm.checked = Boolean(s.applyTopLimitToHeatmapAndRadar);
  els.cooldownSec.value = String(s.minOverlayCooldownSec ?? 0);
  els.valCooldownSec.textContent = `${els.cooldownSec.value}s`;
  els.filterEmpty.checked = s.filterEmptyTimestamps !== false;
  els.minChars.value = String(s.minCommentChars ?? 3);
  els.valMinChars.textContent = String(els.minChars.value);
  els.filterBookmarks.checked = s.filterBookmarkComments !== false;
  els.stripLeadingTs.checked = s.stripLeadingTimestamp !== false;
  els.spoilerBlur.checked = Boolean(s.spoilerBlurEnabled);

  renderTagList(els.spoilerTagsList, s.spoilerKeywords || [], async (tag) => {
    const next = (currentSettings.spoilerKeywords || []).filter((x) => x !== tag);
    await applyAndSave({ spoilerKeywords: next });
    populateAllControls(currentSettings);
  });
  renderMutedChannels(s.blockedChannels || [], s.language);

  // Tab 4
  els.hmEnabled.checked = Boolean(s.heatmapEnabled);
  els.hideYtHeatmap.checked = Boolean(s.hideYoutubeHeatmap);
  els.timelineStyle.value = s.timelineStyle || 'full';
  els.ultraClean.checked = Boolean(s.timelineUltraClean);
  els.hmTooltip.checked = s.heatmapTooltipEnabled !== false;
  els.hmColor.value = colorToHex(s.heatmapColor || s.accentColor, '#ff3b5c');
  els.hmHeight.value = String(s.heatmapHeightPx ?? 24);
  els.valHmHeight.textContent = `${els.hmHeight.value}px`;
  els.hmOpacity.value = String(s.heatmapOpacity ?? 55);
  els.valHmOpacity.textContent = `${els.hmOpacity.value}%`;
  els.markerDensity.value = String(s.markerDensity ?? 3);
  els.valMarkerDensity.textContent = `${els.markerDensity.value}/5`;
  els.radarBtn.checked = Boolean(s.radarButtonEnabled);
  els.quickTsBtn.checked = Boolean(s.quickTimestampBtnEnabled);
  els.hypeSound.checked = Boolean(s.hypeSoundEnabled);
  const volPct = Math.round((Number(s.hypeSoundVolume) ?? 0.35) * 100);
  els.hypeVolume.value = String(volPct);
  els.valHypeVolume.textContent = `${volPct}%`;
  els.hypeThreshold.value = String(s.hypeLikeThreshold ?? 50);

  // Tab 5
  for (const input of els.shortcutInputs) {
    const scKey = input.dataset.sc;
    input.value = s.shortcuts?.[scKey] || '';
  }
  els.enabled.checked = Boolean(s.enabled);
  els.debug.checked = Boolean(s.debugMode);
  els.language.value = s.language || 'pt-BR';
}

function updateLivePreview(s) {
  const b = els.mockBubble;
  b.style.background = toRgba(s.bgColor, s.bgOpacity);
  b.style.backdropFilter = `blur(${Number(s.backdropBlur) || 0}px)`;
  b.style.webkitBackdropFilter = `blur(${Number(s.backdropBlur) || 0}px)`;
  b.style.color = s.textColor || '#f8fafc';
  b.style.border = `${Number(s.borderWidth) ?? 1}px solid ${s.borderColor || 'rgba(255,255,255,0.16)'}`;
  b.style.borderRadius = `${Number(s.borderRadius) ?? 14}px`;
  b.style.boxShadow = `0 8px 24px rgba(0, 0, 0, ${Number(s.shadowIntensity) ?? 0.45})`;
  b.style.fontFamily = s.fontFamily || 'system-ui, sans-serif';
  b.style.fontSize = `${Number(s.fontSize) || 13}px`;
  b.style.maxWidth = `${Math.min(340, Number(s.maxWidth) || 340)}px`;

  b.classList.toggle('mode-pill', s.displayMode === 'pill');
  b.classList.toggle('mode-spotlight', s.displayMode === 'spotlight');

  els.mockAvatar.hidden = !s.showAvatar;
  els.mockAvatar.style.background = s.accentColor || '#ff3b5c';
  els.mockTs.hidden = !s.showTimestampBadge;
  els.mockTs.style.background = s.accentColor || '#ff3b5c';
  els.mockAuthor.hidden = !s.showAuthor;
  els.mockPinned.hidden = !s.showPinnedBadge;
  els.mockHeart.hidden = !s.showCreatorHeart;
  els.mockLikes.hidden = !s.showLikes;

  els.mockText.style.webkitLineClamp = String(Number(s.maxLines) || 4);
  els.mockText.classList.toggle('blurred', Boolean(s.spoilerBlurEnabled));
  const basePreview =
    s.language === 'en'
      ? 'This podcast moment was insane! The turning point at 1:23:45 changed the whole episode.'
      : 'Esse momento do podcast foi absurdo! A virada na conversa aos 1:23:45 mudou tudo no episódio inteiro.';
  els.mockText.textContent =
    s.stripLeadingTimestamp !== false ? basePreview : `01:23:45 - ${basePreview}`;

  // Position mock stage alignment based on positionPreset
  const st = els.mockStage.style;
  const preset = s.displayMode === 'spotlight' ? 'bottom-center' : s.positionPreset || 'bottom-left';
  st.justifyContent = preset.startsWith('top') ? 'flex-start' : preset.startsWith('middle') ? 'center' : 'flex-end';
  st.alignItems = preset.endsWith('left') ? 'flex-start' : preset.endsWith('right') ? 'flex-end' : 'center';

  // Mini timeline heatmap preview
  const hmColor = s.heatmapColor || s.accentColor || '#ff3b5c';
  const showHm = s.heatmapEnabled && s.timelineStyle !== 'disabled';
  els.mockHmSvg.style.display = showHm && s.timelineStyle !== 'markers-only' ? 'block' : 'none';
  els.mockHmSvg.style.height = `${Math.round((Number(s.heatmapHeightPx) || 24) * 0.75)}px`;
  els.mockHmArea.setAttribute('fill', hmColor);
  els.mockHmArea.setAttribute('fill-opacity', String((Number(s.heatmapOpacity) || 55) / 100));
}

function playPreviewAnimation() {
  const s = currentSettings;
  if (!s || s.animationType === 'none') return;
  const speed = Number(s.animationSpeedMs) || 240;

  let keyframes = [{ opacity: 0 }, { opacity: 1 }];
  if (s.animationType === 'slide-up') {
    keyframes = [{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'translateY(0)' }];
  } else if (s.animationType === 'slide-side') {
    keyframes = [{ opacity: 0, transform: 'translateX(18px)' }, { opacity: 1, transform: 'translateX(0)' }];
  } else if (s.animationType === 'pop') {
    keyframes = [{ opacity: 0, transform: 'scale(0.88)' }, { opacity: 1, transform: 'scale(1)' }];
  }

  els.mockBubble.animate(keyframes, { duration: speed, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
}

function playTestHypeSound() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const vol = Math.min(1, Math.max(0.05, Number(currentSettings?.hypeSoundVolume) || 0.35)) * 0.25;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(523.25, now);
    osc.frequency.exponentialRampToValueAtTime(783.99, now + 0.09);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(vol, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.2);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.22);
    setTimeout(() => ctx.close().catch(() => {}), 350);
  } catch {
    // Ignore audio context errors.
  }
}

function formatKeyEventToShortcut(ev) {
  const mods = [];
  if (ev.ctrlKey) mods.push('Ctrl');
  if (ev.altKey) mods.push('Alt');
  if (ev.shiftKey) mods.push('Shift');
  if (ev.metaKey) mods.push('Meta');

  const key = ev.key;
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(key)) return null;
  if (mods.length === 0) return null; // Require modifier key so single letters don't hijack typing

  const normalizedKey = key.length === 1 ? key.toUpperCase() : key;
  return [...mods, normalizedKey].join('+');
}

function bindTabs() {
  for (const tab of els.navTabs) {
    tab.addEventListener('click', () => {
      const target = tab.dataset.tab;
      for (const tBtn of els.navTabs) tBtn.classList.toggle('active', tBtn.dataset.tab === target);
      for (const panel of els.tabPanels) panel.classList.toggle('active', panel.dataset.panel === target);
    });
  }
}

function bindEvents() {
  // Language switchers
  const setLang = async (lang) => {
    await applyAndSave({ language: lang });
    applyLabels(lang);
    populateAllControls(currentSettings);
  };
  els.langPt.addEventListener('click', () => setLang('pt-BR'));
  els.langEn.addEventListener('click', () => setLang('en'));
  els.language.addEventListener('change', () => setLang(els.language.value));

  // Theme presets
  for (const tile of els.themeTiles) {
    tile.addEventListener('click', async () => {
      const preset = tile.dataset.theme;
      if (!THEME_PRESETS[preset]) return;
      await applyAndSave({ themePreset: preset });
      populateAllControls(currentSettings);
    });
  }

  // Custom colors & glass sliders -> switch themePreset to 'custom'
  const bindColor = (input, key) => {
    input.addEventListener('input', () => {
      debouncedSave({ themePreset: 'custom', [key]: input.value });
      els.badgeCustomTheme.hidden = false;
      for (const tile of els.themeTiles) tile.classList.remove('active');
    });
  };
  bindColor(els.bgColor, 'bgColor');
  bindColor(els.textColor, 'textColor');
  bindColor(els.accentColor, 'accentColor');
  bindColor(els.borderColor, 'borderColor');

  const bindCustomRange = (input, valEl, key, transform, unit) => {
    input.addEventListener('input', () => {
      valEl.textContent = `${input.value}${unit}`;
      debouncedSave({ themePreset: 'custom', [key]: transform(Number(input.value)) });
      els.badgeCustomTheme.hidden = false;
      for (const tile of els.themeTiles) tile.classList.remove('active');
    });
  };
  bindCustomRange(els.bgOpacity, els.valBgOpacity, 'bgOpacity', (v) => v / 100, '%');
  bindCustomRange(els.backdropBlur, els.valBackdropBlur, 'backdropBlur', (v) => v, 'px');
  bindCustomRange(els.borderWidth, els.valBorderWidth, 'borderWidth', (v) => v, 'px');
  bindCustomRange(els.borderRadius, els.valBorderRadius, 'borderRadius', (v) => v, 'px');
  bindCustomRange(els.shadowIntensity, els.valShadowIntensity, 'shadowIntensity', (v) => v / 100, '%');

  els.fontFamily.addEventListener('change', async () => {
    const family = FONT_PRESETS[els.fontFamily.value] || FONT_PRESETS.system;
    await applyAndSave({ themePreset: 'custom', fontFamily: family });
    populateAllControls(currentSettings);
  });

  const bindSimpleRange = (input, valEl, key, transform, unit) => {
    input.addEventListener('input', () => {
      valEl.textContent = `${input.value}${unit}`;
      debouncedSave({ [key]: transform(Number(input.value)) });
    });
  };
  bindSimpleRange(els.fontSize, els.valFontSize, 'fontSize', (v) => v, 'px');
  bindSimpleRange(els.maxWidth, els.valMaxWidth, 'maxWidth', (v) => v, 'px');
  bindSimpleRange(els.maxLines, els.valMaxLines, 'maxLines', (v) => v, '');
  bindSimpleRange(els.animSpeed, els.valAnimSpeed, 'animationSpeedMs', (v) => v, 'ms');

  const bindCheck = (input, key) => {
    input.addEventListener('change', () => applyAndSave({ [key]: input.checked }));
  };
  bindCheck(els.showAvatar, 'showAvatar');
  bindCheck(els.showAuthor, 'showAuthor');
  bindCheck(els.showLikes, 'showLikes');
  bindCheck(els.showTs, 'showTimestampBadge');
  bindCheck(els.showHeart, 'showCreatorHeart');
  bindCheck(els.showPinned, 'showPinnedBadge');

  els.animType.addEventListener('change', async () => {
    await applyAndSave({ animationType: els.animType.value });
    playPreviewAnimation();
  });
  els.btnReplayAnim.addEventListener('click', playPreviewAnimation);

  // Tab 2: Behavior
  els.displayMode.addEventListener('change', () => applyAndSave({ displayMode: els.displayMode.value }));
  for (const dot of els.posDots) {
    dot.addEventListener('click', async () => {
      await applyAndSave({ positionPreset: dot.dataset.pos });
      populateAllControls(currentSettings);
    });
  }
  els.resetPosBtn.addEventListener('click', async () => {
    await applyAndSave({ positionPreset: 'bottom-left' });
    populateAllControls(currentSettings);
  });

  bindSimpleRange(els.baseDuration, els.valBaseDuration, 'baseDurationSec', (v) => v, 's');
  bindCheck(els.dynamicReading, 'dynamicReadingTime');
  bindSimpleRange(els.wps, els.valWps, 'wordsPerSecond', (v) => v, '');
  bindSimpleRange(els.timeOffset, els.valTimeOffset, 'timeOffsetSec', (v) => v, 's');
  bindSimpleRange(els.maxSimultaneous, els.valMaxSimultaneous, 'maxSimultaneous', (v) => v, '');
  els.priority.addEventListener('change', () => applyAndSave({ priorityMode: els.priority.value }));
  bindCheck(els.hoverFreeze, 'hoverToFreeze');
  bindCheck(els.hideControls, 'hideOnControlsHover');
  bindCheck(els.hidePause, 'hideOnPause');
  bindCheck(els.hideAds, 'hideDuringAds');
  els.clickAction.addEventListener('change', () => applyAndSave({ clickAction: els.clickAction.value }));

  // Tab 3: Filters & Anti-Spoiler
  els.limit.addEventListener('change', () => {
    const val = Number.parseInt(els.limit.value, 10);
    applyAndSave({ maxCommentsToFetch: Number.isFinite(val) ? val : 400 });
  });
  els.sort.addEventListener('change', () => applyAndSave({ sortOrder: els.sort.value === 'newest' ? 'newest' : 'top' }));
  bindCheck(els.replies, 'includeReplies');
  els.minLikes.addEventListener('change', () => applyAndSave({ minLikes: Math.max(0, Number(els.minLikes.value) || 0) }));
  els.minLen.addEventListener('change', () => applyAndSave({ minTextLength: Math.max(0, Number(els.minLen.value) || 0) }));
  els.maxLen.addEventListener('change', () => applyAndSave({ maxTextLength: Math.max(0, Number(els.maxLen.value) || 0) }));

  for (const btn of els.topPresets) {
    btn.addEventListener('click', async () => {
      const val = Number.parseInt(btn.dataset.top || '0', 10);
      await applyAndSave({ topCommentsLimit: val });
      populateAllControls(currentSettings);
    });
  }
  els.topLimit.addEventListener('input', () => {
    const val = Math.max(0, Number.parseInt(els.topLimit.value, 10) || 0);
    for (const btn of els.topPresets) {
      btn.classList.toggle('active', Number(btn.dataset.top) === val);
    }
    debouncedSave({ topCommentsLimit: val });
  });
  bindCheck(els.alwaysCreator, 'alwaysIncludeCreatorAndPinned');
  bindCheck(els.applyTopHm, 'applyTopLimitToHeatmapAndRadar');
  bindSimpleRange(els.cooldownSec, els.valCooldownSec, 'minOverlayCooldownSec', (v) => v, 's');
  bindCheck(els.filterEmpty, 'filterEmptyTimestamps');
  bindSimpleRange(els.minChars, els.valMinChars, 'minCommentChars', (v) => v, '');
  bindCheck(els.filterBookmarks, 'filterBookmarkComments');
  bindCheck(els.stripLeadingTs, 'stripLeadingTimestamp');
  bindCheck(els.spoilerBlur, 'spoilerBlurEnabled');

  const addSpoilerTag = async () => {
    const raw = els.inputSpoilerTag.value.trim();
    if (!raw) return;
    const parts = raw.split(',').map((p) => p.trim()).filter(Boolean);
    const existing = new Set(currentSettings.spoilerKeywords || []);
    for (const p of parts) existing.add(p);
    els.inputSpoilerTag.value = '';
    await applyAndSave({ spoilerKeywords: Array.from(existing) });
    populateAllControls(currentSettings);
  };
  els.btnAddSpoiler.addEventListener('click', addSpoilerTag);
  els.inputSpoilerTag.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      addSpoilerTag();
    }
  });

  const addMutedChannel = async () => {
    const name = els.inputMutedChannel.value.trim();
    if (!name) return;
    const list = Array.isArray(currentSettings.blockedChannels) ? [...currentSettings.blockedChannels] : [];
    if (!list.some((c) => c.toLowerCase() === name.toLowerCase())) {
      list.push(name);
    }
    els.inputMutedChannel.value = '';
    await applyAndSave({ blockedChannels: list });
    populateAllControls(currentSettings);
  };
  els.btnAddChannel.addEventListener('click', addMutedChannel);
  els.inputMutedChannel.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      addMutedChannel();
    }
  });

  // Tab 4: Extras & Heatmap
  bindCheck(els.hmEnabled, 'heatmapEnabled');
  bindCheck(els.hideYtHeatmap, 'hideYoutubeHeatmap');
  els.timelineStyle.addEventListener('change', () => {
    const style = els.timelineStyle.value;
    applyAndSave({ timelineStyle: style, heatmapEnabled: style !== 'disabled' });
  });
  bindCheck(els.ultraClean, 'timelineUltraClean');
  bindCheck(els.hmTooltip, 'heatmapTooltipEnabled');
  els.hmColor.addEventListener('input', () => debouncedSave({ heatmapColor: els.hmColor.value }));
  bindSimpleRange(els.hmHeight, els.valHmHeight, 'heatmapHeightPx', (v) => v, 'px');
  bindSimpleRange(els.hmOpacity, els.valHmOpacity, 'heatmapOpacity', (v) => v, '%');
  bindSimpleRange(els.markerDensity, els.valMarkerDensity, 'markerDensity', (v) => v, '/5');
  bindCheck(els.radarBtn, 'radarButtonEnabled');
  bindCheck(els.quickTsBtn, 'quickTimestampBtnEnabled');
  bindCheck(els.hypeSound, 'hypeSoundEnabled');
  bindSimpleRange(els.hypeVolume, els.valHypeVolume, 'hypeSoundVolume', (v) => v / 100, '%');
  els.hypeThreshold.addEventListener('change', () => applyAndSave({ hypeLikeThreshold: Math.max(1, Number(els.hypeThreshold.value) || 50) }));
  els.btnTestSound.addEventListener('click', playTestHypeSound);

  // Tab 5: Shortcuts Recorder & Backup
  for (const input of els.shortcutInputs) {
    input.addEventListener('focus', () => {
      input.classList.add('recording');
      input.dataset.prev = input.value;
      input.value = t('shortcutPressPrompt', {}, currentSettings.language);
    });
    input.addEventListener('blur', () => {
      input.classList.remove('recording');
      if (input.dataset.prev !== undefined) {
        input.value = currentSettings.shortcuts?.[input.dataset.sc] || input.dataset.prev;
      }
    });
    input.addEventListener('keydown', async (ev) => {
      ev.preventDefault();
      if (ev.key === 'Escape') {
        input.blur();
        return;
      }
      const combo = formatKeyEventToShortcut(ev);
      if (!combo) return;
      const scKey = input.dataset.sc;
      await applyAndSave({ shortcuts: { [scKey]: combo } });
      input.dataset.prev = combo;
      input.value = combo;
      input.blur();
    });
  }

  bindCheck(els.enabled, 'enabled');
  bindCheck(els.debug, 'debugMode');

  els.btnExportJson.addEventListener('click', () => {
    const json = JSON.stringify(currentSettings, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `chronochat-settings-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  els.btnImportJson.addEventListener('click', () => {
    els.fileImportJson.value = '';
    els.fileImportJson.click();
  });

  els.fileImportJson.addEventListener('change', async () => {
    const file = els.fileImportJson.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Invalid JSON object');
      }
      const normalized = mergeWithDefaults(parsed);
      currentSettings = await saveSettings(normalized);
      applyLabels(currentSettings.language);
      populateAllControls(currentSettings);
      updateLivePreview(currentSettings);

      els.importStatus.hidden = false;
      els.importStatus.textContent = t('importSuccessNotice', {}, currentSettings.language);
      showSavedNotice();
    } catch {
      els.importStatus.hidden = false;
      els.importStatus.textContent = t('importErrorNotice', {}, currentSettings.language);
    }
  });

  els.btnResetDefaults.addEventListener('click', async () => {
    const confirmed = window.confirm(t('resetConfirmPrompt', {}, currentSettings.language));
    if (!confirmed) return;
    currentSettings = await resetSettings();
    applyLabels(currentSettings.language);
    populateAllControls(currentSettings);
    updateLivePreview(currentSettings);
    showSavedNotice();
  });
}

async function init() {
  currentSettings = await getSettings();
  bindTabs();
  applyLabels(currentSettings.language);
  populateAllControls(currentSettings);
  updateLivePreview(currentSettings);
  bindEvents();
}

init();
