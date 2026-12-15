import { useEffect, useState } from 'react';
import { Alert, Box, Button } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import { useTranslation } from '../i18n';
import { countdownMinutes, secondsUntil, type DeployPhase } from './deployAnnouncementModel';
import type { DeployAnnouncementController } from './useDeployAnnouncement';

const TICK_MS = 1000;

/**
 * Seconds left until `deadline`, ticking once a second; re-renders only the
 * banner. The first render after a new answer may still hold an older reading
 * of the clock, which would overstate the time left; the answer's own arrival
 * time is the earliest moment that can be true.
 */
function useSecondsLeft(deadline: number | null, receivedAt: number): number {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (deadline === null) return undefined;
    const timer = window.setInterval(() => setNow(performance.now()), TICK_MS);
    return () => window.clearInterval(timer);
  }, [deadline]);
  return deadline === null ? 0 : secondsUntil(deadline, Math.max(now, receivedAt));
}

function bannerSeverity(phase: DeployPhase): 'warning' | 'info' {
  return phase === 'updated' ? 'info' : 'warning';
}

/**
 * The deploy announcement in the app shell: in the page flow under the topbar,
 * so it pushes content down instead of covering controls, and it never blocks.
 *
 * Screen readers hear it once when a state appears: the visible text carries no
 * live role (it changes every minute), a separate status region is set once per
 * state instead.
 */
export function DeployAnnouncementBanner({ controller }: { controller: DeployAnnouncementController }) {
  const { t } = useTranslation('common');
  const { phase, deadline, receivedAt, reload } = controller;
  const minutes = countdownMinutes(useSecondsLeft(deadline, receivedAt));
  const message = phase === 'countdown'
    ? t('deployAnnouncement.countdown', { count: minutes, minutes })
    : phase === 'updating'
      ? t('deployAnnouncement.updating')
      : phase === 'updated' ? t('deployAnnouncement.updated') : '';
  const [spoken, setSpoken] = useState<{ phase: DeployPhase; text: string }>({ phase: 'idle', text: '' });
  if (spoken.phase !== phase) setSpoken({ phase, text: message });

  return (
    <>
      <Box role="status" sx={visuallyHidden}>{spoken.text}</Box>
      {phase === 'idle' ? null : (
        <Alert
          role="note"
          severity={bannerSeverity(phase)}
          data-testid="deploy-announcement"
          data-phase={phase}
          action={phase === 'updated' ? (
            <Button color="inherit" size="small" onClick={reload} sx={{ whiteSpace: 'nowrap' }}>
              {t('deployAnnouncement.reload')}
            </Button>
          ) : undefined}
          sx={{ borderRadius: 0, boxShadow: 'none', alignItems: 'center', py: 0 }}
        >
          {message}
        </Alert>
      )}
    </>
  );
}
