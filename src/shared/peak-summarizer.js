/**
 * 100% local deterministic peak summarizer (term extraction, mood cue, distinct
 * representative comments) with optional Chrome Built-in AI (Summarizer API).
 */

import {
  formatTimestamp,
  sanitizePlainText,
  stripLeadingRedundantTimestamp
} from './timestamp-parser.js';

const TS_INLINE_RE = /\b\d{1,3}:[0-5]\d(?::[0-5]\d)?\b/g;
const URL_INLINE_RE = /https?:\/\/\S+/gi;
const WORD_RE = /[\p{L}\p{N}]{2,}/gu;
const LAUGH_TOKEN_RE = /^(?:k{2,}|(?:ha){2,}|(?:he){2,}|(?:hi){2,}|(?:hu){2,}|(?:rs){2,}|hue+|hua+|ashu+|ahsu+|lmao+|lmfao+|rofl+|lol+)$/i;

const STOPWORDS = new Set([
  // Portuguese
  'a', 'o', 'os', 'as', 'um', 'uma', 'uns', 'umas', 'ao', 'aos', 'de', 'do', 'da', 'dos', 'das',
  'em', 'no', 'na', 'nos', 'nas', 'num', 'numa', 'por', 'pelo', 'pela', 'pelos', 'pelas',
  'para', 'pra', 'pro', 'pras', 'pros', 'com', 'sem', 'sob', 'sobre', 'entre', 'ate',
  'que', 'quem', 'qual', 'quais', 'onde', 'quando', 'como', 'porque', 'porquê', 'pq',
  'mas', 'mais', 'menos', 'muito', 'muita', 'muitos', 'muitas', 'pouco', 'pouca',
  'ja', 'ainda', 'agora', 'aqui', 'ali', 'la', 'isso', 'isto', 'aquilo', 'esse', 'essa',
  'esses', 'essas', 'este', 'esta', 'estes', 'estas', 'ele', 'ela', 'eles', 'elas',
  'eu', 'tu', 'vc', 'voce', 'voces', 'nos', 'meu', 'minha', 'meus', 'minhas',
  'seu', 'sua', 'seus', 'suas', 'dele', 'dela', 'deles', 'delas',
  'foi', 'era', 'eram', 'eh', 'ser', 'sao', 'estar', 'esta', 'estao', 'estava', 'tava',
  'ter', 'tem', 'tinha', 'vai', 'vao', 'fui', 'vou', 'tao', 'bem', 'bom', 'boa',
  'cara', 'mano', 'tipo', 'so', 'nao', 'sim', 'nem', 'tambem', 'tudo', 'todo', 'toda',
  'todos', 'todas', 'nada', 'cada', 'mesmo', 'mesma', 'assim', 'entao', 'depois', 'antes',
  'desse', 'dessa', 'nesse', 'nessa', 'disso', 'nisso', 'pela', 'pelo', 'se', 'ou', 'e',
  'parte', 'minuto', 'segundo', 'video', 'episodio', 'hora', 'momento', 'coisa', 'gente',
  // English
  'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had',
  'do', 'does', 'did', 'will', 'would', 'could', 'should', 'can', 'may', 'might',
  'of', 'in', 'on', 'at', 'to', 'for', 'from', 'by', 'with', 'about', 'into', 'through',
  'during', 'after', 'before', 'and', 'or', 'but', 'if', 'then', 'else', 'when', 'where',
  'why', 'how', 'that', 'this', 'these', 'those', 'it', 'its', 'he', 'she', 'they', 'we',
  'you', 'me', 'my', 'your', 'his', 'her', 'their', 'our', 'not', 'yes', 'so', 'very',
  'just', 'really', 'like', 'got', 'get', 'part', 'scene', 'moment', 'time', 'here', 'there',
  'one', 'two', 'all', 'what', 'who', 'out', 'too', 'much', 'more'
]);

function normalizeToken(word) {
  return String(word || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function cleanEntryText(raw) {
  return sanitizePlainText(raw)
    .replace(URL_INLINE_RE, ' ')
    .replace(TS_INLINE_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanCommentDisplayText(entry, stripLeadingTimestamp = true) {
  const raw = String(entry?.text || entry?.cleanText || entry?.fullText || '');
  const stripped = stripLeadingTimestamp
    ? stripLeadingRedundantTimestamp(raw, entry?.timestampSec)
    : raw;
  const normalized = sanitizePlainText(stripped || raw).replace(/\s+/g, ' ').trim();
  return normalized || cleanEntryText(raw);
}

function tokenizeWords(cleanText) {
  const tokens = [];
  const matches = cleanText.match(WORD_RE) || [];
  for (const rawWord of matches) {
    const norm = normalizeToken(rawWord);
    if (norm.length < 3) continue;
    if (/^\d+$/.test(norm)) continue;
    if (LAUGH_TOKEN_RE.test(norm)) continue;
    if (STOPWORDS.has(norm)) continue;
    tokens.push({ surface: rawWord.toLowerCase(), norm });
  }
  return tokens;
}

/**
 * Extracts 3 to 5 recurring meaningful terms or 2-word expressions from peak comments.
 * @param {Array<object>} entries
 * @param {number} [maxTerms]
 * @returns {string[]}
 */
export function extractPeakTerms(entries, maxTerms = 5) {
  if (!Array.isArray(entries) || entries.length === 0) return [];

  const unigramStats = new Map();
  const bigramStats = new Map();

  for (const entry of entries) {
    if (!entry) continue;
    const clean = cleanEntryText(entry.text || entry.cleanText || '');
    if (!clean) continue;

    const tokens = tokenizeWords(clean);
    const weight = 1 + Math.log10(1 + Math.max(0, Number(entry.likes) || 0)) * 0.4;
    const seenUni = new Set();
    const seenBi = new Set();

    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i];
      if (!seenUni.has(tok.norm)) {
        seenUni.add(tok.norm);
        const rec = unigramStats.get(tok.norm) || { label: tok.surface, docFreq: 0, score: 0 };
        rec.docFreq += 1;
        rec.score += weight;
        unigramStats.set(tok.norm, rec);
      }

      if (i + 1 < tokens.length) {
        const nextTok = tokens[i + 1];
        if (tok.norm === nextTok.norm) continue;
        const biNorm = `${tok.norm} ${nextTok.norm}`;
        if (!seenBi.has(biNorm)) {
          seenBi.add(biNorm);
          const rec = bigramStats.get(biNorm) || {
            label: `${tok.surface} ${nextTok.surface}`,
            parts: [tok.norm, nextTok.norm],
            docFreq: 0,
            score: 0
          };
          rec.docFreq += 1;
          rec.score += weight * 1.45;
          bigramStats.set(biNorm, rec);
        }
      }
    }
  }

  const chosen = [];
  const coveredUnigrams = new Set();

  // Prefer recurring 2-word expressions appearing across 2+ comments first.
  const strongBigrams = Array.from(bigramStats.values())
    .filter((b) => b.docFreq >= 2)
    .sort((a, b) => b.docFreq - a.docFreq || b.score - a.score);

  for (const bi of strongBigrams) {
    if (chosen.length >= Math.min(2, maxTerms)) break;
    if (bi.parts.some((p) => coveredUnigrams.has(p))) continue;
    chosen.push(bi.label);
    bi.parts.forEach((p) => coveredUnigrams.add(p));
  }

  const rankedUnigrams = Array.from(unigramStats.entries())
    .sort((a, b) => b[1].docFreq - a[1].docFreq || b[1].score - a[1].score);

  for (const [norm, stat] of rankedUnigrams) {
    if (chosen.length >= maxTerms) break;
    if (coveredUnigrams.has(norm)) continue;
    chosen.push(stat.label);
  }

  return chosen;
}

function jaccardSimilarity(tokensA, tokensB) {
  if (tokensA.size === 0 || tokensB.size === 0) return 0;
  let intersection = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) intersection += 1;
  }
  const union = tokensA.size + tokensB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

/**
 * Picks 2-3 representative, non-duplicate comments for the peak card.
 * @param {Array<object>} entries
 * @param {number} [maxCount]
 * @returns {Array<object>}
 */
export function selectRepresentativeComments(entries, maxCount = 3, options = {}) {
  if (!Array.isArray(entries) || entries.length === 0) return [];
  const shouldStrip = options.stripLeadingTimestamp !== false;

  const ranked = [...entries]
    .filter((e) => e && cleanCommentDisplayText(e, shouldStrip).length > 0)
    .sort((a, b) => {
      const aScore =
        (a.likes || 0) +
        (a.isCreatorHearted ? 50 : 0) +
        (a.isPinned ? 80 : 0);
      const bScore =
        (b.likes || 0) +
        (b.isCreatorHearted ? 50 : 0) +
        (b.isPinned ? 80 : 0);
      if (bScore !== aScore) return bScore - aScore;
      return cleanCommentDisplayText(a, shouldStrip).length - cleanCommentDisplayText(b, shouldStrip).length;
    });

  const picked = [];
  const pickedTokenSets = [];

  for (const item of ranked) {
    if (picked.length >= maxCount) break;
    const clean = cleanCommentDisplayText(item, shouldStrip);
    const tokenSet = new Set(tokenizeWords(clean).map((t) => t.norm));

    const isDuplicate = pickedTokenSets.some((prev) => jaccardSimilarity(prev, tokenSet) >= 0.55);
    if (isDuplicate && ranked.length - picked.length > maxCount - picked.length) {
      continue;
    }

    picked.push({
      id: item.id,
      author: item.author || 'Anonymous',
      text: clean,
      likes: item.likes || 0,
      likesFormatted: item.likesFormatted || String(item.likes || 0),
      timestampSec: item.timestampSec,
      timestampFormatted: item.timestampFormatted || formatTimestamp(item.timestampSec || 0),
      isPinned: Boolean(item.isPinned),
      isCreatorHearted: Boolean(item.isCreatorHearted)
    });
    pickedTokenSets.push(tokenSet);
  }

  return picked;
}

function detectMoodSignal(entries, totalLikes, language) {
  const isEn = String(language || '').toLowerCase().startsWith('en');
  let laughHits = 0;
  let surpriseHits = 0;
  let emotionalHits = 0;
  let discussionHits = 0;

  for (const entry of entries) {
    const raw = normalizeToken(entry?.text || entry?.cleanText || '');
    if (!raw) continue;
    if (/\b(?:k{2,}|(?:ha){2,}|rs{2,}|lmao|rofl|lol|engra[c]ad|piada|rindo|hilarious|funny)\b/.test(raw)) {
      laughHits += 1;
    }
    if (/(!{2,}|\?!|\b(?:absurd|choc|inacredit|insane|mindblown|plot\s*twist|wtf|caraca|meu\s+deus)\b)/.test(raw)) {
      surpriseHits += 1;
    }
    if (/\b(?:chorei|emocion|arrep|lindo|triste|sad|cry|goosebumps|touching|heartbreaking)\b/.test(raw)) {
      emotionalHits += 1;
    }
    if (/\b(?:concord|discord|errad|verdade|mentira|debate|polem|opinion|agree|disagree|wrong)\b/.test(raw)) {
      discussionHits += 1;
    }
  }

  const maxCue = Math.max(laughHits, surpriseHits, emotionalHits, discussionHits);
  if (maxCue > 0) {
    if (laughHits === maxCue) return isEn ? 'Humor and laughs' : 'Humor e risadas';
    if (surpriseHits === maxCue) return isEn ? 'Surprise and shock' : 'Surpresa e impacto';
    if (emotionalHits === maxCue) return isEn ? 'Emotional moment' : 'Momento emocionante';
    if (discussionHits === maxCue) return isEn ? 'Debate in comments' : 'Debate nos comentários';
  }

  if (entries.length >= 6 || totalLikes >= 100) {
    return isEn ? 'High reaction volume' : 'Muitas reações neste trecho';
  }
  return isEn ? 'Highlighted segment' : 'Trecho em destaque';
}

/**
 * Generates a deterministic 100% local peak summary card.
 * @param {Array<object>} entries
 * @param {{ timestampSec?: number, language?: string }} [options]
 * @returns {{
 *   timestampSec: number,
 *   timestampFormatted: string,
 *   commentCount: number,
 *   totalLikes: number,
 *   topLikes: number,
 *   moodLabel: string,
 *   terms: string[],
 *   representativeComments: Array<object>
 * }}
 */
export function summarizePeakLocally(entries, options = {}) {
  const list = Array.isArray(entries) ? entries.filter(Boolean) : [];
  const timestampSec = Number(options.timestampSec) || list[0]?.timestampSec || 0;
  const language = options.language || 'pt-BR';

  let totalLikes = 0;
  let topLikes = 0;
  for (const e of list) {
    const likes = Math.max(0, Number(e.likes) || 0);
    totalLikes += likes;
    if (likes > topLikes) topLikes = likes;
  }

  return {
    timestampSec,
    timestampFormatted: formatTimestamp(timestampSec),
    commentCount: list.length,
    totalLikes,
    topLikes,
    moodLabel: detectMoodSignal(list, totalLikes, language),
    terms: extractPeakTerms(list, 5),
    representativeComments: selectRepresentativeComments(list, 3, {
      stripLeadingTimestamp: options.stripLeadingTimestamp !== false
    })
  };
}

/**
 * Quietly checks whether Chrome Built-in AI Summarizer is ready on-device.
 * Never throws and always returns false on unsupported browsers (Brave, Firefox, etc.).
 * @returns {Promise<boolean>}
 */
export async function canUseBuiltInSummarizer() {
  try {
    if (typeof self === 'undefined' || !('Summarizer' in self) || !self.Summarizer) {
      return false;
    }
    if (typeof self.Summarizer.availability !== 'function') {
      return false;
    }
    const status = await self.Summarizer.availability();
    return status === 'available' || status === 'readily';
  } catch {
    return false;
  }
}

/**
 * Generates a short local on-device summary via Chrome Summarizer API when explicitly requested.
 * @param {Array<object>} entries
 * @param {{ language?: string }} [options]
 * @returns {Promise<string | null>}
 */
export async function generateBuiltInSummary(entries, options = {}) {
  if (!(await canUseBuiltInSummarizer())) {
    return null;
  }

  const lines = selectRepresentativeComments(entries, 8)
    .map((c) => `${c.author}: ${c.text}`)
    .join('\n');
  if (!lines) return null;

  let summarizer = null;
  try {
    summarizer = await self.Summarizer.create({
      type: 'tldr',
      length: 'short',
      format: 'plain-text'
    });
    const out = await summarizer.summarize(lines, {
      context: options.language === 'en'
        ? 'Summarize in one short sentence what viewers are reacting to in this YouTube scene.'
        : 'Resuma em uma frase curta ao que o público está reagindo nesta cena do vídeo.'
    });
    const clean = String(out || '').trim();
    return clean || null;
  } catch {
    return null;
  } finally {
    try {
      summarizer?.destroy?.();
    } catch {
      // Ignore cleanup errors.
    }
  }
}

/**
 * Builds a structured plain-text context block for pasting into any external AI chat
 * (Gemini, ChatGPT, Claude) containing video metadata, transcript snippet, and top comments.
 * @param {{
 *   videoTitle?: string,
 *   channelName?: string,
 *   peakTimestampSec?: number,
 *   transcriptText?: string,
 *   comments?: Array<object>,
 *   language?: string,
 *   maxComments?: number
 * }} [params]
 * @returns {string}
 */
export function buildAiPeakPromptContext({
  videoTitle = '',
  channelName = '',
  peakTimestampSec = 0,
  transcriptText = '',
  comments = [],
  language = 'pt-BR',
  maxComments = 15,
  stripLeadingTimestamp = true
} = {}) {
  const isEn = String(language || '').toLowerCase().startsWith('en');
  const safeTitle = sanitizePlainText(String(videoTitle || '')).trim() || (isEn ? 'YouTube video' : 'Vídeo do YouTube');
  const safeChannel = sanitizePlainText(String(channelName || '')).trim();
  const tsText = formatTimestamp(Math.max(0, Number(peakTimestampSec) || 0));
  const cleanTranscript = sanitizePlainText(String(transcriptText || '')).trim();

  const lines = [];
  lines.push(isEn ? `Video: ${safeTitle}` : `Vídeo: ${safeTitle}`);
  if (safeChannel) {
    lines.push(isEn ? `Channel: ${safeChannel}` : `Canal: ${safeChannel}`);
  }
  lines.push(isEn ? `Peak timestamp: ${tsText}` : `Momento do pico: ${tsText}`);
  lines.push('');

  if (cleanTranscript) {
    lines.push(isEn ? 'Transcript around this moment:' : 'Fala neste trecho:');
    lines.push(`"${cleanTranscript}"`);
    lines.push('');
  }

  const rankedComments = (Array.isArray(comments) ? comments : [])
    .filter((c) => c && cleanCommentDisplayText(c, stripLeadingTimestamp).length > 0)
    .sort((a, b) => {
      const aScore = (Number(a.likes) || 0) + (a.isCreatorHearted ? 50 : 0) + (a.isPinned ? 80 : 0);
      const bScore = (Number(b.likes) || 0) + (b.isCreatorHearted ? 50 : 0) + (b.isPinned ? 80 : 0);
      return bScore - aScore || (Number(a.timestampSec) || 0) - (Number(b.timestampSec) || 0);
    })
    .slice(0, Math.max(1, Number(maxComments) || 15));

  if (rankedComments.length > 0) {
    lines.push(
      isEn
        ? `Top comments in this segment (${rankedComments.length}):`
        : `Principais comentários neste trecho (${rankedComments.length}):`
    );
    for (const c of rankedComments) {
      const cTs = c.timestampFormatted || formatTimestamp(Math.max(0, Number(c.timestampSec) || 0));
      const author = sanitizePlainText(String(c.author || 'Anonymous')).trim() || 'Anonymous';
      const likes = Math.max(0, Number(c.likes) || 0);
      const text = cleanCommentDisplayText(c, stripLeadingTimestamp);
      const likesText = isEn ? `${likes} likes` : `${likes} curtidas`;
      lines.push(`- [${cTs}] ${author} (${likesText}): ${text}`);
    }
    lines.push('');
  }

  if (cleanTranscript) {
    lines.push(
      isEn
        ? 'Based on this transcript and audience comments, briefly summarize what happened in this scene and what the main reaction from viewers was.'
        : 'Com base na transcrição e nos comentários acima, resuma de forma direta o que aconteceu nesta cena e qual foi a reação predominante do público.'
    );
  } else {
    lines.push(
      isEn
        ? 'Based on the audience comments above, briefly summarize what happened in this scene and what the main reaction from viewers was.'
        : 'Com base nos comentários acima, resuma de forma direta o que aconteceu nesta cena e qual foi a reação predominante do público.'
    );
  }

  return lines.join('\n');
}
