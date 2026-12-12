import { Alert, Stack, TextField, Typography } from '@mui/material';
import type { TFunction } from 'i18next';
import type { PublishPublicCropPreview } from '../api/types';
import { YearlessDateField } from '../components/inputs/YearlessDateField';
import { resolveLocaleFromLanguage } from '../utils/numberLocalization';
import { INVALID_HARVEST_DATE_DRAFT, splitAnnualHarvestWindow } from './annualHarvestWindow';
import type { PublishInlineFieldDrafts, PublishInlineFieldKey } from './publishInlineFields';

type MissingFieldItem = PublishPublicCropPreview['missing_required_fields'][number];

const EDITABLE_FIELD_KEYS: ReadonlySet<string> = new Set<PublishInlineFieldKey>([
  'growth_duration_days',
  'harvest_duration_days',
  'standing_time_years',
  'annual_harvest_window',
]);

interface PublishTimingGapsPanelProps {
  requiredFields: readonly MissingFieldItem[];
  stillMissingRequiredFields: readonly MissingFieldItem[];
  recommendedFields: readonly MissingFieldItem[];
  drafts: PublishInlineFieldDrafts;
  errors: Readonly<Record<string, string>>;
  disabled?: boolean;
  language?: string;
  t: TFunction;
  onChange: (field: PublishInlineFieldKey, value: string) => void;
}

const inputSurfaceSx = {
  '& .MuiInputBase-root': { bgcolor: 'background.paper' },
};

export function PublishTimingGapsPanel({
  requiredFields,
  stillMissingRequiredFields,
  recommendedFields,
  drafts,
  errors,
  disabled = false,
  language,
  t,
  onChange,
}: PublishTimingGapsPanelProps) {
  const [windowStart, windowEnd] = splitAnnualHarvestWindow(drafts.annual_harvest_window ?? '');
  const updateAnnualWindow = (nextStart: string, nextEnd: string) => {
    onChange('annual_harvest_window', nextStart || nextEnd ? `${nextStart}/${nextEnd}` : '');
  };

  const renderFieldInput = (item: MissingFieldItem) => {
    switch (item.field) {
      case 'growth_duration_days':
        return (
          <TextField
            key={item.field}
            size="small"
            fullWidth
            type="number"
            sx={inputSurfaceSx}
            label={t('form.growthDurationDays')}
            placeholder={t('form.growthDurationDaysPlaceholder')}
            value={drafts.growth_duration_days ?? ''}
            onChange={(event) => onChange('growth_duration_days', event.target.value)}
            error={Boolean(errors.growth_duration_days)}
            helperText={errors.growth_duration_days}
            disabled={disabled}
            slotProps={{
              inputLabel: { shrink: true },
              htmlInput: { min: 1, step: 1, inputMode: 'numeric' },
            }}
          />
        );
      case 'harvest_duration_days':
        return (
          <TextField
            key={item.field}
            size="small"
            fullWidth
            type="number"
            sx={inputSurfaceSx}
            label={t('form.harvestDurationDays')}
            placeholder={t('form.harvestDurationDaysPlaceholder')}
            value={drafts.harvest_duration_days ?? ''}
            onChange={(event) => onChange('harvest_duration_days', event.target.value)}
            error={Boolean(errors.harvest_duration_days)}
            helperText={errors.harvest_duration_days}
            disabled={disabled}
            slotProps={{
              inputLabel: { shrink: true },
              htmlInput: { min: 0, step: 1, inputMode: 'numeric' },
            }}
          />
        );
      case 'standing_time_years':
        return (
          <TextField
            key={item.field}
            size="small"
            fullWidth
            type="number"
            sx={inputSurfaceSx}
            label={t('siteHealth.fields.standing_time_years')}
            value={drafts.standing_time_years ?? ''}
            onChange={(event) => onChange('standing_time_years', event.target.value)}
            error={Boolean(errors.standing_time_years)}
            helperText={errors.standing_time_years}
            disabled={disabled}
            slotProps={{
              inputLabel: { shrink: true },
              htmlInput: { min: 1, step: 1, inputMode: 'numeric' },
            }}
          />
        );
      case 'annual_harvest_window': {
        const yearlessProps = {
          sx: { flex: 1, ...inputSurfaceSx },
          size: 'small' as const,
          locale: resolveLocaleFromLanguage(language),
          monthLabel: t('annualHarvest.pickerMonth'),
          daysLabel: t('annualHarvest.pickerDays'),
        };
        return (
          <Stack
            key={item.field}
            direction={{ xs: 'column', sm: 'row' }}
            spacing={1.5}
          >
            <YearlessDateField
              {...yearlessProps}
              label={t('annualHarvest.start')}
              pickerLabel={t('annualHarvest.openStartPicker')}
              value={windowStart === INVALID_HARVEST_DATE_DRAFT ? null : windowStart}
              onChange={(value) => updateAnnualWindow(value ?? INVALID_HARVEST_DATE_DRAFT, windowEnd)}
              error={errors['annual_harvest_window.start']}
              disabled={disabled}
            />
            <YearlessDateField
              {...yearlessProps}
              label={t('annualHarvest.end')}
              pickerLabel={t('annualHarvest.openEndPicker')}
              value={windowEnd === INVALID_HARVEST_DATE_DRAFT ? null : windowEnd}
              onChange={(value) => updateAnnualWindow(windowStart, value ?? INVALID_HARVEST_DATE_DRAFT)}
              error={errors['annual_harvest_window.end']}
              disabled={disabled}
            />
          </Stack>
        );
      }
      default:
        return null;
    }
  };

  const editableRequired = requiredFields.filter((item) => EDITABLE_FIELD_KEYS.has(item.field));
  const editableRecommended = recommendedFields.filter((item) => EDITABLE_FIELD_KEYS.has(item.field));

  if (!requiredFields.length && !editableRecommended.length) {
    return null;
  }

  return (
    <Stack spacing={1.5}>
      {requiredFields.length > 0 ? (
        <Alert
          severity={stillMissingRequiredFields.length > 0 ? 'warning' : 'success'}
          data-testid="publish-required-gaps-alert"
          sx={{ '& .MuiAlert-message': { width: '100%' } }}
        >
          <Typography variant="body2">
            {stillMissingRequiredFields.length > 0
              ? t('library.publishWizard.requiredFieldsBlocking', {
                fields: stillMissingRequiredFields.map((item) => t(item.label_key)).join(', '),
              })
              : t('library.publishWizard.requiredComplete')}
          </Typography>
          {editableRequired.length > 0 ? (
            <Stack spacing={1.5} sx={{ mt: 1.5 }}>
              {editableRequired.map(renderFieldInput)}
            </Stack>
          ) : null}
        </Alert>
      ) : null}

      {editableRecommended.length > 0 ? (
        <Alert
          severity="info"
          data-testid="publish-recommended-gaps-alert"
          sx={{ '& .MuiAlert-message': { width: '100%' } }}
        >
          <Typography variant="body2">
            {t('library.publishWizard.recommendedFieldsInfo')}
          </Typography>
          <Stack spacing={1.5} sx={{ mt: 1.5 }}>
            {editableRecommended.map(renderFieldInput)}
          </Stack>
        </Alert>
      ) : null}
    </Stack>
  );
}
