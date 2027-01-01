import { useMemo, useState } from 'react';
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControl,
  FormControlLabel,
  IconButton,
  InputLabel,
  MenuItem,
  Select,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import AddOutlinedIcon from '@mui/icons-material/AddOutlined';
import DeleteOutlineOutlinedIcon from '@mui/icons-material/DeleteOutlineOutlined';
import LockOutlinedIcon from '@mui/icons-material/LockOutlined';
import { publicCropAPI } from '../../api/api';
import { SaveErrorAlert } from '../../deployAnnouncement/SaveErrorAlert';
import { extractApiErrorMessage } from '../../api/errors';
import type {
  PublicCrop,
  PublicCropFieldProvenanceStatus,
  PublicCropFieldProvenanceUpdate,
  PublicCropProvenanceSourceKind,
} from '../../api/types';
import { useTranslation } from '../../i18n';
import { publicCropGrowthDurationTypes } from '../../crops/growthDurations';
import { groupLabel } from '../changeProposalReview';
import {
  CURATABLE_PROVENANCE_GROUPS,
  groupHasOwnValue,
  isSafeHttpUrl,
} from '../provenanceGroups';
import { FieldProvenanceIndicator } from './FieldProvenanceIndicator';
import { useMeasurements } from '../../hooks/useMeasurements';

interface SourceDraft {
  title: string;
  url: string;
  kind: PublicCropProvenanceSourceKind;
  note: string;
}

const EMPTY_SOURCE: SourceDraft = {
  title: '',
  url: '',
  kind: 'extension',
  note: '',
};

const SOURCE_KINDS: readonly PublicCropProvenanceSourceKind[] = [
  'reference',
  'extension',
  'trial',
  'seed_supplier',
  'community',
  'other',
];

const PROVENANCE_STATUSES: readonly PublicCropFieldProvenanceStatus[] = [
  'community',
  'reviewed',
  'curated',
];

interface GroupFormState {
  status: PublicCropFieldProvenanceStatus;
  isProtected: boolean;
  scope: string;
  sources: SourceDraft[];
}

function initialGroupFormState(targetCrop: PublicCrop, groupKey: string): GroupFormState {
  const existing = groupKey ? targetCrop.field_provenance?.[groupKey] : undefined;
  if (existing) {
    return {
      status: existing.status ?? 'community',
      isProtected: Boolean(existing.protected),
      scope: existing.scope ?? '',
      sources: (existing.sources ?? []).map((src) => ({
        title: src.title ?? '',
        url: src.url ?? '',
        kind: src.kind ?? 'other',
        note: src.note ?? '',
      })),
    };
  }
  return {
    status: 'reviewed',
    isProtected: false,
    scope: '',
    sources: [],
  };
}

export interface FieldProvenanceDialogProps {
  open: boolean;
  crop: PublicCrop | null;
  speciesCrop?: PublicCrop | null;
  onClose: () => void;
  onSaved: (updated: PublicCrop) => void;
}

function FieldProvenanceDialogBody({
  crop,
  speciesCrop,
  onClose,
  onSaved,
}: {
  crop: PublicCrop;
  speciesCrop?: PublicCrop | null;
  onClose: () => void;
  onSaved: (updated: PublicCrop) => void;
}) {
  const { t } = useTranslation('crops');
  const measurements = useMeasurements();

  const availableGroups = useMemo(
    () => CURATABLE_PROVENANCE_GROUPS.filter((descriptor) => groupHasOwnValue(crop, descriptor)),
    [crop],
  );

  const initialGroup = availableGroups[0]?.key ?? '';
  const initialState = initialGroupFormState(crop, initialGroup);

  const [selectedGroup, setSelectedGroup] = useState<string>(initialGroup);
  const [status, setStatus] = useState<PublicCropFieldProvenanceStatus>(initialState.status);
  const [isProtected, setIsProtected] = useState<boolean>(initialState.isProtected);
  const [scope, setScope] = useState<string>(initialState.scope);
  const [sources, setSources] = useState<SourceDraft[]>(initialState.sources);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const handleGroupChange = (nextGroup: string): void => {
    setSelectedGroup(nextGroup);
    const nextState = initialGroupFormState(crop, nextGroup);
    setStatus(nextState.status);
    setIsProtected(nextState.isProtected);
    setScope(nextState.scope);
    setSources(nextState.sources);
    setError('');
  };

  const handleStatusChange = (nextStatus: PublicCropFieldProvenanceStatus): void => {
    setStatus(nextStatus);
    if (nextStatus === 'community') {
      setIsProtected(false);
    }
  };

  const updateSource = (index: number, patch: Partial<SourceDraft>): void => {
    setSources((prev) => prev.map((item, idx) => (idx === index ? { ...item, ...patch } : item)));
  };

  const removeSource = (index: number): void => {
    setSources((prev) => prev.filter((_, idx) => idx !== index));
  };

  const addSource = (): void => {
    setSources((prev) => (prev.length >= 10 ? prev : [...prev, { ...EMPTY_SOURCE }]));
  };

  const validateSources = (): string | null => {
    for (const src of sources) {
      const title = src.title.trim();
      const url = src.url.trim();
      if (!title && !url) continue;
      if (!title) {
        return t('library.provenance.dialog.sourceTitleRequired');
      }
      if (url && !isSafeHttpUrl(url)) {
        return t('library.provenance.dialog.sourceUrlInvalid');
      }
    }
    return null;
  };

  const submitUpdate = async (payload: PublicCropFieldProvenanceUpdate | null): Promise<void> => {
    if (!selectedGroup) return;
    setSaving(true);
    setError('');
    try {
      const { data } = await publicCropAPI.update(crop.id, {
        base_version: crop.version,
        field_provenance: { [selectedGroup]: payload },
      });
      if ('version' in data) {
        onSaved(data);
        onClose();
      }
    } catch (err) {
      setError(extractApiErrorMessage(err, t, t('library.provenance.dialog.saveError')));
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async (): Promise<void> => {
    const validationError = validateSources();
    if (validationError) {
      setError(validationError);
      return;
    }
    const cleanedSources = sources
      .map((src) => ({
        title: src.title.trim(),
        url: src.url.trim(),
        kind: src.kind,
        note: src.note.trim(),
      }))
      .filter((src) => src.title.length > 0);

    await submitUpdate({
      status,
      protected: status === 'community' ? false : isProtected,
      scope: scope.trim(),
      sources: cleanedSources,
    });
  };

  const handleClear = async (): Promise<void> => {
    await submitUpdate(null);
  };

  const currentOwnEntry = selectedGroup ? crop.field_provenance?.[selectedGroup] : undefined;
  const inheritedSpeciesEntry = crop.variety && selectedGroup && speciesCrop
    ? speciesCrop.field_provenance?.[selectedGroup]
    : undefined;
  const canProtect = status === 'reviewed' || status === 'curated';

  return (
    <>
      <DialogTitle>{t('library.provenance.dialog.title')}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ mt: 1 }}>
          <Typography variant="body2" color="text.secondary">
            {t('library.provenance.dialog.intro')}
          </Typography>

          {error ? <SaveErrorAlert>{error}</SaveErrorAlert> : null}

          {availableGroups.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              {t('library.provenance.dialog.noPopulatedGroups')}
            </Typography>
          ) : (
            <>
              <FormControl fullWidth size="small">
                <InputLabel id="provenance-group-select-label">
                  {t('library.provenance.dialog.fieldGroupLabel')}
                </InputLabel>
                <Select
                  labelId="provenance-group-select-label"
                  value={selectedGroup}
                  label={t('library.provenance.dialog.fieldGroupLabel')}
                  onChange={(event) => handleGroupChange(event.target.value)}
                  disabled={saving}
                >
                  {availableGroups.map((descriptor) => {
                    const entry = crop.field_provenance?.[descriptor.key];
                    const label = groupLabel(descriptor.fields.map(String), t, measurements, publicCropGrowthDurationTypes(crop, speciesCrop));
                    const suffix = entry?.protected ? ` (${t('library.provenance.protected')})` : '';
                    return (
                      <MenuItem key={descriptor.key} value={descriptor.key}>
                        {`${label}${suffix}`}
                      </MenuItem>
                    );
                  })}
                </Select>
              </FormControl>

              {inheritedSpeciesEntry && !currentOwnEntry ? (
                <Box sx={{ p: 1.25, borderRadius: 1, bgcolor: 'action.hover' }}>
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>
                    {t('library.provenance.dialog.speciesContext')}
                  </Typography>
                  <FieldProvenanceIndicator provenance={{ ...inheritedSpeciesEntry, inherited: true }} />
                </Box>
              ) : null}

              <FormControl fullWidth size="small">
                <InputLabel id="provenance-status-select-label">
                  {t('library.provenance.dialog.statusLabel')}
                </InputLabel>
                <Select
                  labelId="provenance-status-select-label"
                  value={status}
                  label={t('library.provenance.dialog.statusLabel')}
                  onChange={(event) => handleStatusChange(event.target.value as PublicCropFieldProvenanceStatus)}
                  disabled={saving}
                >
                  {PROVENANCE_STATUSES.map((option) => (
                    <MenuItem key={option} value={option}>
                      {t(`library.provenance.status.${option}`)}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>

              <FormControlLabel
                control={
                  <Switch
                    checked={canProtect && isProtected}
                    onChange={(event) => setIsProtected(event.target.checked)}
                    disabled={saving || !canProtect}
                  />
                }
                label={
                  <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
                    <LockOutlinedIcon sx={{ fontSize: 16, color: canProtect && isProtected ? 'primary.main' : 'text.secondary' }} />
                    <Typography variant="body2">{t('library.provenance.dialog.protectedLabel')}</Typography>
                  </Stack>
                }
              />
              <Typography variant="caption" color="text.secondary" sx={{ mt: -1.5 }}>
                {canProtect
                  ? t('library.provenance.dialog.protectedHint')
                  : t('library.provenance.dialog.protectedRequiresReviewed')}
              </Typography>

              <TextField
                label={t('library.provenance.dialog.scopeLabel')}
                placeholder={t('library.provenance.dialog.scopePlaceholder')}
                value={scope}
                onChange={(event) => setScope(event.target.value)}
                size="small"
                fullWidth
                disabled={saving}
                slotProps={{ htmlInput: { maxLength: 300 } }}
              />

              <Divider />

              <Stack spacing={1.25}>
                <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
                  <Typography variant="subtitle2">
                    {t('library.provenance.dialog.sourcesHeading')}
                  </Typography>
                  <Button
                    size="small"
                    startIcon={<AddOutlinedIcon />}
                    onClick={addSource}
                    disabled={saving || sources.length >= 10}
                  >
                    {t('library.provenance.dialog.addSource')}
                  </Button>
                </Stack>

                {sources.length === 0 ? (
                  <Typography variant="caption" color="text.secondary">
                    {t('library.provenance.dialog.noSources')}
                  </Typography>
                ) : (
                  sources.map((src, index) => (
                    <Box
                      key={index}
                      sx={{ p: 1.25, border: '1px solid', borderColor: 'divider', borderRadius: 1 }}
                    >
                      <Stack spacing={1}>
                        <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
                          <TextField
                            label={t('library.provenance.dialog.sourceTitle')}
                            value={src.title}
                            onChange={(event) => updateSource(index, { title: event.target.value })}
                            size="small"
                            fullWidth
                            disabled={saving}
                            slotProps={{ htmlInput: { maxLength: 200 } }}
                          />
                          <IconButton
                            size="small"
                            aria-label={t('library.provenance.dialog.removeSource')}
                            onClick={() => removeSource(index)}
                            disabled={saving}
                          >
                            <DeleteOutlineOutlinedIcon fontSize="small" />
                          </IconButton>
                        </Stack>
                        <TextField
                          label={t('library.provenance.dialog.sourceUrl')}
                          value={src.url}
                          onChange={(event) => updateSource(index, { url: event.target.value })}
                          size="small"
                          fullWidth
                          disabled={saving}
                          slotProps={{ htmlInput: { maxLength: 500 } }}
                        />
                        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
                          <FormControl size="small" sx={{ minWidth: 160 }}>
                            <InputLabel id={`provenance-source-kind-${index}`}>
                              {t('library.provenance.dialog.sourceKind')}
                            </InputLabel>
                            <Select
                              labelId={`provenance-source-kind-${index}`}
                              value={src.kind}
                              label={t('library.provenance.dialog.sourceKind')}
                              onChange={(event) => updateSource(index, {
                                kind: event.target.value as PublicCropProvenanceSourceKind,
                              })}
                              disabled={saving}
                            >
                              {SOURCE_KINDS.map((kind) => (
                                <MenuItem key={kind} value={kind}>
                                  {t(`library.provenance.sourceKinds.${kind}`)}
                                </MenuItem>
                              ))}
                            </Select>
                          </FormControl>
                          <TextField
                            label={t('library.provenance.dialog.sourceNote')}
                            value={src.note}
                            onChange={(event) => updateSource(index, { note: event.target.value })}
                            size="small"
                            fullWidth
                            disabled={saving}
                            slotProps={{ htmlInput: { maxLength: 300 } }}
                          />
                        </Stack>
                      </Stack>
                    </Box>
                  ))
                )}
              </Stack>
            </>
          )}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap', gap: 1, '& > :not(style) ~ :not(style)': { ml: 0 } }}>
        {currentOwnEntry ? (
          <Button
            color="warning"
            onClick={() => void handleClear()}
            disabled={saving}
            sx={{ mr: 'auto' }}
          >
            {t('library.provenance.dialog.clearAction')}
          </Button>
        ) : null}
        <Button onClick={onClose} disabled={saving}>
          {t('library.moderation.cancel')}
        </Button>
        <Button
          variant="contained"
          onClick={() => void handleSave()}
          disabled={saving || !selectedGroup}
        >
          {saving ? t('library.moderation.saving') : t('library.provenance.dialog.saveAction')}
        </Button>
      </DialogActions>
    </>
  );
}

/**
 * Moderator tool for managing field-group provenance, curation status, and
 * write protection on a public crop-library entry (#2418).
 */
export function FieldProvenanceDialog({
  open,
  crop,
  speciesCrop,
  onClose,
  onSaved,
}: FieldProvenanceDialogProps) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      fullWidth
      maxWidth="sm"
      data-testid="field-provenance-dialog"
    >
      {open && crop ? (
        <FieldProvenanceDialogBody
          key={`${crop.id}-${crop.version}`}
          crop={crop}
          speciesCrop={speciesCrop}
          onClose={onClose}
          onSaved={onSaved}
        />
      ) : null}
    </Dialog>
  );
}
