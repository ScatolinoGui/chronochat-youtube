# AGENTS.md: ChronoChat for YouTube

Este documento define o plano técnico, a arquitetura obrigatória e as regras de engenharia que devem ser seguidas em todas as etapas de desenvolvimento da extensão open source **ChronoChat for YouTube** (compatível com navegadores Chromium: Chrome, Brave, Edge, Opera, e Mozilla Firefox 140+).

---

## 1. Visão Geral do Produto

**ChronoChat for YouTube** sincroniza comentários com timestamps do YouTube ao tempo real de reprodução (`video.currentTime`), transformando vídeos sob demanda (especialmente podcasts, lives gravadas, aulas e vídeos longos de 5+ horas) em uma experiência interativa de chat cronológico, com mapa de calor na linha do tempo e busca instantânea.

---

## 2. Regras Obrigatórias de Arquitetura

### 2.1. Stack e Zero Build Step
- **Manifest V3** (`manifest_version: 3`).
- **HTML5, CSS3 e JavaScript puro (ES6+)**.
- **PROIBIDO** qualquer bundler, transpilador ou gerenciador de pacotes em tempo de build (`webpack`, `vite`, `rollup`, `esbuild`, `typescript`, `node_modules`, `package.json` de build).
- A extensão deve funcionar imediatamente ao ser carregada via **Load Unpacked** (`chrome://extensions`), facilitando auditoria de segurança e contribuições open source.
- **Carregamento de módulos ES6+ no Content Script:**
  - Como content scripts declarados no `manifest.json` não carregam diretamente com `type="module"` de forma uniforme sem adaptadores, `src/content/main.js` será o entrypoint leve que importa dinamicamente os módulos ES6 via `import(chrome.runtime.getURL(...))` (com os módulos em `src/shared/` e `src/content/` declarados em `web_accessible_resources` apenas para `*://*.youtube.com/*`).
  - `src/popup/popup.html` e `src/options/options.html` devem carregar seus scripts com `<script type="module">`.

### 2.2. Isolamento Total de UI (Shadow DOM)
- Todo elemento de UI injetado sobre o player do YouTube (`.html5-video-player`) **DEVE** residir dentro de um container raiz isolado (`#chronochat-root`) com **Shadow DOM** (`attachShadow({ mode: 'open' })` ou `'closed'`, preferencialmente `'open'` para facilitar inspeção/acessibilidade e contribuição open source, mantendo isolamento completo de estilos).
- O CSS dentro do Shadow DOM deve iniciar com reset defensivo no `:host` (`all: initial; font-family: ...`) e usar variáveis CSS próprias (`--cc-*`), garantindo que o CSS do YouTube nunca quebre a extensão e que a extensão nunca altere estilos nativos do YouTube.
- **Interação com o Player:**
  - O container overlay deve ter `pointer-events: none` por padrão para não bloquear cliques/atalhos do player, ativando `pointer-events: auto` apenas nos elementos interativos visíveis (cards, pill, botões, drawer).
  - Suporte nativo a modo normal, modo teatro e **tela cheia (`fullscreenchange`)** garantindo que `#chronochat-root` permaneça montado dentro de `.html5-video-player`.
- Elementos auxiliares fora do player (como o botão `+ Tempo` na caixa de comentários nativa) também devem usar Shadow DOM ou classes estritamente prefixadas (`chronochat-*`) sem regras CSS globais.

### 2.3. Coleta de Comentários Sem API Key (First-Party InnerTube)
- **Proibido** exigir chave da YouTube Data API v3 ou fazer chamadas para servidores externos de terceiros.
- Utilizar exclusivamente o endpoint interno first-party do YouTube (`/youtubei/v1/next`) no contexto da origem `https://www.youtube.com`, garantindo compatibilidade com vídeos de 5+ horas e navegadores com bloqueadores como **Brave Shields**.
- **Comunicação com MAIN World (`src/content/page-bridge.js`):**
  - Content scripts rodam em `ISOLATED` world e não têm acesso direto a `window.ytcfg` nem `window.ytInitialData`.
  - `page-bridge.js` será injetado no contexto `MAIN` da página para extrair com segurança:
    - Configuração de cliente/contexto via `window.ytcfg.get('INNERTUBE_CONTEXT')`, `INNERTUBE_API_KEY` (a chave pública interna embutida pelo próprio YouTube no `ytcfg`, se exigida pelo `/youtubei/v1/next` same-origin) e `INNERTUBE_CLIENT_NAME` / `INNERTUBE_CLIENT_VERSION`.
    - Token inicial de continuação dos comentários a partir de `window.ytInitialData` (e fallback via inspeção dos dados atualizados após navegação SPA).
    - Caso necessário (para manter headers/cookies/autenticação first-party consistentes ou evitar restrições de contexto), o fetch ao `/youtubei/v1/next` pode ser executado no `MAIN` world via ponte controlada com `AbortController` ou no content script com `credentials: 'same-origin'`, utilizando protocolo de mensagens assíncronas (`window.postMessage` / `CustomEvent` com identificador de canal e `requestId` único).
- **Paginação, Cache e Fallback:**
  - Paginação configurável pelo usuário (`200`, `400`, `1000`, `2000`, `5000` ou `Ilimitado (Todos)`, padrão `400` em `defaults.js`) com retomada via `continuationToken`, proteção contra HTTP `429` (backoff exponencial) e expansão opcional de respostas.
  - Emissão de eventos de progresso em tempo real (ex: comentários carregados / timestamps encontrados / total do YouTube) para UI e popup.
  - Cache em memória por `videoId` (LRU) + cache persistente em **IndexedDB** (expiração de 24h e limpeza automática dos mais antigos).
  - **Fallback seguro via DOM:** caso a extração via `ytInitialData`/`ytcfg` ou `/youtubei/v1/next` falhe temporariamente ou retorne vazio, ler os comentários já renderizados no DOM (`ytd-comment-thread-renderer`) como degradação graciosa.

### 2.4. Navegação SPA do YouTube e Ciclo de Vida
- O YouTube é uma Single Page Application (SPA). Toda a arquitetura deve reagir de forma limpa a transições sem recarregamento de página:
  - Escutar o evento customizado `yt-navigate-finish` no `document`/`window`, além de observar mudanças na URL (`location.href` / parâmetro `v=` para `videoId`, tratando também URLs de `/watch`, ignorando ou limpando UI em páginas sem player como feed/shorts quando não aplicável).
  - Manter um **`AbortController` mestre por sessão de vídeo**. Ao trocar de vídeo ou desmontar:
    1. Chamar `abortController.abort()` imediatamente para cancelar requisições `fetch` de paginação e promessas pendentes no `page-bridge`.
    2. Limpar todos os `setTimeout`, `setInterval` e `requestAnimationFrame`.
    3. Desconectar `MutationObserver` / `ResizeObserver` vinculados ao vídeo anterior.
    4. Remover listeners de eventos do elemento `<video>` (`timeupdate`, `seeked`, `ratechange`, `play`, `pause`, `loadedmetadata`, `durationchange`) e limpar o estado de comentários/heatmap/UI antes de inicializar o novo `videoId`.

### 2.5. Parser Robusto de Timestamps
- O módulo `src/shared/timestamp-parser.js` deve:
  - Suportar formatos: `M:SS`, `MM:SS`, `H:MM:SS`, `HH:MM:SS` (e horas com mais dígitos caso vídeo ultrapasse 99h, respeitando `seconds` de `00` a `59` e `minutes` de `00` a `59` quando há horas).
  - Validar rigorosamente fronteiras (word boundaries / separadores) para ignorar falsos positivos como:
    - Placares e frações com barra (`24/25`, `10/10`) ou datas (`12/05/2026`).
    - Números decimais, versões, ou valores inválidos onde minutos/segundos >= 60 (ex: `1:75`, `99:99` quando no formato `H:MM:SS`, ou segundos >= 60 em `M:SS`).
    - Horários com sufixo AM/PM quando claramente não forem marcadores de vídeo, ou tokens colados a caracteres alfanuméricos (`abc1:23def`).
  - Validar cada timestamp extraído contra `video.duration` quando disponível (`0 <= timestampSeconds <= videoDuration`). Se `video.duration` ainda não estiver disponível no momento do parse, revalidar assim que `loadedmetadata` / `durationchange` ocorrer.
  - **Extração Multi-Timestamp com Contexto:**
    - Se um mesmo comentário possuir vários timestamps (ex: tracklists, capítulos da comunidade, múltiplas reações em linhas diferentes), extrair **cada timestamp individualmente** e associá-lo ao seu respectivo trecho/linha de contexto (ex: texto daquela linha sem ruído excessivo de outras linhas, preservando referência ao comentário completo e autor/curtidas).

### 2.6. Segurança (Prevenção Estrita de XSS e CSP Compliance)
- **REGRA ABSOLUTA:** Nunca usar `innerHTML`, `outerHTML`, `insertAdjacentHTML` ou `document.write` com qualquer dado proveniente de comentários, nomes de autor, avatares, títulos de vídeo ou parâmetros de URL.
- Toda renderização de texto de usuário deve utilizar exclusivamente `element.textContent` e criação programática de elementos via `document.createElement` / `document.createElementNS` (para SVG).
- URLs de avatar ou links externos, quando utilizados, devem passar por validação estrita de protocolo (`https://` apenas), rejeitando `javascript:`, `data:` inesperado, etc.
- Respeitar integralmente a Content Security Policy (CSP) do Manifest V3: sem scripts inline, sem `eval()`, sem `new Function()`.

### 2.7. Qualidade, Resiliência e Observabilidade
- Código modular, coeso, com funções curtas, retorno antecipado e comentários JSDoc claros explicando contratos e decisões não óbvias.
- Tolerância a falhas: vídeos com comentários desativados, vídeos sem timestamps, streams ao vivo sem duração finita (`!Number.isFinite(video.duration)`), alteração de seletores do YouTube.
- Nenhum erro não tratado no console em fluxos normais ou durante cancelamento SPA (`AbortError` deve ser tratado silenciosamente).
- **Sistema de Logs (`debugMode`):**
  - Todas as mensagens de depuração devem passar por um logger centralizado controlado pela flag `debugMode` nas configurações (desativado por padrão em produção), prefixado com `[ChronoChat]`.

---

## 3. Estrutura de Pastas e Responsabilidades

```text
chronochat-youtube/
├── AGENTS.md                        # Plano técnico e regras obrigatórias (este arquivo)
├── manifest.json                    # Manifesto V3 Chromium (Load Unpacked) com optional_host_permissions para emotes opt-in
├── manifest.firefox.json            # Manifesto V3 Mozilla Firefox (Gecko 140+)
├── PRIVACY.md                       # Política de privacidade para Chrome Web Store, Edge e Firefox AMO
├── scripts/
│   └── pack.mjs                     # Empacotador Node.js zero-dependências para dist/*.zip (Chromium e Firefox)
├── assets/
│   └── icons/                       # Ícones da extensão: icon.svg, icon16.png, icon48.png, icon128.png, icon300.png
└── src/
    ├── shared/
    │   ├── bookmarks-store.js       # Favoritos e notas privadas em IndexedDB (chronochat_user_data) + Markdown e backup JSON
    │   ├── browser-compat.js        # Camada de compatibilidade WebExtension (browser.* e chrome.*)
    │   ├── cut-exporter.js          # Detecção de picos e exportação local (YouTube Chapters, EDL, FCP7 XML, CSV)
    │   ├── defaults.js              # Configurações padrão, limites (200 a Ilimitado), fontes de chat, presets e constantes
    │   ├── emote-manager.js         # Suporte opt-in (desligado por padrão) BTTV/FFZ/7TV, cache 24h (chronochat_emote_cache) e tokenização
    │   ├── i18n.js                  # Dicionário de traduções PT-BR e EN + helper t(key, vars)
    │   ├── icons.js                 # Fábrica segura de ícones SVG inline via createElementNS
    │   ├── peak-summarizer.js       # Motor local de resumo de picos, contexto para IA e Chrome Summarizer opcional
    │   ├── pix-qr.js                # Gerador local de payload BR Code EMV + matriz QR Code em SVG
    │   ├── storage.js               # Wrapper seguro de storage.sync com fallback para storage.local e listener reativo
    │   ├── support-links.js         # Links centralizados de apoio e utilidades com validação https://
    │   ├── timestamp-parser.js      # Parser de timestamps (M:SS a HH:MM:SS), filtros anti-ruído, deep links lc= e validação
    │   └── twitch-chat-parser.js    # Parser 100% local de chats TwitchDownloaderCLI (.json), slicing O(log n), offset e buckets
    ├── content/
    │   ├── page-bridge.js           # Script no MAIN world para ytcfg/ytInitialData, /next, live_chat_replay, get_transcript, pot e SAPISIDHASH
    │   ├── comment-fetcher.js       # Motor InnerTube (/youtubei/v1/next), cache chronochat_comment_cache (schema v2), emojis, like e fallback DOM
    │   ├── live-chat-fetcher.js     # Replay de chat ao vivo em janela deslizante (180s ahead, 90s eviction, até 3000 msgs)
    │   ├── transcript-fetcher.js    # Coleta sob demanda de legendas (get_transcript + captionTracks json3/srv3/XML/VTT) e busca binária O(log n)
    │   ├── sync-engine.js           # Índice ordenado de timestamps com busca binária O(log n), curadoria Top X e fila de exibição
    │   ├── overlay-ui.js            # UI no Shadow DOM (#chronochat-root): Pill, Live Stack, Danmaku, Spotlight, Híbrido Unificado, Like, Salvar, Drag & Drop
    │   ├── screenshot-capture.js    # Captura local em <canvas> (frame do vídeo + balão ou Clean Card 2x) com emojis e emotes proporcionais
    │   ├── timeline-heatmap.js      # Gráfico SVG Hype Heatmap, marcadores de salvos, tooltip anti-colisão e resumo de picos com transcrição
    │   ├── radar-drawer.js          # Gaveta Radar (Comentários + Cortes + Salvos/Notas), importação Twitch .json + offset e botão "+ Tempo"
    │   └── main.js                  # Orquestrador SPA (yt-navigate-finish, AbortController, lifecycle do <video>, atalhos e foco sem autoplay)
    ├── popup/
    │   ├── popup.html               # Interface rápida da extensão (status, Top X, troca de modo, grade 3x3, atalhos)
    │   ├── popup.css                # Estilos do popup com tema escuro e scrollbars finas
    │   └── popup.js                 # Lógica do popup conectada ao storage e à aba ativa
    └── options/
        ├── options.html             # Painel completo de configurações (6 abas + preview ao vivo + QR Pix)
        ├── options.css              # Estilos da página de opções
        └── options.js               # Persistência, preview ao vivo, gravador de atalhos, cache IndexedDB e backup JSON
```

---

## 4. Plano Técnico por Módulos

### Etapa 1: Fundação (`manifest.json`, `manifest.firefox.json`, `src/shared/*`, `assets/icons/`)
1. **`manifest.json` e `manifest.firefox.json`**:
   - Permissões mínimas: `storage`, `host_permissions` restrito a `https://www.youtube.com/*`, e `optional_host_permissions` restrito aos domínios públicos de emotes (solicitados apenas sob ação direta do usuário ao habilitar `emotesEnabled`).
   - `manifest.firefox.json` inclui `browser_specific_settings.gecko` (`strict_min_version: "140.0"`, `data_collection_permissions: { required: ["none"] }`), `options_ui` e injeção compatível do `page-bridge.js` via `web_accessible_resources`.
2. **`src/shared/defaults.js`**:
   - Config padrão: `enabled: true`, `displayMode: 'stack'` (`'pill' | 'stack' | 'danmaku' | 'spotlight'`), `maxCommentsToFetch: 400` (`200`, `400`, `1000`, `2000`, `5000` ou `0` = Ilimitado), `language: 'pt-BR'` (`'pt-BR' | 'en'`), `themePreset: 'glass'` (presets de tema), `bgOpacity`, `fontSize`, `maxSimultaneous`, `spoilerBlurEnabled: false`, `heatmapEnabled: true`, `hoverToFreeze: true`, `priorityMode: 'top-likes'`, `customPosition`, `debugMode: false`.
3. **`src/shared/i18n.js`**:
   - Chaves completas em `pt-BR` e `en`, detecção automática via `navigator.language` / `chrome.i18n.getUILanguage()` quando `language === 'auto'`.
4. **`src/shared/storage.js`**:
   - `getSettings()`, `saveSettings(partial)`, `resetSettings()`, `onSettingsChanged(callback)` usando `chrome.storage.sync` com fallback transparente para `chrome.storage.local` (ex: ambientes onde sync está indisponível ou excede cota) e merge profundo seguro com `DEFAULTS`.
5. **`src/shared/timestamp-parser.js`**:
   - Funções puras testáveis para parsing, normalização (`formatTimestamp(seconds)`), validação contra `duration`, extração multi-linha de contextos e construção segura de nós DOM (`createSafeTextNode`, etc.).
6. **`assets/icons/`**:
   - Ícones nítidos em 16x16, 48x48 e 128x128px (PNG válidos gerados de forma limpa/programática sem dependências de runtime).

### Etapa 2: Coleta de Dados (`page-bridge.js` + `comment-fetcher.js`)
1. **`page-bridge.js`**:
   - Comunicação assíncrona baseada em `window.postMessage` com namespace exclusivo (`chronochat-bridge`) e `requestId`.
   - Extrai contexto InnerTube (`ytcfg`) e navega o JSON `ytInitialData` (suportando variações estruturais de `engagementPanels` e `itemSectionRenderer` para encontrar o `continuationCommand.token` da seção de comentários, preferindo ordenação ou padrão disponível).
   - Expõe ação para realizar `fetch('/youtubei/v1/next?...', ...)` no contexto da página caso necessário para máxima compatibilidade first-party.
2. **`comment-fetcher.js`**:
   - Orquestra paginação sequencial e retomável (`continuationToken`) respeitando `maxCommentsToFetch` (`200` a `Ilimitado`) e `AbortSignal`, com backoff exponencial em HTTP `429`.
   - Extrai texto completo (`runs`), autor, avatar, contagem de likes (normalizando formatos como `"1,2 mil"`, `"1.2K"`, `"450"`), identificador único do comentário e se é fixado/coração do criador.
   - Passa o texto pelo `timestamp-parser.js` gerando itens indexáveis (`{ id, commentId, timestamp, timestampText, contextText, fullText, author, avatarUrl, likes, likesCount, isPinned, isHearted }`).
   - Cache LRU em memória + cache persistente em **IndexedDB** (TTL 24h) por `videoId` e fallback DOM se InnerTube não estiver disponível.

### Etapa 3: Motor de Sincronização (`sync-engine.js`)
- Recebe a lista de itens com timestamp, filtra por `video.duration` válida e ordena por `timestamp` crescente (desempate por `likesCount` decrescente e `isPinned`).
- **Busca Binária O(log n):** localiza rapidamente a janela ativa para qualquer `video.currentTime`, inclusive após seeks manuais no vídeo.
- **Fila de Exibição & Priorização:**
  - Evita flood em momentos de pico (ex: 40 comentários no mesmo segundo): aplica janela de disparo, priorização por relevância (`likesCount`, `isPinned`, `isHearted`) e fila ordenada.
  - **Leitura Dinâmica:** calcula tempo de permanência na tela proporcional ao tamanho do texto (`baseDuration + chars * msPerChar`, limitado entre mínimo e máximo configuráveis) e respeita `playbackRate`.
  - Pausa a contagem de expiração quando `hoverToFreeze` está ativo ou vídeo pausado (configurável).

### Etapa 4: UI Isolada e Visualizações (`overlay-ui.js`, `timeline-heatmap.js`, `radar-drawer.js`, `screenshot-capture.js`)
1. **`overlay-ui.js`**:
   - Monta `#chronochat-root` com Shadow DOM sobre `.html5-video-player`.
   - **4 Modos de Exibição:**
     - **Pill:** pílula compacta discreta mostrando o comentário atual/próximo com badge de timestamp clicável.
     - **Live Stack:** feed vertical estilo chat ao vivo com animações suaves de entrada/saída e limite de cards visíveis.
     - **Danmaku:** comentários deslizando horizontalmente sobre o topo/área segura do player sem obstruir legendas.
     - **Spotlight:** destaque único centralizado/inferior focado no comentário de maior relevância do momento.
   - **Drag & Drop:** reposicionamento livre dos modos posicionáveis (Pill / Live Stack / Spotlight) dentro dos limites do player, persistindo coordenadas relativas (%) no storage.
   - **Anti-Spoiler:** oculta/desfoca conteúdo de comentários à frente do `currentTime` atual (especialmente no Radar/Heatmap preview) ou comentários marcados/filtrados até o ponto ser alcançado.
   - **Hover-to-Freeze:** passar o mouse sobre um comentário congela sua saída da tela e exibe ações rápidas (pular para timestamp, curtir/copiar trecho, abrir no radar).
2. **`timeline-heatmap.js`**:
   - Injeta camada SVG sincronizada à barra de progresso (`.ytp-progress-bar-container`) usando Shadow DOM ou container SVG isolado sem interferir no scrub nativo do YouTube.
   - Agrega densidade de comentários (e peso por likes) em buckets proporcionais à duração do vídeo.
   - Renderiza curva/área SVG suave ("Hype Heatmap") + marcadores clicáveis nos picos.
   - Tooltip preview ao passar o mouse sobre um pico da barra mostrando o horário, contagem de comentários e trecho mais curtido daquele trecho (respeitando `antiSpoiler`).
3. **`radar-drawer.js`**:
   - Gaveta lateral acoplada ao player (dentro do Shadow DOM `#chronochat-root`) com:
     - Busca instantânea por texto/autor/timestamp.
     - Filtros rápidos (Todos, Mais curtidos, Fixados/Criador, Próximos ao tempo atual).
     - Clique em qualquer item faz seek imediato (`video.currentTime = item.timestamp`).
     - Resumo de status de carregamento (barra de progresso, total carregado, botão de carregar mais/recarregar).
   - Botão **`+ Tempo`** injetado de forma limpa na caixa de criação de comentário do YouTube (`ytd-comment-simplebox-renderer` / `ytd-commentbox`) que insere o timestamp formatado atual do vídeo (`MM:SS` ou `H:MM:SS`) diretamente no campo de texto editável.

### Etapa 5: Orquestração, Popup e Opções (`main.js`, `src/popup/*`, `src/options/*`)
- **`main.js`**: conecta todos os módulos, gerencia mensagens `chrome.runtime.onMessage` vindas do popup (obter status atual do vídeo/carregamento, alternar modo/visibilidade, abrir Radar Drawer, recarregar comentários), reage a mudanças de settings em tempo real e garante teardown perfeito entre navegações SPA.
- **`popup/*`**: painel rápido e responsivo mostrando estado da página atual (se é um vídeo do YouTube, progresso de comentários coletados, total de timestamps), switch liga/desliga, seletor dos 4 modos, toggle de Anti-Spoiler e Heatmap, botão para abrir a gaveta Radar e link para `options.html`.
- **`options/*`**: painel completo com todas as preferências, seleção de tema visual com preview ao vivo, seletor de quantidade máxima de comentários (`200` até `Ilimitado`), ordenação, respostas, idioma (`PT-BR` / `EN`), configurações de Danmaku/Stack/Heatmap/Barra Limpa, flag `debugMode` e backup JSON/restaurar padrões.

---

## 5. Convenções de Código e Checklist de Qualidade

1. **Zero `innerHTML` com conteúdo externo:** sempre `textContent` e DOM APIs nativas.
2. **Prefixo de estado e logs:** logs somente quando `debugMode === true`, via helper dedicado.
3. **Sem vazamentos de memória:** todo recurso criado por vídeo (listeners, observers, timers, fetchs) deve ser registrado no escopo do controlador da sessão atual e destruído no cleanup.
4. **Responsividade e Acessibilidade:** foco visível por teclado, `aria-label` nos controles da extensão, suporte a contraste adequado nos temas claro/escuro.
5. **Verificação pós-etapa:** antes de concluir cada etapa, revisar sintaxe ES6+, imports relativos/URLs de extensão, permissões do `manifest.json` e ausência de erros de console ou violações de CSP.
