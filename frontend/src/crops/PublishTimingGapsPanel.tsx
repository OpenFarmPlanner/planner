import { Alert, Stack, TextField, Typography } from '@mui/material';
import type { TFunction } from 'i18next';
import type { PublishPublicCropPreview } from '../api/types';
import { YearlessDateField } from '../components/inputs/YearlessDateField';
import { resolveLocaleFromLanguage } from '../utils/numberLocalization';
import { INVALID_HARVEST_DATE_DRAFT, splitAnnualHarvestWindow } from './annualHarvestWindow';
import {
  INLINE_REQUIRED_FIELD_KEYS,
  type PublishInlineFieldDrafts,
  type PublishInlineFieldKey,
} from './publishInlineFields';

type MissingFieldItem = PublishPublicCropPreview['missing_required_fields'][number];

interface PublishTimingGapsPanelProps {
  requiredFields: readonly MissingFieldItem[];
  stillMissingRequiredFields: readonly MissingFieldItem[];
  drafts: PublishInlineFieldDrafts;
  errors: Readonly<Record<string, string>>;
  disabled?: boolean;
  language?: string;
  t: TFunction;
  onChange: (field: PublishInlineFieldKey, value: string) => void;
}

export function PublishTimingGapsPanel({
  requiredFields,
  stillMissingRequiredFields,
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

  const requiredHelper = t('library.publishWizard.requiredFieldHelper');

  const renderFieldInput = (item: MissingFieldItem) => {
    switch (item.field) {
      case 'growth_duration_days':
        return (
          <TextField
            key={item.field}
            size="small"
            fullWidth
            type="number"
            required
            label={t('form.growthDurationDays')}
            placeholder={t('form.growthDurationDaysPlaceholder')}
            value={drafts.growth_duration_days ?? ''}
            onChange={(event) => onChange('growth_duration_days', event.target.value)}
            error={Boolean(errors.growth_duration_days)}
            helperText={errors.growth_duration_days ?? requiredHelper}
            disabled={disabled}
            slotProps={{
              inputLabel: { shrink: true },
              htmlInput: { min: 1, step: 1, inputMode: 'numeric' },
            }}
          />
        );
      case 'annual_harvest_window': {
        const yearlessProps = {
          sx: { flex: 1 },
          required: true,
          size: 'small' as const,
          locale: resolveLocaleFromLanguage(language),
          monthLabel: t('annualHarvest.pickerMonth'),
          daysLabel: t('annualHarvest.pickerDays'),
        };
        return (
          <Stack key={item.field} spacing={0.5}>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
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
            <Typography variant="caption" color="text.secondary" sx={{ mx: 1.75 }}>
              {requiredHelper}
            </Typography>
          </Stack>
        );
      }
      default:
        return null;
    }
  };

  const editableRequired = requiredFields.filter((item) => INLINE_REQUIRED_FIELD_KEYS.has(item.field));
  const otherMissing = stillMissingRequiredFields.filter((item) => !INLINE_REQUIRED_FIELD_KEYS.has(item.field));

  if (!editableRequired.length && !otherMissing.length) {
    return null;
  }

  return (
    <Stack spacing={1.5}>
      {otherMissing.length > 0 ? (
        <Alert severity="warning" data-testid="publish-required-gaps-alert">
          {t('library.publishWizard.requiredFieldsBlocking', {
            fields: otherMissing.map((item) => t(item.label_key)).join(', '),
          })}
        </Alert>
      ) : null}
      {editableRequired.map(renderFieldInput)}
    </Stack>
  );
}
