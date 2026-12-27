import { memo, useCallback, useEffect, useId, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Pagination,
  Paper,
  Stack,
  Typography,
} from '@mui/material';
import AddOutlinedIcon from '@mui/icons-material/AddOutlined';
import { publicCropAPI } from '../../api/api';
import type { CropSpeciesChange, CropSpeciesChangeStatus } from '../../api/types';
import { useTranslation } from '../../i18n';
import CropSpeciesChangeCreateDialog from './CropSpeciesChangeCreateDialog';
import CropSpeciesChangeDialog from './CropSpeciesChangeDialog';
import { formatSpeciesChangeSummary, SPECIES_CHANGES_PREFIX } from './cropSpeciesChangeDisplay';

const PAGE_SIZE = 20;

const STATUS_COLOR: Record<CropSpeciesChangeStatus, 'warning' | 'success' | 'default'> = {
  draft: 'warning',
  committed: 'success',
  reverted: 'default',
  cancelled: 'default',
};

export interface CropSpeciesChangesPanelProps {
  formatDate: (value?: string | null) => string;
}

/**
 * Crop species changes (#2762): a moderator splits, merges or swaps crop
 * species and moves the library entries in one reviewed, revertible step.
 * Projects keep their own crops; they are only notified.
 */
function CropSpeciesChangesPanel({ formatDate }: CropSpeciesChangesPanelProps) {
  const { t } = useTranslation(['crops', 'common']);
  const titleId = useId();
  const prefix = SPECIES_CHANGES_PREFIX;
  const [changes, setChanges] = useState<CropSpeciesChange[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [creating, setCreating] = useState(false);
  const [openChangeId, setOpenChangeId] = useState<number | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    publicCropAPI.speciesChanges({ page, page_size: PAGE_SIZE })
      .then((response) => {
        if (cancelled) return;
        setChanges(response.data.results);
        setTotal(response.data.count);
        setFailed(false);
      })
      .catch(() => { if (!cancelled) setFailed(true); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [page, reloadToken]);

  const reload = useCallback((): void => setReloadToken((value) => value + 1), []);

  return (
    <Paper
      component="section"
      aria-labelledby={titleId}
      variant="outlined"
      sx={{ p: { xs: 1.5, sm: 2 }, borderRadius: 1 }}
      data-testid="crop-species-changes-panel"
    >
      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        spacing={1}
        sx={{ justifyContent: 'space-between', alignItems: { xs: 'stretch', sm: 'center' }, mb: 0.5 }}
      >
        <Typography component="h2" id={titleId} variant="h6">{t(`${prefix}.title`)}</Typography>
        <Button
          variant="outlined"
          size="small"
          startIcon={<AddOutlinedIcon />}
          onClick={() => setCreating(true)}
        >
          {t(`${prefix}.new`)}
        </Button>
      </Stack>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
        {t(`${prefix}.intro`)}
      </Typography>
      {failed ? (
        <Alert
          severity="error"
          sx={{ mb: changes.length > 0 ? 1.5 : 0 }}
          action={<Button color="inherit" size="small" onClick={reload}>{t('common:runtime.retryAction')}</Button>}
        >
          {t(`${prefix}.loadError`)}
        </Alert>
      ) : null}
      {failed && changes.length === 0 ? null : loading ? (
        <Box sx={{ display: 'flex', justifyContent: 'center', py: 2 }}>
          <CircularProgress size={24} aria-label={t('common:messages.loading')} />
        </Box>
      ) : changes.length === 0 ? (
        <Typography color="text.secondary">{t(`${prefix}.empty`)}</Typography>
      ) : (
        <Stack spacing={1} component="ul" sx={{ listStyle: 'none', p: 0, m: 0, maxHeight: 480, overflowY: 'auto' }}>
          {changes.map((change) => (
            <Box
              component="li"
              key={change.id}
              sx={{
                border: 1,
                borderColor: 'divider',
                borderRadius: 1,
                p: 1.5,
                display: 'flex',
                flexDirection: { xs: 'column', sm: 'row' },
                gap: 1,
                alignItems: { xs: 'stretch', sm: 'center' },
              }}
              data-testid={`crop-species-change-${change.id}`}
            >
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 0.5, mb: 0.5 }}>
                  <Chip size="small" variant="outlined" label={t(`${prefix}.types.${change.change_type}`)} />
                  <Chip size="small" color={STATUS_COLOR[change.status]} label={t(`${prefix}.statuses.${change.status}`)} />
                </Stack>
                <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                  {formatSpeciesChangeSummary(change)}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  {t(`${prefix}.meta`, {
                    date: formatDate(change.committed_at ?? change.created_at),
                    count: Object.values(change.entry_counts).reduce((sum, value) => sum + (value ?? 0), 0),
                  })}
                </Typography>
              </Box>
              <Button size="small" variant="text" onClick={() => setOpenChangeId(change.id)}>
                {t(`${prefix}.open`)}
              </Button>
            </Box>
          ))}
        </Stack>
      )}
      {total > PAGE_SIZE ? (
        <Pagination
          sx={{ mt: 1.5 }}
          count={Math.ceil(total / PAGE_SIZE)}
          page={page}
          size="small"
          onChange={(_, value) => setPage(value)}
        />
      ) : null}
      {creating ? (
        <CropSpeciesChangeCreateDialog
          onClose={() => setCreating(false)}
          onCreated={(change) => {
            setCreating(false);
            setOpenChangeId(change.id);
            reload();
          }}
        />
      ) : null}
      {openChangeId !== null ? (
        <CropSpeciesChangeDialog
          changeId={openChangeId}
          formatDate={formatDate}
          onClose={() => setOpenChangeId(null)}
          onChanged={reload}
        />
      ) : null}
    </Paper>
  );
}

export default memo(CropSpeciesChangesPanel);
