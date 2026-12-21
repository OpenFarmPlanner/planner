import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  Typography,
} from '@mui/material';
import axios from 'axios';
import type { TFunction } from 'i18next';
import { cropAPI } from '../../api/api';
import { extractApiErrorCode } from '../../api/errors';
import type {
  CropSpecies,
  CropSpeciesReview,
  CropSpeciesReviewItem,
  CropSpeciesReviewOption,
  CropSpeciesReviewResult,
} from '../../api/types';
import { useCompactMobileLayout } from '../../hooks/useCompactMobileLayout';
import { useTranslation } from '../../i18n';
import { useCropSpeciesOptions } from '../useCropSpeciesOptions';
import { CropSpeciesReviewRow } from './CropSpeciesReviewRow';
import {
  applyAllSuggestions,
  buildDecisions,
  initialReviewState,
  rowError,
  type SpeciesReviewState,
} from './speciesReviewModel';

const PREFIX = 'speciesReview';

interface CropSpeciesReviewDialogProps {
  projectId: number;
  onClose: () => void;
  onApplied: (result: CropSpeciesReviewResult) => void;
}

function errorCropId(error: unknown): number | null {
  if (!axios.isAxiosError(error)) return null;
  const cropId = (error.response?.data as { crop_id?: unknown } | undefined)?.crop_id;
  return typeof cropId === 'number' ? cropId : null;
}

/** The name of a reviewed crop or of a variety taken along with its general crop. */
function cropName(items: CropSpeciesReviewItem[], cropId: number | null): string | null {
  if (cropId === null) return null;
  for (const item of items) {
    if (item.crop_id === cropId) return item.display_name;
    const variety = item.group_varieties.find((entry) => entry.crop_id === cropId);
    if (variety) return variety.display_name;
  }
  return null;
}

const NAMED_ERROR_KEYS: Record<string, string> = {
  species_review_identity_conflict: 'identity',
  species_review_invalid_specific_properties: 'properties',
  species_review_group_undecided: 'groupUndecided',
};

function applyErrorMessage(error: unknown, items: CropSpeciesReviewItem[], t: TFunction): string {
  const code = extractApiErrorCode(error);
  const name = cropName(items, errorCropId(error));
  const key = code ? NAMED_ERROR_KEYS[code] : undefined;
  return key && name ? t(`${PREFIX}.errors.${key}`, { name }) : t(`${PREFIX}.errors.generic`);
}

/**
 * The project's crop species review (#2762): every linked crop whose library
 * entry moved to another crop species, or was withdrawn by a split, waits
 * here until the project applies, changes or keeps it. Applying is one
 * history group with a restore point; the caller offers its undo.
 */
export default function CropSpeciesReviewDialog({ projectId, onClose, onApplied }: CropSpeciesReviewDialogProps) {
  const { t } = useTranslation(['crops', 'common']);
  const fullScreen = useCompactMobileLayout();
  const [review, setReview] = useState<CropSpeciesReview | null>(null);
  const [rows, setRows] = useState<SpeciesReviewState>({});
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [message, setMessage] = useState<{ severity: 'error' | 'warning' | 'info'; text: string } | null>(null);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const items = useMemo(() => review?.items ?? [], [review]);
  const needsSpeciesList = Object.values(rows).some((row) => row.choice === 'other');
  const { species, loading: speciesLoading } = useCropSpeciesOptions(needsSpeciesList, false);

  const load = useCallback(async (): Promise<void> => {
    setFailed(false);
    try {
      const response = await cropAPI.speciesReview();
      setReview(response.data);
      setRows(initialReviewState(response.data.items));
      setSubmitAttempted(false);
      setRequestId(crypto.randomUUID());
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => void load());
  }, [load]);

  const pickOther = useCallback(async (
    item: CropSpeciesReviewItem,
    picked: CropSpecies,
  ): Promise<CropSpeciesReviewOption | null> => {
    try {
      return (await cropAPI.speciesReviewOption(item.crop_id, picked.id)).data;
    } catch {
      setMessage({ severity: 'error', text: t(`${PREFIX}.loadError`) });
      return null;
    }
  }, [t]);

  const submit = async (): Promise<void> => {
    setSubmitAttempted(true);
    setMessage(null);
    const decisions = buildDecisions(items, rows);
    const invalid = items.some((item) => rows[item.crop_id] && rowError(item, rows[item.crop_id], rows));
    if (invalid) return;
    if (decisions.length === 0) {
      setMessage({ severity: 'warning', text: t(`${PREFIX}.nothingDecided`) });
      return;
    }
    setBusy(true);
    try {
      const response = await cropAPI.applySpeciesReview({
        expected_project_id: projectId,
        request_id: requestId,
        decisions,
      });
      onApplied(response.data);
    } catch (error) {
      if (extractApiErrorCode(error) === 'species_review_stale') {
        await load();
        setMessage({ severity: 'info', text: t(`${PREFIX}.errors.stale`) });
      } else {
        setMessage({ severity: 'error', text: applyErrorMessage(error, items, t) });
      }
    } finally {
      setBusy(false);
    }
  };

  const loading = review === null && !failed;

  return (
    <Dialog
      open
      onClose={busy ? undefined : onClose}
      fullWidth
      maxWidth="md"
      fullScreen={fullScreen}
      aria-labelledby="crop-species-review-title"
    >
      <DialogTitle id="crop-species-review-title" sx={{ overflowWrap: 'anywhere' }}>
        {t(`${PREFIX}.title`)}
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ mt: 1 }}>
          {failed ? (
            <Alert
              severity="error"
              action={<Button color="inherit" size="small" onClick={() => void load()}>{t('common:runtime.retryAction')}</Button>}
            >
              {t(`${PREFIX}.loadError`)}
            </Alert>
          ) : null}
          {loading ? (
            <Box sx={{ display: 'flex', justifyContent: 'center', py: 3 }}>
              <CircularProgress size={28} aria-label={t('common:messages.loading')} />
            </Box>
          ) : null}
          {review && items.length === 0 ? (
            <Typography color="text.secondary">{t(`${PREFIX}.empty`)}</Typography>
          ) : null}
          {items.length > 0 ? (
            <>
              <Typography variant="body2">{t(`${PREFIX}.intro`)}</Typography>
              <Typography variant="body2" color="text.secondary">{t(`${PREFIX}.restorePoint`)}</Typography>
              {message ? <Alert severity={message.severity}>{message.text}</Alert> : null}
              <Stack component="ul" spacing={1.5} sx={{ listStyle: 'none', m: 0, p: 0 }}>
                {items.map((item) => (
                  <CropSpeciesReviewRow
                    key={item.crop_id}
                    item={item}
                    row={rows[item.crop_id]}
                    busy={busy}
                    error={submitAttempted ? rowError(item, rows[item.crop_id], rows) : null}
                    species={species}
                    speciesLoading={speciesLoading}
                    onChange={(update) => setRows((current) => ({
                      ...current,
                      [item.crop_id]: update(current[item.crop_id]),
                    }))}
                    onPickOther={(picked) => pickOther(item, picked)}
                  />
                ))}
              </Stack>
            </>
          ) : null}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap', gap: 1, '& > :not(style) ~ :not(style)': { ml: 0 } }}>
        {items.length > 0 ? (
          <Button
            onClick={() => setRows((current) => applyAllSuggestions(items, current))}
            disabled={busy}
            sx={{ mr: 'auto' }}
          >
            {t(`${PREFIX}.applyAll`)}
          </Button>
        ) : null}
        <Button onClick={onClose} disabled={busy}>{t('common:actions.close')}</Button>
        {items.length > 0 ? (
          <Button variant="contained" onClick={() => void submit()} disabled={busy}>
            {t(`${PREFIX}.submit`)}
          </Button>
        ) : null}
      </DialogActions>
    </Dialog>
  );
}
