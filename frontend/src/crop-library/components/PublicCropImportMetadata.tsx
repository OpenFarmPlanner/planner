import { Chip, Typography } from '@mui/material';
import { useTranslation } from '../../i18n';
import type { PublicCropVarietyCounts } from '../publicCropImportActions';

export function PublicCropLinkStatus() {
  const { t } = useTranslation('crops');
  return <Chip size="small" variant="outlined" label={t('library.linkExisting.alreadyLinked')}
    data-testid="public-crop-link-status" sx={{ height: 22, color: 'text.secondary' }} />;
}

export function PublicCropVarietySummary({ counts }: { counts: PublicCropVarietyCounts | null | undefined }) {
  const { t } = useTranslation(['crops', 'common']);
  return <Typography variant="body2" color={counts === null ? 'error.main' : 'text.secondary'} role="status">
    {counts === null ? t('library.loadError') : counts === undefined ? t('common:messages.loading') : <>
      {t('library.varietyImport.availableCount', { count: counts.total })}{' · '}
      {t('library.varietyImport.unlinkedCount', { count: counts.unlinked })}
    </>}
  </Typography>;
}
