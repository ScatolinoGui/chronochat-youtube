# Privacy Policy for ChronoChat for YouTube

Effective date: December 10, 2026  
Applies to: **ChronoChat for YouTube** (version 2.0.0 and later)

ChronoChat for YouTube is an open source browser extension built to run locally inside your browser. This policy explains what data the extension handles, where it is stored, and how you can remove it at any time.

---

## 1. Data Collection and Third-Party Sharing

ChronoChat for YouTube does **not** collect, sell, rent, track, or transmit:

- Personally identifiable information (name, email, account ID, or IP address)
- Browsing history or activity outside YouTube watch pages
- Cookies, authentication tokens, or session credentials to any external or third-party server
- Telemetry, analytics, crash reports, or advertising identifiers

There are no developer-operated backend servers, remote CDNs, or third-party analytics SDKs in this extension.

---

## 2. Local Data Storage

All extension state stays on your device (or inside your browser's own sync storage if enabled by your browser account):

- **User Preferences (`chrome.storage.sync` / `chrome.storage.local` and `browser.storage`):** Stores your display mode, theme colors, typography, shortcuts, muted channel names, spoiler keywords, and filter settings so your preferences persist across sessions.
- **Temporary Comment Cache (`IndexedDB` on `https://www.youtube.com`):** Stores public YouTube video comments and parsed timestamps locally for up to **24 hours** (capped at 25 recent videos) to prevent redundant requests when reloading a video.

All comment parsing, heatmap calculations, peak summaries, timeline cut exports (Chapters, EDL, XML, CSV), Pix QR code rendering, and Canvas screenshot generation happen locally inside your browser.

---

## 3. Network Communication (Same-Origin Only)

In version 2.0.0, all network requests initiated by the extension happen exclusively **same-origin with `https://www.youtube.com`**:

- **Reading public comments (`/youtubei/v1/next`):** Fetches public video comments to extract timestamps and synchronize them with video playback.
- **User-triggered comment actions (`/youtubei/v1/comment/perform_comment_action`):** Only runs when you explicitly click the Like button inside ChronoChat, using your active YouTube session directly with `https://www.youtube.com` so the action is processed natively by YouTube.

No requests are made to external APIs or third-party domains.

---

## 4. Permissions Explained

- **`storage`:** Used solely to save and synchronize your local extension settings.
- **Host access (`https://www.youtube.com/*`):** Required solely to inject the ChronoChat player overlay, timeline heatmap, Radar drawer, and quick timestamp button on YouTube pages.

---

## 5. How to Delete Local Data

You can remove all locally stored ChronoChat data at any time:

- **Clear comment cache:** Open **Options > Shortcuts and backup** (`Atalhos e backup`) and click **Clear cache** (`Limpar cache`) while a YouTube tab is open.
- **Reset settings:** Open **Options > Shortcuts and backup** and click **Reset to factory defaults**.
- **Remove everything:** Uninstalling the extension from your browser immediately removes all stored extension settings. Clearing site data for `youtube.com` removes the IndexedDB comment cache.

---

## 6. Contact

If you have questions, privacy concerns, or security reports, please open an issue on the public repository:

- **GitHub Issues:** https://github.com/ScatolinoGui/chronochat-youtube/issues

---

## Resumo em Português (PT-BR)

O **ChronoChat for YouTube** funciona localmente no navegador e não envia dados para servidores externos.

- **Sem coleta de dados externos:** a extensão não coleta, vende nem transmite dados pessoais, histórico de navegação ou cookies para terceiros, e não usa telemetria ou rastreamento.
- **Armazenamento local:** suas preferências ficam salvas em `storage.sync` / `storage.local` do navegador, e comentários públicos do YouTube ficam em cache temporário por até **24 horas** no `IndexedDB` local.
- **Comunicação apenas same-origin:** toda comunicação de rede na v2.0.0 ocorre diretamente com `https://www.youtube.com` para ler comentários públicos e executar ações disparadas explicitamente pelo usuário (como curtir um comentário).
- **Como apagar os dados:** clique em **Limpar cache** na aba **Atalhos e backup** das opções, restaure os padrões ou desinstale a extensão.
- **Contato:** dúvidas ou relatos podem ser enviados em https://github.com/ScatolinoGui/chronochat-youtube/issues.
