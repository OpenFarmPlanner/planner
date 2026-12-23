import type { BatchImportAction } from '../batchImport';

export const BATCH_ACTIONS: readonly BatchImportAction[] = ['link', 'copy', 'skip'];

/** The selections use the short link label; the comparison dialog keeps the long one. */
export const batchActionLabelKey = (action: BatchImportAction) => (
  action === 'link' ? 'library.batchImport.linkShort' as const : `library.batchImport.${action}` as const
);
