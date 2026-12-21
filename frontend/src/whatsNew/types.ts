import type { SupportedLanguage } from '../i18n/languages';

export type WhatsNewCategory = 'new' | 'improved' | 'fixed';

/** The document a legal notice announces a change to; its link target comes from the public-page registry. */
export type WhatsNewLegalDocument = 'privacy' | 'terms';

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
  /** Set for a privacy-policy or terms notice, which links to that document. */
  legal: WhatsNewLegalDocument | null;
  link: string | null;
  available: boolean;
  unread: boolean;
  text: Partial<Record<SupportedLanguage, WhatsNewText>>;
}

/** One area of a release summary: a short label and one sentence. */
export interface WhatsNewAreaText {
  label: string;
  text: string;
}

export type WhatsNewArea = Partial<Record<SupportedLanguage, WhatsNewAreaText>>;

/** A release summary written once per release; its areas keep their stored order. */
export interface WhatsNewReleaseSummary {
  id: string;
  /** The publication that first activated the summary. */
  release: number;
  areas: WhatsNewArea[];
}

export interface WhatsNewOverviewSummary extends WhatsNewReleaseSummary {
  /** The publication has unread entries the summary does not cover. */
  more: boolean;
}

export interface WhatsNewRelease extends WhatsNewPublication {
  /** Release summaries shown at the top of the section, newest first. */
  summaries?: WhatsNewReleaseSummary[];
  entries: WhatsNewEntry[];
}

export interface WhatsNewFeed extends WhatsNewStatus {
  language: SupportedLanguage;
  releases: WhatsNewRelease[];
}

export interface WhatsNewSummary {
  shown: boolean;
  /** The highlights of a highlight overview; empty when a release summary is shown. */
  entries: WhatsNewEntry[];
  /** The release summaries the overview shows instead of single highlights: at most three, newest first. */
  summaries?: WhatsNewOverviewSummary[];
  /** Privacy and terms notices shown in their own block above the rest, newest first; no upper limit. */
  legal: WhatsNewEntry[];
  /** The publications the shown entries come from, newest first. */
  releases: WhatsNewPublication[];
  status: WhatsNewStatus;
}
