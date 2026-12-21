import type { JSX, ReactNode, Ref } from 'react';
import { Fragment } from 'react';
import { Link as RouterLink } from 'react-router';
import { Trans } from 'react-i18next';
import { Alert, Box, Link } from '@mui/material';

import type {
  SharedScientificNameDuplicateSignal,
  SharedScientificNameReview,
  SharedScientificNameSpeciesRef,
} from '../../api/types';
import { useTranslation } from '../../i18n';
import { getSpeciesEditorPath } from '../sharedScientificName';

const speciesLabel = (species: SharedScientificNameSpeciesRef): string => species.display_name || species.name;

function SpeciesLink({ id, children }: { id: number; children?: ReactNode }): JSX.Element {
  return (
    <Link component={RouterLink} to={getSpeciesEditorPath(id)} target="_blank" rel="noopener">
      {children}
    </Link>
  );
}

/** Normal case: a shared Latin name is information, not a reason to confirm. */
export function SharedScientificNameInfo({ review }: { review: SharedScientificNameReview }): JSX.Element | null {
  const { t } = useTranslation('crops');
  if (review.species.length === 0) return null;
  const group = review.species_group;
  return (
    <Alert severity="info" data-testid="shared-scientific-name-info">
      {group ? t('library.sharedScientificName.infoGroup') : t('library.sharedScientificName.infoSpecies')}
      {' '}
      {group ? <SpeciesLink id={group.id}>{speciesLabel(group)}</SpeciesLink> : review.species.map((species, index) => (
        <Fragment key={species.id}>
          {index > 0 ? ', ' : null}
          <SpeciesLink id={species.id}>{speciesLabel(species)}</SpeciesLink>
        </Fragment>
      ))}
    </Alert>
  );
}

interface SharedScientificNameWarningProps {
  signals: SharedScientificNameDuplicateSignal[];
  species: SharedScientificNameSpeciesRef[];
  alertRef?: Ref<HTMLDivElement>;
}

/** Real duplicate signal: names the species and the resembling names, then waits for the confirmation. */
export function SharedScientificNameWarning({
  signals, species, alertRef,
}: SharedScientificNameWarningProps): JSX.Element {
  const { t } = useTranslation('crops');
  return (
    <Alert severity="warning" ref={alertRef} data-testid="shared-scientific-name-warning">
      {t('library.sharedScientificName.warningIntro')}
      {signals.length > 0 ? (
        <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
          {signals.map((signal) => (
            <li key={signal.species_id}>
              <Trans
                t={t}
                i18nKey="library.sharedScientificName.signal"
                values={{
                  ownName: signal.own_name,
                  matchingName: signal.matching_name,
                  species: signal.species_display_name || signal.species_name,
                }}
                components={{ speciesLink: <SpeciesLink id={signal.species_id} /> }}
              />
            </li>
          ))}
        </Box>
      ) : species.map((item) => (
        <Fragment key={item.id}>{' '}<SpeciesLink id={item.id}>{speciesLabel(item)}</SpeciesLink></Fragment>
      ))}
    </Alert>
  );
}
