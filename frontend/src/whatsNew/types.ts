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
  summary: string;
  details: string | null;
}

export interface WhatsNewEntry {
  id: string;
  category: WhatsNewCategory;
  highlight: boolean;
  link: string | null;
  available: boolean;
  unread: boolean;
  text: Partial<Record<SupportedLanguage, WhatsNewText>>;
}

export interface WhatsNewRelease {
  date: string;
  entries: WhatsNewEntry[];
}

export interface WhatsNewFeed extends WhatsNewStatus {
  language: SupportedLanguage;
  releases: WhatsNewRelease[];
}

export interface WhatsNewSummary {
  shown: boolean;
  entries: WhatsNewEntry[];
  status: WhatsNewStatus;
}
