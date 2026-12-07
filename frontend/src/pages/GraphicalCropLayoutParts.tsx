import { Alert, Button, IconButton, List, ListItem, ListItemButton, ListItemText, Stack, Typography } from '@mui/material';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlineOutlined';
import { useTranslation } from '../i18n';
import { Disclosure } from '../components/Disclosure';
import { formatLocalizedNumber, getActiveFormattingLocale } from '../utils/numberLocalization';
import type { CropLayoutPartSummary } from './useCropLayoutEdit';

/** The tool that drew a new plan's layouts and draws its next one (#2299). */
export interface CropLayoutDrawing {
  tool: 'row' | 'area';
  active: boolean;
  onToggle: () => void;
  /** Why the last drawn row or area was not added. */
  notice?: string | null;
}

/**
 * The layouts of a plan drawn as several (#2299): an on-demand list that selects and removes
 * them, and the control that resumes drawing the next one.
 */
export function GraphicalCropLayoutParts({ parts, active, disabled, drawing, onSelect, onRemove }: {
  parts: readonly CropLayoutPartSummary[];
  active: number;
  disabled: boolean;
  drawing?: CropLayoutDrawing;
  onSelect: (index: number) => void;
  onRemove: (index: number) => void;
}) {
  const { t } = useTranslation('fields');
  const locale = getActiveFormattingLocale();
  const number = (value: number | null) => value === null ? '–' : formatLocalizedNumber(value, locale, { maximumFractionDigits: 2 });
  const name = (part: CropLayoutPartSummary, index: number) => t(
    part.kind === 'row' ? 'graphical.cropLayout.parts.rowName' : 'graphical.cropLayout.parts.areaName', { position: index + 1 });
  return <Stack spacing={0.5} sx={{ width: '100%', minWidth: 0 }} data-testid="crop-layout-parts">
    {drawing && <Button size="small" variant={drawing.active ? 'contained' : 'outlined'} aria-pressed={drawing.active}
      disabled={disabled} onClick={drawing.onToggle} sx={{ minHeight: 44, alignSelf: 'flex-start' }}>
      {t(drawing.tool === 'row' ? 'graphical.cropLayout.parts.drawRow' : 'graphical.cropLayout.parts.drawArea')}
    </Button>}
    {drawing?.notice && <Alert severity="info" sx={{ py: 0 }}>{drawing.notice}</Alert>}
    {parts.length > 1 && <Disclosure label={t('graphical.cropLayout.parts.list', { count: parts.length })}
      buttonProps={{ sx: { minHeight: 44 } }}>
      <List dense disablePadding aria-label={t('graphical.cropLayout.parts.list', { count: parts.length })}>
        {parts.map((part, index) => <ListItem key={index} disablePadding secondaryAction={
          <IconButton edge="end" aria-label={t('graphical.cropLayout.parts.remove', { name: name(part, index) })}
            disabled={disabled} onClick={() => onRemove(index)} sx={{ width: 44, height: 44 }}>
            <DeleteOutlineIcon fontSize="small" />
          </IconButton>}>
          <ListItemButton selected={index === active} aria-current={index === active || undefined} disabled={disabled}
            onClick={() => onSelect(index)} sx={{ minHeight: 44 }}>
            <ListItemText primary={t(part.kind === 'row' ? 'graphical.cropLayout.parts.rowItem' : 'graphical.cropLayout.parts.areaItem', {
              name: name(part, index), length: number(part.lengthM), width: number(part.widthM),
            })} />
          </ListItemButton>
        </ListItem>)}
      </List>
      <Typography variant="body2" color="text.secondary">{t('graphical.cropLayout.parts.shared')}</Typography>
    </Disclosure>}
  </Stack>;
}
