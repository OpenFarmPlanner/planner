import { useId, type ReactNode } from 'react';
import { Box, Button } from '@mui/material';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { useTranslation } from '../../i18n';
import type { BatchImportAction, BatchImportRow } from '../batchImport';

const SHOWN_VARIETY_NAMES = 3;

/** One general crop with its varieties, which stay behind a one-line summary until opened. */
export function BatchImportCropGroup({ rows, expanded, onToggle, defaultAction, renderRow }: {
  rows: BatchImportRow[];
  expanded: boolean;
  onToggle: () => void;
  defaultAction: BatchImportAction;
  renderRow: (row: BatchImportRow, isVariety: boolean) => ReactNode;
}) {
  const { t } = useTranslation('crops');
  const listId = useId();
  const [parent, ...varieties] = rows;
  return (
    <Box component="li" sx={{ borderTop: '1px solid', borderColor: 'divider', py: 0.5 }}>
      {renderRow(parent, false)}
      {varieties.length > 0 && <>
        <Button size="small" color="inherit" aria-expanded={expanded} aria-controls={expanded ? listId : undefined}
          onClick={onToggle} startIcon={expanded ? <ExpandMoreIcon /> : <ChevronRightIcon />}
          sx={{ maxWidth: '100%', textAlign: 'left', color: 'text.secondary', overflowWrap: 'anywhere' }}>
          <span>{varietySummary(parent, varieties, defaultAction, t)}</span>
        </Button>
        {expanded && <Box component="ul" id={listId} role="list" sx={{
          m: 0, ml: 1, pl: 1.5, listStyle: 'none', borderLeft: '2px solid', borderColor: 'divider',
        }}>
          {varieties.map(row => <Box component="li" key={row.crop.id}>{renderRow(row, true)}</Box>)}
        </Box>}
      </>}
    </Box>
  );
}

function varietySummary(
  parent: BatchImportRow, varieties: BatchImportRow[], defaultAction: BatchImportAction,
  t: ReturnType<typeof useTranslation>['t'],
): string {
  const blocked = varieties.filter(row => row.parentBlocked);
  const names = varieties.map(row => row.crop.variety ?? '');
  const shown = names.slice(0, SHOWN_VARIETY_NAMES).join(', ');
  const hidden = names.length - SHOWN_VARIETY_NAMES;
  const parts = [blocked.length
    ? t(parent.status === 'needsReview' ? 'library.batchImport.varietiesWaiting' : 'library.batchImport.varietiesSkippedToo',
      { count: blocked.length })
    : t('library.batchImport.varietySummary', {
      count: varieties.length,
      names: hidden > 0 ? t('library.batchImport.moreVarieties', { names: shown, count: hidden }) : shown,
    })];
  const deviating = varieties.filter(row => !row.parentBlocked && row.status !== 'alreadyLinked'
    && row.status !== 'linkedUpdate' && row.action !== defaultAction).length;
  if (deviating) parts.push(t('library.batchImport.deviating', { count: deviating }));
  const updates = varieties.filter(row => row.status === 'linkedUpdate').length;
  if (updates) parts.push(t('library.batchImport.updatesAvailable', { count: updates }));
  return parts.join(' · ');
}
