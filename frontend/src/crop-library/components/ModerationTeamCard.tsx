import { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Paper,
  Stack,
  Typography,
} from '@mui/material';
import { publicLibraryModeratorAPI } from '../../api/api';
import type { PublicLibraryModeratorTeamMember } from '../../api/types';
import { useTranslation } from '../../i18n';
import { formatModerationLanguages } from '../moderatorRole';

const prefix = 'library.moderation.team';

const rowSx = {
  display: 'flex',
  flexDirection: 'column',
  gap: 0.5,
  py: 1,
  borderTop: 1,
  borderColor: 'divider',
} as const;

/**
 * The moderator-facing team card (#3166): names, moderation languages, and
 * the Admin mark — never email addresses, usernames, or invitations.
 */
function ModerationTeamCard({ refreshToken }: { refreshToken: number }) {
  const { t, i18n } = useTranslation(['crops', 'common']);
  const [members, setMembers] = useState<PublicLibraryModeratorTeamMember[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const loadSeqRef = useRef(0);

  const load = useCallback((): Promise<void> => {
    const seq = ++loadSeqRef.current;
    return publicLibraryModeratorAPI.team()
      .then(({ data }) => {
        if (seq !== loadSeqRef.current) return;
        setMembers(data.members);
        setFailed(false);
      })
      .catch(() => {
        if (seq === loadSeqRef.current) setFailed(true);
      });
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshToken, reloadToken]);

  const reload = (): void => setReloadToken((value) => value + 1);

  return (
    <Paper variant="outlined" sx={{ p: { xs: 1.5, sm: 2 }, borderRadius: 1 }} data-testid="moderation-team-card">
      <Typography component="h2" variant="h6" sx={{ mb: 1.5 }}>
        {t(`${prefix}.title`)}
      </Typography>
      {failed ? (
        <Alert
          severity="error"
          action={(
            <Button color="inherit" size="small" onClick={reload}>
              {t('common:runtime.retryAction')}
            </Button>
          )}
        >
          {t(`${prefix}.loadError`)}
        </Alert>
      ) : null}
      {members === null ? (
        failed ? null : <CircularProgress size={24} aria-label={t('common:messages.loading')} />
      ) : members.length === 0 ? (
        <Typography color="text.secondary">{t(`${prefix}.empty`)}</Typography>
      ) : (
        <Box component="ul" aria-label={t(`${prefix}.title`)} sx={{ listStyle: 'none', m: 0, p: 0 }}>
          {members.map((member) => {
            const displayName = member.name.trim()
              || t(`${prefix}.fallbackName`, { id: member.user_id });
            const languageLabel = formatModerationLanguages(
              member.languages,
              i18n.resolvedLanguage ?? i18n.language,
            );
            return (
              <Box component="li" key={member.user_id} sx={rowSx} data-testid={`team-member-${member.user_id}`}>
                <Stack direction="row" sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 1, minWidth: 0 }}>
                  <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                    {displayName}
                  </Typography>
                  {member.is_admin ? (
                    <Chip size="small" label={t('library.moderation.moderators.admin')} />
                  ) : null}
                </Stack>
                {languageLabel ? (
                  <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                    {languageLabel}
                  </Typography>
                ) : null}
              </Box>
            );
          })}
        </Box>
      )}
    </Paper>
  );
}

export default memo(ModerationTeamCard);
