import { TextField } from '@mui/material';
import { useId } from 'react';
import { useTranslation } from '../i18n';
import type { RowDirection } from '../planting-plans/plantLayouts';

export function GraphicalRowDirectionField({ direction, disabled, fullWidth = false, onChange }: {
  direction: RowDirection | null;
  disabled?: boolean;
  fullWidth?: boolean;
  onChange: (direction: RowDirection) => void;
}) {
  const { t } = useTranslation('plantingPlans');
  const id = useId();
  return (
    <TextField id={id} select size="small" fullWidth={fullWidth} label={t('placement.direction.label')} value={direction ?? 'existing'}
      disabled={disabled} slotProps={{ select: { native: true } }}
      sx={fullWidth ? { minWidth: 0 } : { minWidth: 140, maxWidth: '100%', alignSelf: 'flex-start' }}
      onChange={event => onChange(event.target.value === 'across_width' ? 'across_width' : 'along_length')}>
      {direction === null && <option value="existing" disabled>{t('placement.direction.existingAngle')}</option>}
      <option value="along_length">{t('placement.direction.alongLength')}</option>
      <option value="across_width">{t('placement.direction.acrossWidth')}</option>
    </TextField>
  );
}
