import type { ReactElement } from 'react';
import { Link, type TypographyVariant } from '@mui/material';
import type { SxProps, Theme } from '@mui/material/styles';

import { getEppoTaxonUrl, normalizeEppoCode } from '../../crops/eppoCode';
import { useTranslation } from '../../i18n';

export interface EppoCodeLinkProps {
  code?: string | null;
  variant?: TypographyVariant;
  sx?: SxProps<Theme>;
}

/** Read-only EPPO code linked to its canonical EPPO Global Database taxon page. */
export function EppoCodeLink({ code, variant = 'body1', sx }: EppoCodeLinkProps): ReactElement | null {
  const { t } = useTranslation('crops');
  const normalized = normalizeEppoCode(code);
  const href = getEppoTaxonUrl(normalized);
  if (!href) return null;

  return (
    <Link
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      variant={variant}
      underline="hover"
      aria-label={t('library.eppoLinkAriaLabel', { code: normalized })}
      sx={sx}
    >
      {normalized}
    </Link>
  );
}
