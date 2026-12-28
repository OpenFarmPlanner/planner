import { useEffect, useState } from 'react';
import { Alert, Box, Button, Typography } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import { useTranslation } from '../i18n';
import { countdownMinutes, type DeployPhase } from './deployAnnouncementModel';
import { useDeployStatus } from './deployStatusStore';
import type { DeployAnnouncementController } from './useDeployAnnouncement';

const TICK_MS = 1000;

type SpokenKey = 'idle' | 'countdown' | 'updating' | 'updating-longer' | 'updated';

/**
 * Current monotonic timestamp ticking once a second while a countdown or
 * expected update duration is active; re-renders only the banner. The first
 * render after a new answer may still hold an older reading of the clock, so
 * the answer's own arrival time is the earliest moment that can be true.
 */
function useEffectiveNow(active: boolean, receivedAt: number): number {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (!active) return undefined;
    const timer = window.setInterval(() => setNow(performance.now()), TICK_MS);
    return () => window.clearInterval(timer);
  }, [active]);
  return Math.max(now, receivedAt);
}

function bannerSeverity(phase: DeployPhase): 'warning' | 'info' {
  return phase === 'updated' ? 'info' : 'warning';
}

/**
 * The deploy announcement in the app shell: in the page flow under the topbar,
 * so it pushes content down instead of covering controls, and it never blocks.
 *
 * While updating, a thin decorative bar fills over the expected duration and
 * disappears once that duration has elapsed. Screen readers hear each state
 * once (including "longer than expected") through a separate status region.
 */
export function DeployAnnouncementBanner({ controller }: { controller: DeployAnnouncementController }) {
  const { t } = useTranslation('common');
  const { phase, deadline, expectedDurationMs, updateDeadline, receivedAt, reload } = controller;
  const { waitingReadCount } = useDeployStatus();

  const tickActive = (phase === 'countdown' && deadline !== null)
    || (phase === 'updating' && updateDeadline !== null);
  const now = useEffectiveNow(tickActive, receivedAt);

  const countdownRemainingMs = deadline === null ? 0 : Math.max(0, deadline - now);
  const countdownMins = countdownMinutes(Math.ceil(countdownRemainingMs / 1000));
  const durationMins = countdownMinutes(Math.ceil(expectedDurationMs / 1000));

  const updateRemainingMs = updateDeadline === null ? 0 : Math.max(0, updateDeadline - now);
  const isOvertime = phase === 'updating' && (updateDeadline === null || updateRemainingMs <= 0);
  const updateMins = countdownMinutes(Math.ceil(updateRemainingMs / 1000));
  const progress = phase === 'updating' && !isOvertime && expectedDurationMs > 0
    ? Math.min(1, Math.max(0, 1 - updateRemainingMs / expectedDurationMs))
    : 0;

  let message = '';
  let spokenKey: SpokenKey = 'idle';
  if (phase === 'countdown') {
    const part1 = t('deployAnnouncement.countdown', { count: countdownMins, minutes: countdownMins });
    const part2 = t('deployAnnouncement.countdownDuration', { count: durationMins, duration: durationMins });
    message = `${part1} ${part2}`;
    spokenKey = 'countdown';
  } else if (phase === 'updating' && isOvertime) {
    message = t('deployAnnouncement.updatingLonger');
    spokenKey = 'updating-longer';
  } else if (phase === 'updating') {
    message = t('deployAnnouncement.updating', { count: updateMins, minutes: updateMins });
    spokenKey = 'updating';
  } else if (phase === 'updated') {
    message = t('deployAnnouncement.updated');
    spokenKey = 'updated';
  }

  const [spoken, setSpoken] = useState<{ key: SpokenKey; text: string }>({ key: 'idle', text: '' });
  if (spoken.key !== spokenKey) setSpoken({ key: spokenKey, text: message });

  const showWaitingNote = phase === 'updating' && waitingReadCount > 0;

  return (
    <>
      <Box role="status" sx={visuallyHidden}>{spoken.text}</Box>
      {phase === 'idle' ? null : (
        <Alert
          role="note"
          severity={bannerSeverity(phase)}
          data-testid="deploy-announcement"
          data-phase={phase}
          data-overtime={isOvertime ? 'true' : undefined}
          action={phase === 'updated' ? (
            <Button
              color="inherit"
              size="small"
              onClick={reload}
              sx={{ whiteSpace: 'nowrap', alignSelf: 'center' }}
            >
              {t('deployAnnouncement.reload')}
            </Button>
          ) : undefined}
          sx={{
            position: 'relative',
            borderRadius: 0,
            boxShadow: 'none',
            alignItems: 'center',
            flexWrap: { xs: 'wrap', sm: 'nowrap' },
            py: 0.5,
            overflow: 'hidden',
            '& .MuiAlert-message': {
              minWidth: 0,
              flex: '1 1 200px',
              py: 0.5,
              overflowWrap: 'break-word',
            },
            '& .MuiAlert-action': {
              pt: 0,
              pl: { xs: 0, sm: 2 },
              mr: { xs: 0, sm: -0.5 },
              alignItems: 'center',
            },
          }}
        >
          <Box component="span" sx={{ display: 'block' }}>{message}</Box>
          {showWaitingNote ? (
            <Typography
              component="span"
              variant="body2"
              data-testid="deploy-announcement-waiting"
              sx={{ display: 'block', mt: 0.25, opacity: 0.9 }}
            >
              {t('errors.loadingAfterUpdate')}
            </Typography>
          ) : null}
          {phase === 'updating' && !isOvertime ? (
            <Box
              aria-hidden="true"
              data-testid="deploy-announcement-progress"
              sx={{
                position: 'absolute',
                left: 0,
                right: 0,
                bottom: 0,
                height: 3,
                bgcolor: 'action.hover',
              }}
            >
              <Box
                sx={{
                  height: '100%',
                  width: `${progress * 100}%`,
                  bgcolor: 'warning.main',
                  transition: 'width 1s linear',
                  '@media (prefers-reduced-motion: reduce)': {
                    transition: 'none',
                  },
                }}
              />
            </Box>
          ) : null}
        </Alert>
      )}
    </>
  );
}
