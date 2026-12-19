import { useId, type RefObject } from 'react';
import { Alert, Box, FormHelperText, Stack, TextField, Typography } from '@mui/material';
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
  showRequiredErrors?: boolean;
  disabled?: boolean;
  language?: string;
  t: TFunction;
  onChange: (field: PublishInlineFieldKey, value: string) => void;
  containerRef?: RefObject<HTMLDivElement | null>;
}

export function PublishTimingGapsPanel({
  requiredFields,
  stillMissingRequiredFields,
  drafts,
  errors,
  showRequiredErrors = false,
  disabled = false,
  language,
  t,
  onChange,
  containerRef,
}: PublishTimingGapsPanelProps) {
  const idPrefix = useId();
  const [windowStart, windowEnd] = splitAnnualHarvestWindow(drafts.annual_harvest_window ?? '');
  const updateAnnualWindow = (nextStart: string, nextEnd: string) => {
    onChange('annual_harvest_window', nextStart || nextEnd ? `${nextStart}/${nextEnd}` : '');
  };

  const requiredHelper = t('library.publishWizard.requiredFieldHelper');
  const stillMissingSet = new Set(stillMissingRequiredFields.map((item) => item.field));

  const renderFieldInput = (item: MissingFieldItem) => {
    switch (item.field) {
      case 'growth_duration_days': {
        const growthMissing = showRequiredErrors && stillMissingSet.has('growth_duration_days') && !(drafts.growth_duration_days ?? '').trim();
        const growthError = errors.growth_duration_days
          ?? (growthMissing ? t('library.publishWizard.requiredFieldErrors.growth_duration_days') : undefined);
        const inputId = `${idPrefix}-growth`;
        const errorId = `${inputId}-error`;
        const hintId = `${inputId}-hint`;
        return (
          <Box key={item.field} data-invalid-scroll-target={growthError ? 'true' : undefined}>
            <TextField
              id={inputId}
              size="small"
              fullWidth
              type="number"
              required
              label={t('form.growthDurationDays')}
              placeholder={t('form.growthDurationDaysPlaceholder')}
              value={drafts.growth_duration_days ?? ''}
              onChange={(event) => onChange('growth_duration_days', event.target.value)}
              error={Boolean(growthError)}
              disabled={disabled}
              slotProps={{
                inputLabel: { shrink: true },
                htmlInput: {
                  min: 1,
                  step: 1,
                  inputMode: 'numeric',
                  'aria-describedby': growthError ? `${errorId} ${hintId}` : hintId,
                },
              }}
            />
            {growthError ? (
              <FormHelperText id={errorId} error sx={{ mx: 1.75 }}>
                {growthError}
              </FormHelperText>
            ) : null}
            <FormHelperText id={hintId} sx={{ mx: 1.75 }}>
              {requiredHelper}
            </FormHelperText>
          </Box>
        );
      }
      case 'annual_harvest_window': {
        const windowMissing = showRequiredErrors && stillMissingSet.has('annual_harvest_window');
        const startError = errors['annual_harvest_window.start']
          ?? (windowMissing && !windowStart
            ? t(windowEnd ? 'annualHarvest.missingStart' : 'library.publishWizard.requiredFieldErrors.annual_harvest_window')
            : undefined);
        const endError = errors['annual_harvest_window.end']
          ?? (windowMissing && !windowEnd
            ? t(windowStart ? 'annualHarvest.missingEnd' : 'library.publishWizard.requiredFieldErrors.annual_harvest_window')
            : undefined);
        const yearlessProps = {
          sx: { flex: 1 },
          required: true,
          size: 'small' as const,
          locale: resolveLocaleFromLanguage(language),
          monthLabel: t('annualHarvest.pickerMonth'),
          daysLabel: t('annualHarvest.pickerDays'),
        };
        return (
          <Stack key={item.field} spacing={0.5} data-invalid-scroll-target={startError || endError ? 'true' : undefined}>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
              <YearlessDateField
                {...yearlessProps}
                label={t('annualHarvest.start')}
                pickerLabel={t('annualHarvest.openStartPicker')}
                value={windowStart === INVALID_HARVEST_DATE_DRAFT ? null : windowStart}
                onChange={(value) => updateAnnualWindow(value ?? INVALID_HARVEST_DATE_DRAFT, windowEnd)}
                error={startError}
                disabled={disabled}
              />
              <YearlessDateField
                {...yearlessProps}
                label={t('annualHarvest.end')}
                pickerLabel={t('annualHarvest.openEndPicker')}
                value={windowEnd === INVALID_HARVEST_DATE_DRAFT ? null : windowEnd}
                onChange={(value) => updateAnnualWindow(windowStart, value ?? INVALID_HARVEST_DATE_DRAFT)}
                error={endError}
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
    <Stack ref={containerRef} spacing={1.5}>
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

