import type { ReactNode } from 'react';
import { Stack, Typography } from '@mui/material';
import type { PublicCropNameSuggestion, PublicCropTypeNameMatch } from '../../api/types';
import { formatCropDisplayName } from '../../crops/cropDisplay';
import { normalizeCropSpeciesSearchValue } from '../../crops/cropSpeciesMatching';
import { useTranslation } from '../../i18n';
import { SUPPORTED_LANGUAGES } from '../../i18n/languages';

interface PublicCropNameHintListProps {
  suggestions: PublicCropNameSuggestion[];
  typeNameMatch?: PublicCropTypeNameMatch | null;
  /** The crop species name as displayed in the current UI language. */
  speciesName?: string;
  /** The publish dialog adds the question and the moderation note; the moderator review shows the relation only. */
  context?: 'publish' | 'moderation';
  /** Actions per suggestion, e.g. view and link; omitted in the read-only moderator review. */
  renderActions?: (suggestion: PublicCropNameSuggestion) => ReactNode;
}

type TypeNameVariant = 'translation' | 'synonym' | 'name';

const isSupportedLanguageCode = (code: string): boolean => (
  SUPPORTED_LANGUAGES.some((entry) => entry.code === code)
);

/**
 * The wording of the type-name sentence: a match equal to the displayed species
 * name, or one without a species name to refer to, reads as the species name;
 * a translation in a language the app cannot name falls back to "another name".
 */
function typeNameVariant(match: PublicCropTypeNameMatch, speciesName: string): TypeNameVariant {
  const isDisplayedName = Boolean(speciesName)
    && normalizeCropSpeciesSearchValue(match.name) === normalizeCropSpeciesSearchValue(speciesName);
  if (match.source === 'name' || isDisplayedName || !speciesName) return 'name';
  if (match.source === 'translation' && isSupportedLanguageCode(match.language_code)) return 'translation';
  return 'synonym';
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
  speciesName = '',
  context = 'publish',
  renderActions,
}: PublicCropNameHintListProps) {
  const { t } = useTranslation('crops');
  const typeNameKey = typeNameMatch ? typeNameVariant(typeNameMatch, speciesName) : null;
  return (
    <Stack spacing={1}>
      {suggestions.length > 0 ? (
        <Stack component="ul" sx={{ m: 0, pl: 2.5 }} spacing={0.75}>
          {suggestions.map((item) => (
            <Stack component="li" key={item.id} spacing={0.25} sx={{ display: 'list-item' }}>
              <Typography variant="body2">
                {formatCropDisplayName({
                  crop_display_name: item.display_name,
                  name: item.name,
                  variety: item.variety,
                })}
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
      {typeNameMatch && typeNameKey ? (
        <Typography variant="body2">
          {t(`library.nameHints.typeName.${typeNameKey}`, {
            name: typeNameMatch.name,
            species: speciesName,
            language: typeNameKey === 'translation'
              ? t(`library.nameHints.typeName.languages.${typeNameMatch.language_code}`)
              : '',
          })}
          {context === 'publish' ? ` ${t('library.nameHints.typeName.question')}` : ''}
        </Typography>
      ) : null}
    </Stack>
  );
}
