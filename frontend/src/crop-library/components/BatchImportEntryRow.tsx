import { type ReactNode, type Ref } from 'react';
import { Box, Button, MenuItem, Select, Typography } from '@mui/material';
import { useTranslation } from '../../i18n';
import {
  BATCH_IMPORT_REVIEW_REASON_KEYS, type BatchImportAction, type BatchImportRow,
} from '../batchImport';
import { batchImportReviewReasonValues } from '../../crops/importTargetPreselection';
import { batchActionLabelKey, BATCH_ACTIONS } from './batchImportLabels';

const LINK_SX = { px: 0, minWidth: 0, textAlign: 'left', justifyContent: 'flex-start' } as const;

/** The lines below the entry name: what waits, or what the import does to the project values. */
function useRowDescription(row: BatchImportRow, isVariety: boolean): string {
  const { t } = useTranslation(['crops', 'common']);
  if (row.parentBlocked) {
    return t(row.status === 'needsReview' ? 'library.batchImport.parentNeedsReview' : 'library.batchImport.parentSkipped');
  }
  if (row.status === 'alreadyLinked' || row.status === 'linkedUpdate') return t(`library.batchImport.rowStatus.${row.status}`);
  if (row.status === 'skipped') return '';
  if (row.status === 'needsReview') {
    const reason = row.reviewReason
      ? t(BATCH_IMPORT_REVIEW_REASON_KEYS[row.reviewReason], batchImportReviewReasonValues(row.candidates))
      : t('library.batchImport.rowStatus.needsReview');
    return row.differences
      ? `${reason} · ${t('library.batchImport.differenceCount', { count: row.differences })}`
      : reason;
  }
  if (!row.decision?.target_id) return isVariety ? '' : t('library.batchImport.newInProject');
  const { valueResult } = row;
  const parts = (['filled', 'kept', 'replaced'] as const).flatMap(key => valueResult?.[key]
    ? [t(`library.batchImport.valueResult.${key}`, { count: valueResult[key] })] : []);
  if (!parts.length) {
    const none = t('library.batchImport.valueResult.none');
    return row.ownValues ? t('library.batchImport.ownValues', { result: none }) : none;
  }
  const result = parts.join(', ');
  if (row.ownValues) return t('library.batchImport.ownValues', { result });
  return valueResult?.filled || valueResult?.replaced ? t('library.batchImport.fillsCrop', { result }) : result;
}

export function BatchImportEntryRow({
  row, name, label, isVariety, disabled, rowRef, onActionChange, onReview, onSelectValues, updateAction,
}: {
  row: BatchImportRow;
  /** Full entry name for accessible names; `label` is what the row shows. */
  name: string;
  label: string;
  isVariety: boolean;
  disabled: boolean;
  rowRef: Ref<HTMLDivElement>;
  onActionChange: (action: BatchImportAction) => void;
  onReview: () => void;
  onSelectValues: () => void;
  updateAction?: ReactNode;
}) {
  const { t } = useTranslation(['crops', 'common']);
  const description = useRowDescription(row, isVariety);
  const decidable = !row.parentBlocked && (row.status === 'ready' || row.status === 'skipped');
  const needsReview = !row.parentBlocked && row.status === 'needsReview';
  const reviewLink = row.reviewed && !row.parentBlocked && row.status === 'ready';
  const valuesLink = row.valuesSelectable && !row.parentBlocked;

  return (
    <Box ref={rowRef} tabIndex={-1} data-batch-row={row.crop.id} data-batch-name={name} sx={{
      display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 0.5, py: 0.5, outline: 'none',
    }}>
      <Box sx={{ flex: '1 1 10rem', minWidth: 0, overflowWrap: 'anywhere' }}>
        <Typography variant="body2" sx={{ fontWeight: isVariety ? 'fontWeightRegular' : 'fontWeightBold' }}>{label}</Typography>
        {description && <Typography variant="body2" color="text.secondary">{description}</Typography>}
        {valuesLink && <Button size="small" data-row-link disabled={disabled} sx={LINK_SX}
          aria-label={t(row.ownValues ? 'library.batchImport.changeValuesNamed' : 'library.batchImport.selectValuesNamed', { name })}
          onClick={onSelectValues}>
          <span>{t(row.ownValues ? 'library.batchImport.changeValues' : 'library.batchImport.selectValues')}</span>
        </Button>}
        {reviewLink && <Button size="small" data-row-link disabled={disabled} sx={LINK_SX}
          aria-label={t('library.batchImport.reviewNamed', { name })} onClick={onReview}>
          <span>{t('library.batchImport.review')}</span>
        </Button>}
      </Box>
      {decidable && <Select size="small" value={row.action ?? ''} disabled={disabled}
        SelectDisplayProps={{ 'aria-label': t('library.batchImport.actionNamed', { name }) }}
        onChange={event => onActionChange(event.target.value as BatchImportAction)}
        sx={{ flex: '0 1 14rem', minWidth: 0, maxWidth: '100%' }}>
        {BATCH_ACTIONS.map(action => <MenuItem key={action} value={action}>{t(batchActionLabelKey(action))}</MenuItem>)}
      </Select>}
      {needsReview && <Button size="small" variant="outlined" data-row-link disabled={disabled}
        aria-label={t('library.batchImport.reviewNamed', { name })} onClick={onReview}>
        {t('library.batchImport.review')}
      </Button>}
      {updateAction}
    </Box>
  );
}
