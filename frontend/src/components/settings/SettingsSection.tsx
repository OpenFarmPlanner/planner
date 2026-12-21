import { Card, CardContent, Stack, Typography } from '@mui/material';
import type { ReactNode } from 'react';
import {
  settingsReadableDisabledButtonsSx,
  settingsReadableTextSx,
  settingsSectionScrollMarginSx,
} from './settingsStyles';
import { settingsSectionHeadingId } from './settingsSectionHeading';

interface SettingsSectionProps {
  id: string;
  title: ReactNode;
  description?: ReactNode;
  /** Footer actions, right-aligned (e.g. Cancel + Save). */
  actions?: ReactNode;
  tone?: 'danger';
  children?: ReactNode;
}

/**
 * One titled card on a settings page. Every section has an `h2` heading and an
 * `id` that the `SettingsLayout` navigation links to.
 */
export function SettingsSection({ id, title, description, actions, tone, children }: SettingsSectionProps) {
  const headingId = settingsSectionHeadingId(id);
  const isDanger = tone === 'danger';

  return (
    <Card
      component="section"
      id={id}
      variant="outlined"
      aria-labelledby={headingId}
      sx={{
        ...settingsSectionScrollMarginSx,
        ...settingsReadableDisabledButtonsSx,
        ...settingsReadableTextSx,
        ...(isDanger ? { borderColor: 'error.main' } : {}),
      }}
    >
      <CardContent sx={{ p: { xs: 2, sm: 3 }, '&:last-child': { pb: { xs: 2, sm: 3 } } }}>
        <Typography
          id={headingId}
          component="h2"
          variant="h6"
          // Focus target of a global search result; never in the tab order.
          tabIndex={-1}
          sx={{ mb: description ? 0.5 : 2, color: isDanger ? 'error.main' : undefined }}
        >
          {title}
        </Typography>
        {description ? (
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            {description}
          </Typography>
        ) : null}
        {children}
        {actions ? (
          <Stack
            direction={{ xs: 'column-reverse', sm: 'row' }}
            spacing={1}
            sx={{ justifyContent: 'flex-end', mt: 3 }}
          >
            {actions}
          </Stack>
        ) : null}
      </CardContent>
    </Card>
  );
}

interface SettingsSubsectionProps {
  title: ReactNode;
  description?: ReactNode;
  /** Optional subtle action aligned with the subsection heading. */
  action?: ReactNode;
  children: ReactNode;
}

/** An `h3` group inside a `SettingsSection`. */
export function SettingsSubsection({ title, description, action, children }: SettingsSubsectionProps) {
  return (
    <Stack component="section" spacing={1.5}>
      <div>
        {action ? (
          <Stack
            direction="row"
            sx={{ flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 2, rowGap: 0.5 }}
          >
            <Typography component="h3" variant="subtitle1">
              {title}
            </Typography>
            {action}
          </Stack>
        ) : (
          <Typography component="h3" variant="subtitle1">
            {title}
          </Typography>
        )}
        {description ? (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
            {description}
          </Typography>
        ) : null}
      </div>
      {children}
    </Stack>
  );
}
