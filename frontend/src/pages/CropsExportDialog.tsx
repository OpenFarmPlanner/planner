import { CROP_EXPORT_FORMATS, readStoredExportFormat, storeExportFormat, type CropExportFormat } from '../crops/exportFormatPreference';
import { ExportDialog } from '../export/ExportDialog';
import type { ExportScope } from './useCropImportExport';

// The crop CSV export is one ZIP archive of the cultures, offers and package tables.
const CROP_FORMAT_LABEL_KEYS = { csv: 'formatCsvZip' } as const;

interface Props {
  open: boolean;
  hasCurrentCrop: boolean;
  includeView?: boolean;
  initialScope?: ExportScope;
  onClose: () => void;
  onExport: (scope: ExportScope, format: CropExportFormat) => Promise<boolean | 'empty'>;
  t: (key: string, options?: Record<string, unknown>) => string;
}

export function CropsExportDialog({ open, hasCurrentCrop, includeView, initialScope = 'all', onClose, onExport, t }: Props) {
  return <ExportDialog open={open} title={t('export.dialogTitle')} initialScope={initialScope} scopes={[
    { value: 'all', label: t('export.scopeAll') },
    { value: 'current', label: t('export.scopeCurrent'),
      disabledReason: hasCurrentCrop ? undefined : t('export.scopeCurrentDisabled') },
    ...(includeView ? [{ value: 'view' as const, label: t('common:tableExport.view') }] : []),
  ]} formats={CROP_EXPORT_FORMATS} readFormat={readStoredExportFormat} saveFormat={storeExportFormat}
    formatLabelKeys={CROP_FORMAT_LABEL_KEYS} onClose={onClose} onExport={onExport} />;
}
