import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import type { TFunction } from 'i18next';
import { publicCropAPI } from '../../api/api';
import { extractApiErrorCode } from '../../api/errors';
import type {
  CropSpeciesChange,
  CropSpeciesChangeBlocker,
  CropSpeciesChangePreview,
  CropSpeciesChangePreviewEntry,
  CropSpeciesChangeSpecies,
} from '../../api/types';
import { DisabledActionTooltip } from '../../components/DisabledActionTooltip';
import { useCompactMobileLayout } from '../../hooks/useCompactMobileLayout';
import { ConfirmationDialog } from '../../components/feedback/ConfirmationDialog';
import { useTranslation } from '../../i18n';
import { showGlobalSnackbar } from '../../utils/globalSnackbar';
import { formatPublicCropFieldChanges } from './publicCropLibrary/formatters';
import {
  decodeSpeciesChangeChoice,
  encodeSpeciesChangeChoice,
  formatSpeciesChangeSummary,
  SPECIES_CHANGES_PREFIX,
  speciesChangeSpeciesLabel,
  type SpeciesChangeChoice,
} from './cropSpeciesChangeDisplay';
import { useMeasurements } from '../../hooks/useMeasurements';

const PREFIX = `${SPECIES_CHANGES_PREFIX}.dialog`;
type PendingAction = 'commit' | 'cancel' | 'revert';
type Choices = Record<number, SpeciesChangeChoice>;

function initialChoices(preview: CropSpeciesChangePreview): Choices {
  return Object.fromEntries(preview.entries.map((entry) => [
    entry.public_crop_id,
    encodeSpeciesChangeChoice(entry.action, entry.target_species_id),
  ]));
}

function blockerMessage(
  blocker: CropSpeciesChangeBlocker,
  entries: Map<number, CropSpeciesChangePreviewEntry>,
  species: Map<number, CropSpeciesChangeSpecies>,
  t: TFunction,
): string {
  const entry = blocker.public_crop_id !== undefined ? entries.get(blocker.public_crop_id) : undefined;
  const target = blocker.species_id !== undefined ? species.get(blocker.species_id) : undefined;
  // Two general entries share the blank variety, so their conflict reads differently.
  const code = blocker.code === 'identity_conflict' && entry?.is_general ? 'identity_conflict_general' : blocker.code;
  return t(`${PREFIX}.blockers.${code}`, {
    name: entry?.display_name ?? '',
    species: target ? speciesChangeSpeciesLabel(target) : '',
    defaultValue: t(`${PREFIX}.blockers.unknown`),
  });
}

/** The localized refusal of a mapping that keeps an entry on the species the change retires (#2762). */
function refusedKeepMessage(
  error: unknown,
  entries: Map<number, CropSpeciesChangePreviewEntry>,
  species: Map<number, CropSpeciesChangeSpecies>,
  t: TFunction,
): string | null {
  if (extractApiErrorCode(error) !== 'keep_on_retired_species') return null;
  const data = (error as { response?: { data?: { public_crop_id?: unknown } } }).response?.data;
  const entry = typeof data?.public_crop_id === 'number' ? entries.get(data.public_crop_id) : undefined;
  if (!entry) return t(`${PREFIX}.keepOnRetiredSpecies`);
  return blockerMessage({
    code: 'kept_on_retired_species',
    public_crop_id: entry.public_crop_id,
    species_id: entry.crop_species_id ?? undefined,
  }, entries, species, t);
}

interface EntryCardProps {
  entry: CropSpeciesChangePreviewEntry;
  choice: SpeciesChangeChoice;
  editable: boolean;
  busy: boolean;
  outputs: CropSpeciesChangeSpecies[];
  speciesById: Map<number, CropSpeciesChangeSpecies>;
  /** False when the change retires the entry's species, so it cannot stay there (#2762). */
  canKeep: boolean;
  onChoose: (choice: SpeciesChangeChoice) => void;
}

function choiceLabel(
  choice: SpeciesChangeChoice,
  entry: CropSpeciesChangePreviewEntry,
  speciesById: Map<number, CropSpeciesChangeSpecies>,
  t: TFunction,
): string {
  // A move names its output; "keep" names the input the entry stays on (a merge has several).
  const speciesId = choice.startsWith('move:') ? Number(choice.slice('move:'.length)) : entry.crop_species_id;
  const species = speciesId !== null ? speciesById.get(speciesId) : undefined;
  const action = choice.startsWith('move:') ? 'move' : choice || 'unmapped';
  return t(`${PREFIX}.actions.${action}`, { species: species ? speciesChangeSpeciesLabel(species) : '' });
}

function EntryCard({ entry, choice, editable, busy, outputs, speciesById, canKeep, onChoose }: EntryCardProps) {
  const { t } = useTranslation(['crops', 'common']);
  const measurements = useMeasurements();
  const choices: SpeciesChangeChoice[] = [
    ...(choice === '' ? ['' as const] : []),
    ...outputs.map((output) => `move:${output.id}` as const),
    // A draft mapped before keeping was refused still shows its choice; the preview blocks it.
    ...(canKeep || choice === 'keep' ? ['keep' as const] : []),
    ...(entry.status === 'published' ? ['withdraw' as const] : []),
  ];
  const suggested = entry.suggested_species_id !== null ? speciesById.get(entry.suggested_species_id) : undefined;
  const moving = choice.startsWith('move:');
  const details: string[] = [];
  if (moving && entry.new_display_name !== entry.display_name) {
    details.push(t(`${PREFIX}.newName`, { name: entry.new_display_name }));
  }
  if (entry.general_entry_after) {
    details.push(t(`${PREFIX}.generalAfter`, { name: entry.general_entry_after.display_name }));
  }
  if (entry.imported_crop_count > 0) {
    details.push(t(`${PREFIX}.imported`, { count: entry.imported_crop_count }));
  }
  if (entry.source_crop) {
    details.push(t(`${PREFIX}.sourceCrop`, {
      project: entry.source_crop.project_name,
      crop: entry.source_crop.display_name,
    }));
    const changes = formatPublicCropFieldChanges(entry.source_crop.changed_fields, t, measurements);
    if (changes) details.push(t(`${PREFIX}.sourceCropChanges`, { changes }));
  }
  if (entry.pending_proposal_count > 0) {
    details.push(t(`${PREFIX}.pendingProposals`, { count: entry.pending_proposal_count }));
  }
  if (entry.has_parked_species_correction) {
    details.push(t(`${PREFIX}.parkedCorrection`));
  }

  return (
    <Box
      component="li"
      sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 1.5 }}
      data-testid={`crop-species-change-entry-${entry.public_crop_id}`}
    >
      <Stack
        direction={{ xs: 'column', md: 'row' }}
        spacing={1}
        sx={{ justifyContent: 'space-between', alignItems: { xs: 'stretch', md: 'flex-start' } }}
      >
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 0.5 }}>
            <Typography variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>{entry.display_name}</Typography>
            {entry.is_general ? <Chip size="small" variant="outlined" label={t(`${PREFIX}.general`)} /> : null}
            {entry.status === 'draft' ? <Chip size="small" label={t(`${PREFIX}.draftEntry`)} /> : null}
          </Stack>
          {details.map((detail) => (
            <Typography key={detail} variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
              {detail}
            </Typography>
          ))}
        </Box>
        {editable ? (
          <TextField
            select
            size="small"
            label={t(`${PREFIX}.action`)}
            value={choice}
            disabled={busy}
            onChange={(event) => onChoose(event.target.value as SpeciesChangeChoice)}
            helperText={suggested ? t(`${PREFIX}.suggested`, { species: speciesChangeSpeciesLabel(suggested) }) : undefined}
            sx={{ width: { xs: '100%', md: 320 }, flexShrink: 0 }}
            slotProps={{ select: { displayEmpty: true }, inputLabel: { shrink: true } }}
          >
            {choices.map((option) => (
              <MenuItem key={option || 'unmapped'} value={option}>{choiceLabel(option, entry, speciesById, t)}</MenuItem>
            ))}
          </TextField>
        ) : (
          <Typography variant="body2" sx={{ flexShrink: 0 }}>{choiceLabel(choice, entry, speciesById, t)}</Typography>
        )}
      </Stack>
    </Box>
  );
}

export interface CropSpeciesChangeDialogProps {
  changeId: number;
  formatDate: (value?: string | null) => string;
  onClose: () => void;
  /** Called after the change was saved, committed, reverted or cancelled. */
  onChanged: () => void;
}

/**
 * One crop species change: map each entry, read the preview (what moves, the
 * general entry a variety inherits from afterwards, the projects affected),
 * then commit it in one step. A committed change can be reverted while
 * nothing has been built on it.
 */
export default function CropSpeciesChangeDialog({ changeId, formatDate, onClose, onChanged }: CropSpeciesChangeDialogProps) {
  const { t } = useTranslation(['crops', 'common']);
  // Phone portrait and short phone landscape both get the full screen.
  const fullScreen = useCompactMobileLayout();
  const [change, setChange] = useState<CropSpeciesChange | null>(null);
  const [preview, setPreview] = useState<CropSpeciesChangePreview | null>(null);
  const [choices, setChoices] = useState<Choices>({});
  const [dirty, setDirty] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    Promise.all([publicCropAPI.speciesChange(changeId), publicCropAPI.speciesChangePreview(changeId)])
      .then(([changeResponse, previewResponse]) => {
        if (cancelled) return;
        setChange(changeResponse.data);
        setPreview(previewResponse.data);
        setChoices(initialChoices(previewResponse.data));
        setDirty(false);
        setFailed(false);
      })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [changeId, reloadToken]);

  const reload = useCallback((): void => {
    setFailed(false);
    setReloadToken((value) => value + 1);
  }, []);

  const speciesById = useMemo(() => new Map(
    [...(preview?.input_species ?? []), ...(preview?.output_species ?? [])].map((species) => [species.id, species]),
  ), [preview]);
  const entriesById = useMemo(
    () => new Map((preview?.entries ?? []).map((entry) => [entry.public_crop_id, entry])),
    [preview],
  );

  // A merge or swap retires its inputs that are not also outputs (#2762).
  const retiringInputIds = useMemo(() => {
    if (!preview || (change?.change_type !== 'merge' && change?.change_type !== 'swap')) return new Set<number>();
    const outputIds = new Set(preview.output_species.map((species) => species.id));
    return new Set(preview.input_species.map((species) => species.id).filter((id) => !outputIds.has(id)));
  }, [change?.change_type, preview]);

  const isDraft = change?.status === 'draft';
  const isCommitted = change?.status === 'committed';
  // A swap is applied to linked project crops automatically (#2762); other changes only notify.
  const isSwap = change?.change_type === 'swap';
  const revertBlockers = change?.revert_blockers ?? [];

  const saveMapping = async (): Promise<boolean> => {
    if (!preview) return false;
    setBusy(true);
    try {
      const mapping = Object.entries(choices).map(([publicCropId, choice]) => (
        decodeSpeciesChangeChoice(Number(publicCropId), choice)
      ));
      const response = await publicCropAPI.setSpeciesChangeEntries(changeId, mapping);
      setPreview(response.data);
      setChoices(initialChoices(response.data));
      setDirty(false);
      showGlobalSnackbar({ message: t(`${PREFIX}.mappingSaved`), severity: 'success' });
      onChanged();
      return true;
    } catch (error) {
      showGlobalSnackbar({
        message: refusedKeepMessage(error, entriesById, speciesById, t) ?? t(`${PREFIX}.saveError`),
        severity: 'error',
      });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const runAction = async (action: PendingAction): Promise<void> => {
    setPending(null);
    setBusy(true);
    try {
      if (action === 'commit') await publicCropAPI.commitSpeciesChange(changeId);
      if (action === 'cancel') await publicCropAPI.cancelSpeciesChange(changeId);
      if (action === 'revert') await publicCropAPI.revertSpeciesChange(changeId);
      showGlobalSnackbar({ message: t(`${PREFIX}.${action}Success`), severity: 'success' });
      onChanged();
      if (action === 'cancel') {
        onClose();
        return;
      }
      reload();
    } catch (error) {
      const code = extractApiErrorCode(error);
      // The library moved on since the preview was read: show the current state instead.
      const stale = code === 'species_change_blocked' || code === 'species_change_not_revertible'
        || code?.startsWith('species_change_not_');
      showGlobalSnackbar({ message: t(stale ? `${PREFIX}.stale` : `${PREFIX}.${action}Error`), severity: 'error' });
      reload();
    } finally {
      setBusy(false);
    }
  };

  const busyReason = busy ? t('common:disabledReasons.busy') : '';
  const commitDisabledReason = busyReason
    || (dirty ? t(`${PREFIX}.saveFirst`) : '')
    || (preview && !preview.can_commit ? t(`${PREFIX}.blocked`) : '');
  const revertDisabledReason = busyReason || (revertBlockers.length > 0 ? t(`${PREFIX}.notRevertible`) : '');
  const loading = (change === null || preview === null) && !failed;
  const totals = preview?.totals;

  return (
    <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="md" fullScreen={fullScreen}>
      <DialogTitle sx={{ overflowWrap: 'anywhere' }}>
        {change
          ? t(`${PREFIX}.title`, {
            type: t(`${SPECIES_CHANGES_PREFIX}.types.${change.change_type}`),
            summary: formatSpeciesChangeSummary(change),
          })
          : t(`${SPECIES_CHANGES_PREFIX}.title`)}
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ mt: 1 }}>
          {failed ? (
            <Alert
              severity="error"
              action={<Button color="inherit" size="small" onClick={reload}>{t('common:runtime.retryAction')}</Button>}
            >
              {t(`${PREFIX}.loadError`)}
            </Alert>
          ) : null}
          {loading ? (
            <Box sx={{ display: 'flex', justifyContent: 'center', py: 2 }}>
              <CircularProgress size={24} aria-label={t('common:messages.loading')} />
            </Box>
          ) : null}
          {change && preview && totals ? (
            <>
              <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', rowGap: 0.5, alignItems: 'center' }}>
                <Chip size="small" label={t(`${SPECIES_CHANGES_PREFIX}.statuses.${change.status}`)} />
                <Typography variant="body2" color="text.secondary">
                  {change.committed_at
                    ? t(`${PREFIX}.committedBy`, {
                      date: formatDate(change.committed_at),
                      user: change.committed_by || t('library.anonymousAuthor'),
                    })
                    : t(`${PREFIX}.createdBy`, {
                      date: formatDate(change.created_at),
                      user: change.created_by || t('library.anonymousAuthor'),
                    })}
                </Typography>
              </Stack>
              {change.reason ? (
                <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                  {change.reason}
                </Typography>
              ) : null}
              <Typography variant="body2" data-testid="crop-species-change-totals">
                {t(`${PREFIX}.totals`, {
                  moved: totals.moved,
                  withdrawn: totals.withdrawn,
                  kept: totals.kept,
                  unmapped: totals.unmapped,
                })}
                {' '}
                {t(`${PREFIX}.projects`, { projects: totals.projects, crops: totals.imported_crops })}
              </Typography>
              {isDraft ? (
                <Alert severity="info">{t(`${PREFIX}.${isSwap ? 'projectsFollowSwap' : 'projectsKeepCrops'}`)}</Alert>
              ) : null}
              {isDraft && preview.blockers.length > 0 ? (
                <Alert severity="warning" data-testid="crop-species-change-blockers">
                  <Typography variant="body2" sx={{ fontWeight: 600 }}>{t(`${PREFIX}.blockersTitle`)}</Typography>
                  <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
                    {preview.blockers.map((blocker, index) => (
                      <li key={`${blocker.code}-${blocker.public_crop_id ?? blocker.species_id ?? index}`}>
                        {blockerMessage(blocker, entriesById, speciesById, t)}
                      </li>
                    ))}
                  </Box>
                </Alert>
              ) : null}
              {isCommitted && revertBlockers.length > 0 ? (
                <Alert severity="info" data-testid="crop-species-change-revert-blockers">
                  <Typography variant="body2" sx={{ fontWeight: 600 }}>{t(`${PREFIX}.revertBlockersTitle`)}</Typography>
                  <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
                    {revertBlockers.map((blocker, index) => (
                      <li key={`${blocker.code}-${blocker.public_crop_id ?? index}`}>
                        {blockerMessage(blocker, entriesById, speciesById, t)}
                      </li>
                    ))}
                  </Box>
                </Alert>
              ) : null}
              {preview.entries.length === 0 ? (
                <Typography color="text.secondary">{t(`${PREFIX}.noEntries`)}</Typography>
              ) : (
                <Stack spacing={1} component="ul" sx={{ listStyle: 'none', p: 0, m: 0 }}>
                  {preview.entries.map((entry) => (
                    <EntryCard
                      key={entry.public_crop_id}
                      entry={entry}
                      choice={choices[entry.public_crop_id] ?? ''}
                      editable={isDraft}
                      busy={busy}
                      outputs={preview.output_species}
                      speciesById={speciesById}
                      canKeep={!retiringInputIds.has(entry.crop_species_id ?? -1)}
                      onChoose={(choice) => {
                        setChoices((previous) => ({ ...previous, [entry.public_crop_id]: choice }));
                        setDirty(true);
                      }}
                    />
                  ))}
                </Stack>
              )}
            </>
          ) : null}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap', gap: 1, '& > :not(style) ~ :not(style)': { ml: 0 } }}>
        {isDraft ? (
          <Button color="error" onClick={() => setPending('cancel')} disabled={busy} sx={{ mr: 'auto' }}>
            {t(`${PREFIX}.cancelDraft`)}
          </Button>
        ) : null}
        <Button onClick={onClose} disabled={busy}>{t('common:actions.close')}</Button>
        {isDraft ? (
          <>
            <DisabledActionTooltip title={busyReason}>
              <Button variant="outlined" disabled={busy} onClick={() => void saveMapping()}>
                {t(`${PREFIX}.saveMapping`)}
              </Button>
            </DisabledActionTooltip>
            <DisabledActionTooltip title={commitDisabledReason}>
              <Button variant="contained" disabled={commitDisabledReason !== ''} onClick={() => setPending('commit')}>
                {t(`${PREFIX}.commit`)}
              </Button>
            </DisabledActionTooltip>
          </>
        ) : null}
        {isCommitted ? (
          <DisabledActionTooltip title={revertDisabledReason}>
            <Button
              variant="contained"
              color="warning"
              disabled={revertDisabledReason !== ''}
              onClick={() => setPending('revert')}
            >
              {t(`${PREFIX}.revert`)}
            </Button>
          </DisabledActionTooltip>
        ) : null}
      </DialogActions>
      <ConfirmationDialog
        open={pending !== null}
        title={pending ? t(`${PREFIX}.confirm.${pending}.title`) : ''}
        message={pending ? t(`${PREFIX}.confirm.${pending}.${isSwap ? 'messageSwap' : 'message'}`, {
          moved: totals?.moved ?? 0,
          withdrawn: totals?.withdrawn ?? 0,
          projects: totals?.projects ?? 0,
        }) : ''}
        cancelLabel={t('library.moderation.cancel')}
        confirmLabel={pending ? t(`${PREFIX}.confirm.${pending}.confirm`) : ''}
        onCancel={() => setPending(null)}
        onConfirm={() => { if (pending) void runAction(pending); }}
      />
    </Dialog>
  );
}
