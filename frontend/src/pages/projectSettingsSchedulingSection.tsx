import { Alert, Box, Button, FormControlLabel, InputAdornment, Stack, Switch, TextField, Typography } from '@mui/material';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { projectAPI, type ProjectSchedulingSettings } from '../api/api';
import { DisabledActionTooltip } from '../components/DisabledActionTooltip';
import { compactFieldSx } from '../components/forms/formLayout';
import { SettingsSection } from '../components/settings/SettingsSection';
import { settingsActionButtonSx, settingsFlatAlertSx } from '../components/settings/settingsStyles';
import { useTranslation } from '../i18n';
import { focusFirstInvalidField } from '../utils/formValidation';
import { showGlobalSnackbar } from '../utils/globalSnackbar';

const MAX_MIN_DAYS = 365;

const DEFAULT_SETTINGS: ProjectSchedulingSettings = {
  allow_succession_during_harvest: true,
  succession_min_days_after_harvest_start: 14,
  confirm_crop_library_changes: false,
};

const parseMinDays = (value: string): number | null => {
  if (!/^\d+$/.test(value.trim())) {
    return null;
  }
  const days = Number(value.trim());
  return days <= MAX_MIN_DAYS ? days : null;
};

interface ProjectSettingsSchedulingSectionProps {
  id: string;
  projectId: number;
  canEdit: boolean;
}

/**
 * "Anbauplanung": whether a follow-up crop may take over a bed during the
 * harvest phase of the previous crop, and how many days after its harvest
 * start (docs/bed-occupancy.md). The plans recompute their overlap infos on
 * every load, so nothing else has to refresh after saving. Also whether a crop
 * species swap of the crop library waits for the project's crop species review
 * instead of applying itself (docs/crop-library-architecture.md, "Project review").
 */
export function ProjectSettingsSchedulingSection({ id, projectId, canEdit }: ProjectSettingsSchedulingSectionProps) {
  const { t } = useTranslation(['projectInvitations', 'common']);
  const [saved, setSaved] = useState<ProjectSchedulingSettings>(DEFAULT_SETTINGS);
  const [allowDraft, setAllowDraft] = useState(DEFAULT_SETTINGS.allow_succession_during_harvest);
  const [minDaysDraft, setMinDaysDraft] = useState(String(DEFAULT_SETTINGS.succession_min_days_after_harvest_start));
  const [confirmLibraryDraft, setConfirmLibraryDraft] = useState(DEFAULT_SETTINGS.confirm_crop_library_changes);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invalidFocusSeq, setInvalidFocusSeq] = useState(0);
  const isSavingRef = useRef(false);
  const minDaysFieldRef = useRef<HTMLDivElement | null>(null);
  const minDaysInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (invalidFocusSeq === 0) {
      return;
    }
    focusFirstInvalidField([{ focusTarget: minDaysInputRef.current, scrollTarget: minDaysFieldRef.current }]);
  }, [invalidFocusSeq]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { data } = await projectAPI.get(projectId);
        if (cancelled) {
          return;
        }
        const loaded = {
          allow_succession_during_harvest: data.allow_succession_during_harvest,
          succession_min_days_after_harvest_start: data.succession_min_days_after_harvest_start,
          confirm_crop_library_changes: data.confirm_crop_library_changes === true,
        };
        setSaved(loaded);
        setAllowDraft(loaded.allow_succession_during_harvest);
        setMinDaysDraft(String(loaded.succession_min_days_after_harvest_start));
        setConfirmLibraryDraft(loaded.confirm_crop_library_changes);
        setError(null);
      } catch {
        if (!cancelled) {
          setError(t('scheduling.loadError'));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, t]);

  const minDays = parseMinDays(minDaysDraft);
  const minDaysInvalid = allowDraft && minDays === null;
  const hasChanges = allowDraft !== saved.allow_succession_during_harvest
    || minDaysDraft.trim() !== String(saved.succession_min_days_after_harvest_start)
    || confirmLibraryDraft !== saved.confirm_crop_library_changes;
  const disabledReason = isSaving
    ? t('common:disabledReasons.busy')
    : !hasChanges
      ? t('common:disabledReasons.noChanges')
      : '';

  const handleCancel = (): void => {
    setAllowDraft(saved.allow_succession_during_harvest);
    setMinDaysDraft(String(saved.succession_min_days_after_harvest_start));
    setConfirmLibraryDraft(saved.confirm_crop_library_changes);
    setError(null);
  };

  const handleSave = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!canEdit || isSavingRef.current || !hasChanges) {
      return;
    }
    if (minDaysInvalid) {
      setInvalidFocusSeq((seq) => seq + 1);
      return;
    }
    const next: ProjectSchedulingSettings = {
      allow_succession_during_harvest: allowDraft,
      // A switched-off rule keeps its last valid gap for when it is switched on again.
      succession_min_days_after_harvest_start: minDays ?? saved.succession_min_days_after_harvest_start,
      confirm_crop_library_changes: confirmLibraryDraft,
    };
    isSavingRef.current = true;
    setIsSaving(true);
    setError(null);
    try {
      await projectAPI.update(projectId, next);
      setSaved(next);
      setMinDaysDraft(String(next.succession_min_days_after_harvest_start));
      showGlobalSnackbar({ message: t('general.saved'), severity: 'success' });
    } catch {
      setError(t('general.saveError'));
    } finally {
      isSavingRef.current = false;
      setIsSaving(false);
    }
  };

  const minDaysField = (
    <TextField
      ref={minDaysFieldRef}
      inputRef={minDaysInputRef}
      label={t('scheduling.minDays')}
      value={minDaysDraft}
      onChange={(event) => setMinDaysDraft(event.target.value)}
      disabled={!canEdit || isSaving || !allowDraft}
      error={minDaysInvalid}
      helperText={minDaysInvalid ? t('scheduling.minDaysInvalid') : undefined}
      sx={compactFieldSx}
      slotProps={{
        htmlInput: { inputMode: 'numeric', 'data-testid': 'succession-min-days-input' },
        input: { endAdornment: <InputAdornment position="end">{t('scheduling.daysUnit')}</InputAdornment> },
      }}
    />
  );

  return (
    <SettingsSection
      id={id}
      title={t('scheduling.title')}
      actions={canEdit ? (
        <>
          <DisabledActionTooltip title={disabledReason}>
            <Button
              type="button"
              onClick={handleCancel}
              disabled={isSaving || !hasChanges}
              aria-label={t('scheduling.cancelAriaLabel')}
              sx={settingsActionButtonSx}
            >
              {t('general.cancel')}
            </Button>
          </DisabledActionTooltip>
          <DisabledActionTooltip title={disabledReason}>
            <Button
              type="submit"
              form="project-scheduling-form"
              variant="contained"
              disabled={isSaving || !hasChanges}
              aria-label={t('scheduling.saveAriaLabel')}
              sx={settingsActionButtonSx}
            >
              {t('general.save')}
            </Button>
          </DisabledActionTooltip>
        </>
      ) : undefined}
    >
      <Stack
        component="form"
        id="project-scheduling-form"
        noValidate
        spacing={2}
        onSubmit={(event) => void handleSave(event)}
      >
        <FormControlLabel
          control={(
            <Switch
              checked={allowDraft}
              onChange={(event) => setAllowDraft(event.target.checked)}
              disabled={!canEdit || isSaving}
            />
          )}
          label={t('scheduling.allowSuccession')}
        />
        <Box>
          <DisabledActionTooltip title={allowDraft ? '' : t('scheduling.minDaysDisabled')}>
            {minDaysField}
          </DisabledActionTooltip>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
            {t('scheduling.minDaysHelp')}
          </Typography>
        </Box>
        <Stack component="fieldset" spacing={1} sx={{ border: 0, p: 0, m: 0, minWidth: 0 }}>
          <Typography component="legend" variant="subtitle2" sx={{ mb: 1 }}>{t('cropLibrary.title')}</Typography>
          <FormControlLabel
            control={(
              <Switch
                checked={confirmLibraryDraft}
                onChange={(event) => setConfirmLibraryDraft(event.target.checked)}
                disabled={!canEdit || isSaving}
                slotProps={{ input: { 'aria-describedby': 'project-crop-library-confirm-help' } }}
              />
            )}
            label={t('cropLibrary.confirmChanges')}
          />
          <Typography id="project-crop-library-confirm-help" variant="body2" color="text.secondary">
            {t('cropLibrary.confirmChangesHelp')}
          </Typography>
        </Stack>
        {error ? <Alert severity="error" sx={settingsFlatAlertSx}>{error}</Alert> : null}
      </Stack>
    </SettingsSection>
  );
}
