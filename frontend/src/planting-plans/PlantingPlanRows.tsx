import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Alert, Box, Button, Stack, TextField, Typography } from '@mui/material';
import { plantingPlanAPI } from '../api/api';
import type { PlantingPlan, PlantingPlanDetail } from '../api/types';
import { ConfirmationDialog } from '../components/feedback/ConfirmationDialog';
import { LocalizedDecimalField } from '../components/inputs/LocalizedDecimalField';
import { DetailGrid, DetailRow, DetailSection } from '../components/layout/DetailPrimitives';
import { useTranslation } from '../i18n';
import { formatLocalizedNumber } from '../utils/numberLocalization';
import { hasExplicitRows, plantsInRows, toPositiveNumber } from './explicitRows';

interface PlantingPlanRowsProps {
  plan: PlantingPlanDetail;
  editable: boolean;
  locale: string;
  onSaved: () => void;
  onDirtyChange: (dirty: boolean) => void;
}

interface RowDraft {
  rowCount: string;
  rowLength: number | null;
  inRowSpacingCm: number | null;
  rowSpacingCm: number | null;
}

// The API stores metres with two (length) and three (spacing) decimals.
const MAX_ROW_COUNT = 32767;
const toCentimetres = (metres: number | null): number | null => (
  metres === null ? null : Number((metres * 100).toFixed(1))
);
const toMetres = (centimetres: number | null, digits: number): number | null => (
  centimetres === null ? null : Number((centimetres / 100).toFixed(digits))
);

const draftOf = (plan: PlantingPlan): RowDraft => ({
  rowCount: plan.row_count ? String(plan.row_count) : '',
  rowLength: toPositiveNumber(plan.row_length_m),
  inRowSpacingCm: toCentimetres(toPositiveNumber(plan.in_row_spacing_m)),
  rowSpacingCm: toCentimetres(toPositiveNumber(plan.row_spacing_m)),
});

const parseRowCount = (value: string): number | null => {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const count = Number(trimmed);
  return count >= 1 && count <= MAX_ROW_COUNT ? count : null;
};

/**
 * The plan's plant count and its optional explicit rows (#961): concise facts,
 * an opt-in editor with a live result, and an explicit, previewed way back to
 * the area estimate. Individual plants have their own section.
 */
export function PlantingPlanRows({ plan, editable, locale, onSaved, onDirtyChange }: PlantingPlanRowsProps) {
  const { t } = useTranslation(['plantingPlans', 'common']);
  const [draft, setDraft] = useState<RowDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const actionRef = useRef<HTMLButtonElement>(null);
  // Focus returns to the action once the render that shows it again has committed and it is enabled;
  // an animation frame can run before that commit.
  const focusAction = useRef(false);
  useEffect(() => {
    if (!focusAction.current || !actionRef.current || actionRef.current.disabled) return;
    focusAction.current = false;
    actionRef.current.focus();
  });
  if (plan.plant_count_method === 'individual') return null;

  const rows = hasExplicitRows(plan);
  const number = (value: number) => formatLocalizedNumber(value, locale);
  const metres = (value: number) => t('rows.metres', { value: number(value) });
  const centimetres = (value: number) => t('rows.centimetres', { value: number(value) });
  const cropInRowCm = toCentimetres(toPositiveNumber(plan.crop_in_row_spacing_m));
  const cropRowCm = toCentimetres(toPositiveNumber(plan.crop_row_spacing_m));
  const plantsLabel = (count: number | null | undefined, method = plan.plant_count_method) => (
    count === null || count === undefined ? '—'
      : method === 'rows' ? number(count) : t('rows.estimate', { value: number(count) })
  );

  const initial = draftOf(plan);
  const changeDraft = (next: RowDraft | null) => {
    setDraft(next);
    onDirtyChange(next !== null && JSON.stringify(next) !== JSON.stringify(initial));
  };
  const close = () => {
    changeDraft(null);
    setSaveError('');
    focusAction.current = true;
  };
  const patch = async (payload: Partial<PlantingPlan>) => {
    setSaving(true);
    setSaveError('');
    try {
      await plantingPlanAPI.patch(plan.id, payload);
      onSaved();
      return true;
    } catch {
      setSaveError(t('rows.saveFailed'));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const rowCount = draft ? parseRowCount(draft.rowCount) : null;
  const rowLength = draft?.rowLength && draft.rowLength > 0 ? draft.rowLength : null;
  const inRowSpacingCm = draft?.inRowSpacingCm ?? cropInRowCm;
  const draftInvalid = !draft || rowCount === null || rowLength === null
    || [draft.inRowSpacingCm, draft.rowSpacingCm].some(value => value !== null && value <= 0);
  const unchanged = draft !== null && JSON.stringify(draft) === JSON.stringify(initial);

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft || draftInvalid || unchanged || saving || rowCount === null || rowLength === null) return;
    if (await patch({
      row_count: rowCount, row_length_m: Number(rowLength.toFixed(2)),
      in_row_spacing_m: toMetres(draft.inRowSpacingCm, 3), row_spacing_m: toMetres(draft.rowSpacingCm, 3),
    })) close();
  };
  const remove = async () => {
    setConfirmRemove(false);
    focusAction.current = true;
    if (!(await patch({ row_count: null }))) focusAction.current = false;
  };

  const preview = (() => {
    if (rowCount === null || rowLength === null) return '';
    const parts = [t('rows.previewMetres', { value: number(rowCount * rowLength) })];
    const spacing = inRowSpacingCm && inRowSpacingCm > 0 ? inRowSpacingCm / 100 : null;
    const planned = spacing ? plantsInRows(rowCount, rowLength, spacing) : null;
    parts.push(planned === null ? t('rows.missing.inRowSpacing')
      : t('rows.previewPlants', { count: planned, formatted: number(planned) }));
    if (planned !== plan.plants_count && plan.plants_count !== null && plan.plants_count !== undefined) {
      parts.push(t('rows.previewPrevious', { value: plantsLabel(plan.plants_count) }));
    }
    return parts.join(' · ');
  })();

  const spacingRow = (label: string, own: number | null, crop: number | null) => {
    const value = own ?? crop;
    return value === null ? null : <DetailRow label={label} value={centimetres(value)}
      caption={own === null ? t('rows.fromCrop') : t('rows.ownValue')} />;
  };
  const spacingHelper = (own: number | null, crop: number | null, required: boolean) => (
    own !== null ? t('rows.ownValue')
      : crop !== null ? t('rows.fromCropValue', { value: centimetres(crop) })
        : required ? t('rows.required') : undefined
  );
  const positiveError = (value: number | null) => value !== null && value <= 0;

  return (
    <DetailSection title={t('rows.title')} outlined>
      <Stack spacing={1.5} sx={{ alignItems: 'flex-start' }}>
        <Box sx={{ width: '100%' }}>
          <DetailGrid mobileColumns={2}>
            <DetailRow label={t('rows.method')} value={t(rows ? 'rows.methods.rows' : 'rows.methods.area')} />
            {rows && <DetailRow label={t('rows.layout')} value={initial.rowLength === null
              ? t('rows.missing.rowLength')
              : t('rows.layoutValue', { rows: number(plan.row_count ?? 0), length: number(initial.rowLength) })} />}
            {rows && plan.planned_row_metres != null && (
              <DetailRow label={t('rows.rowMetres')} value={metres(plan.planned_row_metres)} />
            )}
            {rows && (spacingRow(t('rows.inRowSpacing'), initial.inRowSpacingCm, cropInRowCm)
              ?? <DetailRow label={t('rows.inRowSpacing')} value={t('rows.missing.inRowSpacing')} />)}
            {rows && spacingRow(t('rows.rowSpacing'), initial.rowSpacingCm, cropRowCm)}
            <DetailRow label={t('rows.plants')} value={plantsLabel(plan.plants_count)} testId="plan-plants-count" />
          </DetailGrid>
        </Box>
        {draft ? (
          <Stack component="form" spacing={1.5} sx={{ width: '100%' }} onSubmit={event => { void save(event); }}
            aria-label={t(rows ? 'rows.edit' : 'rows.add')}>
            <Box sx={{ display: 'grid', gap: 1.5, gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' } }}>
              <TextField size="small" label={t('rows.fields.rowCount')} value={draft.rowCount} autoFocus
                disabled={saving} error={draft.rowCount.trim() !== '' && rowCount === null}
                helperText={draft.rowCount.trim() !== '' && rowCount === null ? t('rows.invalid.rowCount') : undefined}
                onChange={event => changeDraft({ ...draft, rowCount: event.target.value })}
                slotProps={{ htmlInput: { inputMode: 'numeric' } }} />
              <LocalizedDecimalField size="small" label={t('rows.fields.rowLength')} value={draft.rowLength}
                disabled={saving} error={positiveError(draft.rowLength)}
                helperText={positiveError(draft.rowLength) ? t('rows.invalid.positive') : undefined}
                onValueChange={value => changeDraft({ ...draft, rowLength: value })} />
              <LocalizedDecimalField size="small" label={t('rows.fields.inRowSpacing')} value={draft.inRowSpacingCm}
                disabled={saving} error={positiveError(draft.inRowSpacingCm)}
                placeholder={cropInRowCm === null ? undefined : number(cropInRowCm)}
                helperText={positiveError(draft.inRowSpacingCm) ? t('rows.invalid.positive')
                  : spacingHelper(draft.inRowSpacingCm, cropInRowCm, true)}
                onValueChange={value => changeDraft({ ...draft, inRowSpacingCm: value })} />
              <LocalizedDecimalField size="small" label={t('rows.fields.rowSpacing')} value={draft.rowSpacingCm}
                disabled={saving} error={positiveError(draft.rowSpacingCm)}
                placeholder={cropRowCm === null ? undefined : number(cropRowCm)}
                helperText={positiveError(draft.rowSpacingCm) ? t('rows.invalid.positive')
                  : spacingHelper(draft.rowSpacingCm, cropRowCm, false)}
                onValueChange={value => changeDraft({ ...draft, rowSpacingCm: value })} />
            </Box>
            <Typography role="status" variant="body2">{preview}</Typography>
            {saveError && <Alert severity="error">{saveError}</Alert>}
            <Stack direction="row" spacing={1}>
              <Button onClick={close} disabled={saving}>{t('common:actions.cancel')}</Button>
              <Button type="submit" variant="contained" disabled={saving || draftInvalid || unchanged}>
                {t('common:actions.save')}
              </Button>
            </Stack>
          </Stack>
        ) : editable && (
          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
            <Button ref={actionRef} disabled={saving} onClick={() => {
              setSaveError('');
              changeDraft(initial);
            }}>{t(rows ? 'rows.edit' : 'rows.add')}</Button>
            {rows && <Button disabled={saving} onClick={() => setConfirmRemove(true)}>{t('rows.remove')}</Button>}
          </Stack>
        )}
        {!draft && saveError && <Alert severity="error">{saveError}</Alert>}
      </Stack>
      <ConfirmationDialog open={confirmRemove} title={t('rows.removeTitle')}
        message={plan.area_estimate_plants_count == null ? t('rows.removeMessageNoEstimate') : t('rows.removeMessage', {
          estimate: number(plan.area_estimate_plants_count), current: plantsLabel(plan.plants_count),
        })}
        cancelLabel={t('common:actions.cancel')} confirmLabel={t('rows.remove')}
        onCancel={() => setConfirmRemove(false)} onConfirm={() => { void remove(); }} />
    </DetailSection>
  );
}
