import { postHintUpdate } from '../auth/accountHintApi';
import { request } from '../auth/authApi';
import i18n from '../i18n';
import type { SupportedLanguage } from '../i18n/languages';
import type { WhatsNewFeed, WhatsNewStatus, WhatsNewSummary } from './types';

const ROOT = '/auth/account/whats-new/';
const MAX_LANGUAGE_TAGS = 10;

/**
 * Combines the active app UI language (first, preserving single-language header parsing)
 * with the browser's preferred languages (`navigator.languages` / `navigator.language`)
 * so language-targeted release notes match e.g. `sv-SE` or `sv-FI` even when the UI is in English.
 */
export function whatsNewAcceptLanguage(appLanguage?: string): string {
  const tags: string[] = [];
  const add = (value: string | undefined) => {
    const clean = value?.trim();
    if (!clean || clean.includes(',') || /[\r\n]/.test(clean) || tags.includes(clean)) return;
    if (tags.length < MAX_LANGUAGE_TAGS) tags.push(clean);
  };
  add(appLanguage ?? i18n.resolvedLanguage ?? i18n.language);
  if (typeof navigator !== 'undefined') {
    for (const candidate of navigator.languages ?? []) add(candidate);
    add(navigator.language);
  }
  return tags.length > 0 ? tags.join(', ') : 'en';
}

const languageHeaders = (appLanguage?: string): Record<string, string> => ({
  'Accept-Language': whatsNewAcceptLanguage(appLanguage),
});

export const readWhatsNewStatus = (account: number) =>
  request<WhatsNewStatus>(`${ROOT}status/?account=${account}`, {
    cache: 'no-store',
    headers: languageHeaders(),
  });

export const readWhatsNewFeed = (account: number, language: SupportedLanguage) =>
  request<WhatsNewFeed>(`${ROOT}?account=${account}&language=${language}`, {
    cache: 'no-store',
    headers: languageHeaders(language),
  });

export const recordWhatsNewSeen = (account: number, entries: string[]) =>
  postHintUpdate<WhatsNewStatus>(ROOT, { account, event: 'seen', entries }, languageHeaders());

export const saveWhatsNewAutoShow = (account: number, enabled: boolean) =>
  postHintUpdate<WhatsNewStatus>(ROOT, { account, event: 'auto_show', enabled }, languageHeaders());

/**
 * `legal` tells the server this client renders the legal-notice block, so it may present those notices;
 * `summaries` that it renders several release summaries (otherwise it gets, and records, the newest only).
 */
export const claimWhatsNewSummary = (account: number) =>
  postHintUpdate<WhatsNewSummary>(
    `${ROOT}summary/`,
    { account, legal: true, summaries: true },
    languageHeaders(),
  );
