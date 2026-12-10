/**
 * Centralized support links and Pix key for ChronoChat for YouTube.
 * Only non-empty entries (and valid https:// URLs) are rendered in the UI.
 */

import { sanitizeHttpsUrl } from './timestamp-parser.js';

export const SUPPORT_LINKS = Object.freeze({
  githubRepo: 'https://github.com/ScatolinoGui/chronochat-youtube',
  reportBug: 'https://github.com/ScatolinoGui/chronochat-youtube/issues/new/choose',
  privacyPolicy: 'https://github.com/ScatolinoGui/chronochat-youtube/blob/main/PRIVACY.md',
  githubSponsors: '',
  kofi: 'https://ko-fi.com/scatolinogui',
  buyMeACoffee: 'https://buymeacoffee.com/scatolinogui',
  pixKey: 'fd2f8a0d-3c5d-491f-9afa-5ce2fe3bd6b6',
  pixLabel: 'Pix (Brasil)'
});

/**
 * Returns only active, HTTPS-validated support links and Pix info (if configured).
 * @param {typeof SUPPORT_LINKS} [links]
 * @returns {{
 *   links: Array<{ id: string, label: string, url: string, icon: string }>,
 *   pix: { key: string, label: string } | null,
 *   reportBugUrl: string,
 *   privacyPolicyUrl: string
 * }}
 */
export function getActiveSupportOptions(links = SUPPORT_LINKS) {
  const candidates = [
    { id: 'githubSponsors', label: 'GitHub Sponsors', raw: links.githubSponsors, icon: 'heart' },
    { id: 'kofi', label: 'Ko-fi', raw: links.kofi, icon: 'coffee' },
    { id: 'buyMeACoffee', label: 'Buy Me a Coffee', raw: links.buyMeACoffee, icon: 'coffee' },
    { id: 'githubRepo', label: 'GitHub', raw: links.githubRepo, icon: 'externalLink' }
  ];

  const validLinks = [];
  for (const item of candidates) {
    const safeUrl = sanitizeHttpsUrl(item.raw);
    if (safeUrl) {
      validLinks.push({
        id: item.id,
        label: item.label,
        url: safeUrl,
        icon: item.icon
      });
    }
  }

  const pixKey = String(links.pixKey || '').trim();
  const pixLabel = String(links.pixLabel || 'Pix (Brasil)').trim() || 'Pix (Brasil)';

  return {
    links: validLinks,
    pix: pixKey ? { key: pixKey, label: pixLabel } : null,
    reportBugUrl: sanitizeHttpsUrl(links.reportBug) || '',
    privacyPolicyUrl: sanitizeHttpsUrl(links.privacyPolicy) || ''
  };
}
