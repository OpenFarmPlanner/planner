import type { SupportedLanguage } from '../i18n/languages';

export type WhatsNewCategory = 'new' | 'improved' | 'fixed';

export interface WhatsNewStatus {
  account: number;
  published: boolean;
  auto_show: boolean;
  unread: number;
  summary_due: boolean;
}

export interface WhatsNewText {
  title?: string | null;
  summary: string;
  details: string | null;
}

/** An activated publication; `id` stays distinct when a hotfix keeps the version or shares the day. */
export interface WhatsNewPublication {
  id: number;
  /** Application version of the activated manifest (X.Y.Z). */
  version: string;
  /** ISO timestamp of the activation in this environment. */
  date: string;
}

export interface WhatsNewEntry {
  id: string;
  /** The publication that first activated the entry; kept across rollbacks and redeploys. */
  release: number;
  category: WhatsNewCategory;
  highlight: boolean;
  link: string | null;
  available: boolean;
  unread: boolean;
  text: Partial<Record<SupportedLanguage, WhatsNewText>>;
}

export interface WhatsNewRelease extends WhatsNewPublication {
  entries: WhatsNewEntry[];
}

export interface WhatsNewFeed extends WhatsNewStatus {
  language: SupportedLanguage;
  releases: WhatsNewRelease[];
}

export interface WhatsNewSummary {
  shown: boolean;
  entries: WhatsNewEntry[];
  /** The publications the shown entries come from, newest first. */
  releases: WhatsNewPublication[];
  status: WhatsNewStatus;
}
