import { Box, Link, Stack, Typography } from '@mui/material';

import type { CompanionKind } from '../api/types';
import { ExpandableLinkifiedText } from '../components/text/ExpandableLinkifiedText';
import { useTranslation } from '../i18n';
import { COMPANION_KINDS } from './companions';
import { COMPANION_KIND_STYLES } from './companionKindStyles';

/** One neighbour as the read-only lists show it. */
export interface CompanionListItem {
  key: string | number;
  kind: CompanionKind;
  label: string;
  /** Reason and note, already joined; empty when there is neither. */
  detail: string;
  informational?: boolean;
  /** Opens the neighbour (a crop or a library entry); plain text without it. */
  onSelect?: () => void;
}

/** The heading of one kind: icon and small capitals in the kind's colour. */
export function CompanionKindHeading({ kind }: { kind: CompanionKind }) {
  const { t } = useTranslation('crops');
  const { Icon, color, titleKey } = COMPANION_KIND_STYLES[kind];
  return (
    <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center', color }}>
      <Icon sx={{ fontSize: '1rem' }} aria-hidden />
      <Typography variant="overline" component="h4" sx={{ lineHeight: 1.5, fontWeight: 600, whiteSpace: 'nowrap' }}>
        {t(titleKey)}
      </Typography>
    </Stack>
  );
}

/**
 * Good and bad neighbours side by side (one column on a phone), one block per
 * neighbour: the name, then reason and note in grey with short clickable links
 * and an inline overflow toggle for long notes (#2572). Shared by the crop
 * details, the library page and a Sorte's read-only list in the crop form.
 */
export function CompanionKindColumns({ items }: { items: readonly CompanionListItem[] }) {
  const { t } = useTranslation('crops');
  const information = items.filter(item => item.informational);
  const showMoreLabel = t('companions.noteShowMore');
  const showLessLabel = t('companions.noteShowLess');
  const formatPageLink = (host: string, page: string) => t('companions.sourceLinkPage', { host, page });

  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, gap: { xs: 1.5, md: 3 } }}>
      {COMPANION_KINDS.map((kind) => {
        const kindItems = items.filter((item) => item.kind === kind && !item.informational);
        if (kindItems.length === 0) return null;
        return (
          <Box key={kind} sx={{ minWidth: 0 }} data-testid={`companion-kind-${kind}`}>
            <CompanionKindHeading kind={kind} />
            {kindItems.map((item) => (
              <Box
                key={item.key}
                data-testid="crop-companion-row"
                sx={{ py: 0.25, overflowWrap: 'anywhere' }}
              >
                <Typography variant="body1" component="div">
                  {item.onSelect ? (
                    <Link component="button" type="button" underline="hover" sx={{ verticalAlign: 'baseline', textAlign: 'left' }} onClick={item.onSelect}>
                      {item.label}
                    </Link>
                  ) : item.label}
                </Typography>
                {item.detail ? (
                  <ExpandableLinkifiedText
                    text={item.detail}
                    showMoreLabel={showMoreLabel}
                    showLessLabel={showLessLabel}
                    formatPageLink={formatPageLink}
                  />
                ) : null}
              </Box>
            ))}
          </Box>
        );
      })}
      {information.length > 0 ? <Box sx={{ gridColumn: '1 / -1' }}>
        <Typography variant="body2" color="text.secondary">{t('companions.information')}</Typography>
        {information.map(item => <Box key={item.key} sx={{ py: 0.5 }}>
          <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.label}</Typography>
          {item.detail ? (
            <ExpandableLinkifiedText
              text={item.detail}
              showMoreLabel={showMoreLabel}
              showLessLabel={showLessLabel}
              formatPageLink={formatPageLink}
            />
          ) : null}
        </Box>)}
      </Box> : null}
    </Box>
  );
}
