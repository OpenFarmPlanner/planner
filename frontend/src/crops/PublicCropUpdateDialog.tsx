/**
 * The pending public-library update diff/apply dialog for a linked project crop.
 *
 * It is opened from the badge-row library action when the library is ahead of
 * the local copy (`CropLibraryActionButton`, state "pullUpdate", or the
 * "Update abgelehnt" chip after a decision), from the crop library and from the
 * bulk-import preview. The dialog offers three outcomes: applying the update
 * ("Übernehmen"), declining it for exactly this public version ("Ablehnen",
 * which changes nothing locally and retires the "Kultur aktualisieren" button
 * until the public entry changes again), and closing without deciding
 * ("Abbrechen", which stores nothing at all).
 *
 * The values are reviewed in the shared `PublicCropSyncPanel`, as in the sync
 * dialog, but with two columns: "Bibliothek" and "Nur lokal". Sharing is not
 * offered here, because the newer library version is reviewed first. One list
 * holds every differing field and every pinned field the library changed.
 * "Nur lokal" keeps the project value and pins the field; "Bibliothek" on a
 * pinned field releases the pin. The library value is preselected unless it is
 * empty, the field is already pinned or a moderator did not accept the project
 * value, so confirming never replaces one of those by itself
 * (`publicCropUpdateChoices.ts`).
 */

import { useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import { useTranslation } from '../i18n';
import { wholeWordWrapSx } from '../components/text/wholeWordWrapStyles';
import { DisabledActionTooltip } from '../components/DisabledActionTooltip';
import type { Crop } from '../api/types';
import { formatPublicCropValue } from '../crop-library/components/publicCropLibrary/formatters';
import { getCropDisplayName } from './cropDisplay';
import { PublicCropSyncPanel } from './PublicCropSyncPanel';
import type { PublicCropSyncChoices } from './publicCropSync';
import {
  buildDefaultPublicUpdateChoices,
  buildPublicUpdateDecision,
  buildPublicUpdateRows,
  getPublicUpdateOwnValueFields,
  splitPublicUpdateChoices,
} from './publicCropUpdateChoices';
import type { PublicCropUpdateController } from './usePublicCropUpdate';
import { useMeasurements } from '../hooks/useMeasurements';
import { splitRoundingDifferences } from './cropMeasurements';
import { cropGrowthDurationTypes } from './growthDurations';

interface PublicCropUpdateDialogProps {
  crop: Crop;
  controller: PublicCropUpdateController;
}

export function PublicCropUpdateDialog({ crop, controller }: PublicCropUpdateDialogProps) {
  const { t } = useTranslation(['crops', 'common']);
  const measurements = useMeasurements();
  const theme = useTheme();
  const fullScreen = useMediaQuery(theme.breakpoints.down('sm'));
  const {
    update,
    isApplying,
    isRejecting,
    closeDiff,
    applyUpdate,
    rejectUpdate,
  } = controller;

  const varietyChange = update?.changes?.find((change) => change.field === 'variety');
  const isBusy = isApplying || isRejecting;
  const { visible: rows } = useMemo(
    () => splitRoundingDifferences(buildPublicUpdateRows(update), measurements), [measurements, update],
  );
  const ownValueFields = useMemo(() => getPublicUpdateOwnValueFields(update), [update]);
  // The user's choices belong to one loaded diff: a reopened dialog starts from
  // the preselection again.
  const [edited, setEdited] = useState<{ update: typeof update; choices: PublicCropSyncChoices }>({
    update: null,
    choices: {},
  });
  if (update === null && edited.update !== null) {
    setEdited({ update: null, choices: {} });
  }
  const choices = useMemo(
    () => (edited.update === update ? edited.choices : buildDefaultPublicUpdateChoices(rows)),
    [edited, update, rows],
  );
  const { libraryFields, localFields, skippedFields, replacedOwnCount } = splitPublicUpdateChoices(rows, choices, ownValueFields);
  const applyPart = libraryFields.length
    ? t('library.publicUpdate.summaryApply', { count: libraryFields.length })
    : null;
  const summary = [
    applyPart && replacedOwnCount
      ? t('library.publicUpdate.summaryApplyWithOwn', {
        apply: applyPart,
        own: t('library.publicUpdate.summaryReplacesOwn', { count: replacedOwnCount }),
      })
      : applyPart,
    localFields.length ? t('library.sync.summaryLocal', { count: localFields.length }) : null,
    skippedFields.length ? t('library.sync.summarySkippedPull', { count: skippedFields.length }) : null,
  ]
    .filter((part): part is string => part !== null)
    .map((part) => t('library.publicUpdate.summarySingle', { part }))
    .join(' ');

  return (
    <Dialog open={update !== null} onClose={closeDiff} maxWidth="sm" fullWidth fullScreen={fullScreen}>
      <DialogTitle>{t('library.publicUpdate.dialogTitle')}</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2.25} sx={{ pt: 0.5 }}>
          <Typography variant="body1" color="text.secondary" sx={wholeWordWrapSx}>
            {t('library.publicUpdate.dialogDescription', {
              name: update?.public_crop_name ?? getCropDisplayName(crop),
            })}
          </Typography>

          {update?.is_rejected ? (
            <Alert severity="info" data-testid="crop-public-update-rejected-hint">
              {t('library.publicUpdate.rejectedHint')}
            </Alert>
          ) : null}

          {varietyChange ? (
            <Alert severity="info" sx={wholeWordWrapSx} data-testid="crop-public-update-variety-change">
              {t('library.importConflictDialog.varietyRenamed', {
                from: formatPublicCropValue('variety', varietyChange.local_value, t, measurements),
                to: formatPublicCropValue('variety', varietyChange.public_value, t, measurements),
              })}
            </Alert>
          ) : null}

          {rows.length ? (
            <PublicCropSyncPanel
              changes={rows}
              moderatorNotes={update?.moderator_notes}
              choices={choices}
              onChoicesChange={(next) => setEdited({ update, choices: next })}
              requiresModeration={false}
              cropValues={{ ...crop, cultivation_types: cropGrowthDurationTypes(crop) }}
              disabled={isBusy}
              allowLocal
              allowShare={false}
              summary={summary}
            />
          ) : null}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5, pt: 1, flexWrap: 'wrap', gap: 1 }}>
        {/* autoFocus on cancel so a reflexive Enter never replaces local values. */}
        <DisabledActionTooltip title={isBusy ? t('common:disabledReasons.busy') : ''}>
          <Button autoFocus variant="outlined" onClick={closeDiff} disabled={isBusy}>
            {t('common:actions.cancel')}
          </Button>
        </DisabledActionTooltip>
        <DisabledActionTooltip
          title={isBusy
            ? t('common:disabledReasons.busy')
            : update?.is_rejected
              ? t('disabledReasons.alreadyRejected')
              : ''}
        >
          <Button
            variant="outlined"
            color="inherit"
            onClick={rejectUpdate}
            disabled={isBusy || update?.is_rejected}
            loading={isRejecting}
            loadingPosition="start"
          >
            <span>
              {isRejecting ? t('library.publicUpdate.rejecting') : t('library.publicUpdate.reject')}
            </span>
          </Button>
        </DisabledActionTooltip>
        <DisabledActionTooltip title={isBusy ? t('common:disabledReasons.busy') : ''}>
          <Button
            variant="contained"
            onClick={() => applyUpdate(buildPublicUpdateDecision(rows, choices))}
            disabled={isBusy}
            loading={isApplying}
            loadingPosition="start"
          >
            <span>
              {isApplying ? t('library.publicUpdate.applying') : t('library.publicUpdate.apply')}
            </span>
          </Button>
        </DisabledActionTooltip>
      </DialogActions>
    </Dialog>
  );
}
