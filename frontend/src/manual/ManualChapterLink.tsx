import MenuBookOutlinedIcon from '@mui/icons-material/MenuBookOutlined';
import { Link } from '@mui/material';
import type { ReactElement } from 'react';
import { useTranslation } from '../i18n';
import type { ManualChapterId } from './manualChapters';
import { useManualChapterHref } from './useManualChapterHref';

/**
 * The "more in the manual" link of an in-app help surface. It opens in a new
 * tab, so reading the manual never interrupts the work on the current page.
 */
export function ManualChapterLink({ chapter }: { chapter: ManualChapterId }): ReactElement {
  const { t } = useTranslation('help');
  return (
    <Link
      href={useManualChapterHref(chapter)}
      target="_blank"
      rel="noopener"
      variant="body2"
      sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75 }}
    >
      <MenuBookOutlinedIcon fontSize="small" aria-hidden />
      {t('manualLink')}
    </Link>
  );
}
