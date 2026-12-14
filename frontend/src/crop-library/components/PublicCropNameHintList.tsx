import type { ReactNode } from 'react';
import { Stack, Typography } from '@mui/material';
import type { PublicCropNameSuggestion, PublicCropTypeNameMatch } from '../../api/types';
import { formatCropDisplayName } from '../../crops/cropDisplay';
import { useTranslation } from '../../i18n';

interface PublicCropNameHintListProps {
  suggestions: PublicCropNameSuggestion[];
  typeNameMatch?: PublicCropTypeNameMatch | null;
  /** Actions per suggestion, e.g. view and link; omitted in the read-only moderator review. */
  renderActions?: (suggestion: PublicCropNameSuggestion) => ReactNode;
}

/**
 * Advisory name hints of a new variety within its crop species (#2421): the
 * similar library entries with the evidence of the match, and the note that the
 * variety is named like the crop species. Shared by the publishing wizard and
 * the moderator review; a hint never says the entries are identical.
 */
export function PublicCropNameHintList({
  suggestions,
  typeNameMatch,
  renderActions,
}: PublicCropNameHintListProps) {
  const { t } = useTranslation('crops');
  return (
    <Stack spacing={1}>
      {suggestions.length > 0 ? (
        <Stack component="ul" sx={{ m: 0, pl: 2.5 }} spacing={0.75}>
          {suggestions.map((item) => (
            <Stack component="li" key={item.id} spacing={0.25} sx={{ display: 'list-item' }}>
              <Typography variant="body2">
                {formatCropDisplayName({ name: item.name, variety: item.variety })}
              </Typography>
              <Typography variant="caption" color="text.secondary" component="p">
                {t(`library.nameHints.kind.${item.kind}`, { name: item.matched_name })}
                {item.matched_trade_name
                  ? ` ${t('library.nameHints.tradeName', {
                    language: item.matched_trade_name.language_code.toUpperCase(),
                  })}`
                  : ''}
              </Typography>
              {renderActions?.(item)}
            </Stack>
          ))}
        </Stack>
      ) : null}
      {typeNameMatch ? (
        <Typography variant="body2">
          {t('library.nameHints.typeName', { name: typeNameMatch.name })}
        </Typography>
      ) : null}
    </Stack>
  );
}
