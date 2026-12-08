import { Box, Chip, List, ListItem, Typography } from '@mui/material';
import type { ReactElement, ReactNode } from 'react';
import { getShortcutParts } from './shortcutReference';

/**
 * The rows of a shortcut list: a label and its keys as badges. Shared by the
 * shortcut overview (`?`) and the user manual's shortcut reference.
 */

export function ShortcutBadges({ shortcutHint }: { shortcutHint: string }): ReactElement {
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-start', gap: 0.75, minWidth: 0 }}>
      {getShortcutParts(shortcutHint).map((part) => (
        <Chip
          key={part}
          label={part}
          size="small"
          variant="outlined"
          sx={{ borderRadius: 1, fontFamily: 'monospace', bgcolor: 'background.paper' }}
        />
      ))}
    </Box>
  );
}

export function ShortcutHelpRow({ label, shortcutHint }: { label: string; shortcutHint: string }): ReactElement {
  return (
    <ListItem
      disableGutters
      sx={{
        display: 'grid',
        gridTemplateColumns: {
          xs: 'minmax(0, 1fr) max-content',
          sm: 'minmax(0, 26rem) max-content',
        },
        columnGap: 3,
        rowGap: 0.75,
        py: 0.75,
        px: 0,
        alignItems: 'center',
        width: 'fit-content',
        maxWidth: '100%',
      }}
    >
      <Typography variant="body2" sx={{ minWidth: 0 }}>
        {label}
      </Typography>
      <ShortcutBadges shortcutHint={shortcutHint} />
    </ListItem>
  );
}

export function PrimaryShortcutHelpEntry({
  title,
  description,
  shortcutHint,
}: {
  title: string;
  description: string;
  shortcutHint: string;
}): ReactElement {
  return (
    <Box
      component="section"
      aria-labelledby="primary-shortcut-help-title"
      sx={{
        display: 'grid',
        gridTemplateColumns: {
          xs: 'minmax(0, 1fr) max-content',
          sm: 'minmax(0, 26rem) max-content',
        },
        columnGap: 3,
        rowGap: 0.75,
        alignItems: 'center',
        width: 'fit-content',
        maxWidth: '100%',
        mt: 2,
        py: 1.25,
        px: 1.5,
        border: '1px solid',
        borderColor: 'divider',
        borderRadius: 1,
        bgcolor: 'action.hover',
      }}
    >
      <Box sx={{ minWidth: 0 }}>
        <Typography id="primary-shortcut-help-title" variant="subtitle2" sx={{ fontWeight: 700 }}>
          {title}
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.25 }}>
          {description}
        </Typography>
      </Box>
      <ShortcutBadges shortcutHint={shortcutHint} />
    </Box>
  );
}

export function ShortcutHelpSection({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <Box component="section" sx={{ mt: 2.5 }}>
      <Typography variant="subtitle2" color="text.secondary" sx={{ mb: 0.5, fontWeight: 600 }}>
        {title}
      </Typography>
      <List dense disablePadding sx={{ borderTop: '1px solid', borderColor: 'divider' }}>
        {children}
      </List>
    </Box>
  );
}
