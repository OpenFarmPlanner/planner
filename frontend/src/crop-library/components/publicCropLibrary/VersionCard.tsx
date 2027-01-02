import { Box, Button, Chip, Stack, Typography } from '@mui/material';
import ForumOutlinedIcon from '@mui/icons-material/ForumOutlined';
import RestoreOutlinedIcon from '@mui/icons-material/RestoreOutlined';
import type { TFunction } from 'i18next';
import type { PublicCropRevision } from '../../../api/types';
import {
  formatPublicCropValueInFormUnits,
  getPublicAuthorLabel,
  getPublicCropDiffLabel,
  getPublicCropFormUnitFieldLabel,
  splitNoteTranslationChanges,
  type PublicCropValues,
} from './formatters';
import { DisabledActionTooltip } from '../../../components/DisabledActionTooltip';
import { AppTooltip } from '../../../components/AppTooltip';
import { comparedGrowthDurationTypes } from '../../../crops/growthDurations';
import type { Measurements } from '../../../utils/measurements';

export interface VersionCardProps {
  revision: PublicCropRevision;
  currentVersion: number;
  anonymousLabel: string;
  formatDate: (value?: string | null) => string;
  onRevert: (version: number) => Promise<void>;
  revertingVersion: number | null;
  t: (key: string, options?: Record<string, unknown>) => string;
  measurements: Measurements;
  /** The entry's values after and before this version, which can name the unit of a change. */
  valuesAfter?: PublicCropValues;
  valuesBefore?: PublicCropValues;
  onDiscuss: (revision: PublicCropRevision) => void;
  /** Why reverting and discussing are unavailable (e.g. the guest demo); enables both when absent. */
  writeDisabledReason?: string;
}

export function VersionCard({
  revision,
  currentVersion,
  anonymousLabel,
  formatDate,
  onRevert,
  revertingVersion,
  t,
  measurements,
  valuesAfter,
  valuesBefore,
  onDiscuss,
  writeDisabledReason,
}: VersionCardProps) {
  const isCurrentVersion = revision.version === currentVersion;
  const changedFields = splitNoteTranslationChanges(
    revision.changed_fields ?? [], valuesAfter?.original_language_code,
  );
  const formatT = t as TFunction;
  const growthDurationTypes = comparedGrowthDurationTypes(valuesBefore ?? {}, valuesAfter ?? {});

  return (
    <Box sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 1, p: 1.5 }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: { xs: 'flex-start', sm: 'center' },
        justifyContent: "space-between", }}  >
        <Box>
          <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
            {t('library.page.versions.versionTitle', { version: revision.version })}
          </Typography>
          <Typography variant="caption" color="text.secondary">
            {t('library.page.metaByDate', {
              author: getPublicAuthorLabel(revision, anonymousLabel, t),
              date: formatDate(revision.created_at),
            })}
          </Typography>
          {/* A change a moderator's token prepared and the author above confirmed (#2931). */}
          {revision.prepared_by_label ? (
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
              {t('library.page.versions.preparedBy', { name: revision.prepared_by_label })}
            </Typography>
          ) : null}
        </Box>
        <Stack direction="row" spacing={1} sx={{ alignItems: "center", flexWrap: 'wrap', rowGap: 1 }} >
          {revision.origin_api ? (
            <Chip
              size="small"
              variant="outlined"
              label={revision.origin_api_token_prefix
                ? t('library.moderation.contributions.origin.apiWithPrefix', { prefix: revision.origin_api_token_prefix })
                : t('library.moderation.contributions.origin.api')}
            />
          ) : null}
          {revision.origin_declared_agent ? (
            <AppTooltip title={t('library.moderation.contributions.origin.agentTooltip')}>
              <Chip size="small" variant="outlined" label={t('library.moderation.contributions.origin.agent')} />
            </AppTooltip>
          ) : null}
          {revision.action === 'restored' && revision.restored_from_version ? (
            <Chip size="small" label={t('library.page.versions.restoredFrom', { version: revision.restored_from_version })} variant="outlined" />
          ) : null}
          {isCurrentVersion && revision.action === 'approval_undone' ? (
            <Chip size="small" label={t('library.page.versions.actions.approval_undone')} variant="outlined" />
          ) : null}
          <Chip
            size="small"
            label={isCurrentVersion ? t('library.page.versions.current') : t(`library.page.versions.actions.${revision.action}`)}
            color={isCurrentVersion ? 'success' : 'default'}
          />
        </Stack>
      </Stack>
      {changedFields.length > 0 ? (
        <Stack spacing={0.75} sx={{ mt: 1.25 }}>
          {changedFields.map((change) => (
            <Box key={`${change.field}-${change.language ?? ''}`}>
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                {getPublicCropDiffLabel(
                  change, getPublicCropFormUnitFieldLabel(change.field, formatT, measurements, growthDurationTypes), formatT, measurements,
                )}
              </Typography>
              <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                {formatPublicCropValueInFormUnits(change.field, change.old_value, formatT, measurements, valuesBefore)}
                {' → '}
                {formatPublicCropValueInFormUnits(change.field, change.new_value, formatT, measurements, valuesAfter)}
              </Typography>
            </Box>
          ))}
        </Stack>
      ) : (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1.25 }}>
          {t('library.page.versions.noFieldChanges')}
        </Typography>
      )}
      {!isCurrentVersion ? (
        <Stack
          direction="row"
          spacing={1}
          useFlexGap
          sx={{
            mt: 1.5,
            flexWrap: 'wrap',
            alignItems: 'center',
            '& > *': { maxWidth: '100%' },
          }}
        >
          <DisabledActionTooltip title={writeDisabledReason ?? (revertingVersion !== null ? t('common:disabledReasons.busy') : '')}>
            <Button
              size="small"
              variant="outlined"
              startIcon={<RestoreOutlinedIcon />}
              disabled={revertingVersion !== null || Boolean(writeDisabledReason)}
              onClick={() => void onRevert(revision.version)}
              sx={{ maxWidth: '100%' }}
            >
              {revertingVersion === revision.version ? t('library.page.versions.reverting') : t('library.page.versions.revert')}
            </Button>
          </DisabledActionTooltip>
          <DisabledActionTooltip title={writeDisabledReason ?? ''}>
            <Button
              size="small"
              variant="text"
              startIcon={<ForumOutlinedIcon />}
              disabled={Boolean(writeDisabledReason)}
              onClick={() => onDiscuss(revision)}
              sx={{ maxWidth: '100%' }}
            >
              {t('library.page.versions.discuss')}
            </Button>
          </DisabledActionTooltip>
        </Stack>
      ) : null}
    </Box>
  );
}
