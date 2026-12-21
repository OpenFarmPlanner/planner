import { postHintUpdate } from '../auth/accountHintApi';
import { request } from '../auth/authApi';
import type { SupportedLanguage } from '../i18n/languages';
import type { WhatsNewFeed, WhatsNewStatus, WhatsNewSummary } from './types';

const ROOT = '/auth/account/whats-new/';

export const readWhatsNewStatus = (account: number) =>
  request<WhatsNewStatus>(`${ROOT}status/?account=${account}`, { cache: 'no-store' });

export const readWhatsNewFeed = (account: number, language: SupportedLanguage) =>
  request<WhatsNewFeed>(`${ROOT}?account=${account}&language=${language}`, { cache: 'no-store' });

export const recordWhatsNewSeen = (account: number, entries: string[]) =>
  postHintUpdate<WhatsNewStatus>(ROOT, { account, event: 'seen', entries });

export const saveWhatsNewAutoShow = (account: number, enabled: boolean) =>
  postHintUpdate<WhatsNewStatus>(ROOT, { account, event: 'auto_show', enabled });

/**
 * `legal` tells the server this client renders the legal-notice block, so it may present those notices;
 * `summaries` that it renders several release summaries (otherwise it gets, and records, the newest only).
 */
export const claimWhatsNewSummary = (account: number) =>
  postHintUpdate<WhatsNewSummary>(`${ROOT}summary/`, { account, legal: true, summaries: true });
