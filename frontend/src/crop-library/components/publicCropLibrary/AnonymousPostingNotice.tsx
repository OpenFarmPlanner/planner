import { useState } from 'react';
import { Alert, Button } from '@mui/material';
import { PublicNameForm } from './PublicNameForm';

export interface AnonymousPostingNoticeProps {
  t: (key: string, options?: Record<string, unknown>) => string;
  /** Called after the public name was stored and the session user refreshed. */
  onSaved?: () => void | Promise<void>;
  /** Override the default discussion notice message key when reused in other forms. */
  messageKey?: string;
}

/**
 * Tells a signed-in author without a public name that they appear as
 * "Anonym N" and lets them set a name inline. Posting anonymously stays possible.
 */
export function AnonymousPostingNotice({
  t,
  onSaved,
  messageKey = 'library.page.discussion.anonymousNotice.message',
}: AnonymousPostingNoticeProps) {
  const [editing, setEditing] = useState(false);

  return (
    <Alert
      severity="info"
      sx={{
        flexWrap: { xs: 'wrap', sm: 'nowrap' },
        '& .MuiAlert-action': {
          alignItems: 'center',
          pt: { xs: 0.5, sm: 0 },
          pl: { xs: 0, sm: 1.5 },
          mr: 0,
          ml: { xs: 0, sm: 'auto' },
          width: { xs: '100%', sm: 'auto' },
          justifyContent: { xs: 'flex-start', sm: 'flex-end' },
        },
      }}
      action={editing ? undefined : (
        <Button
          color="inherit"
          size="small"
          sx={{ whiteSpace: { xs: 'normal', sm: 'nowrap' }, textAlign: 'left', px: { xs: 0.5, sm: 1 } }}
          onClick={() => setEditing(true)}
        >
          {t('library.page.discussion.anonymousNotice.setPublicName')}
        </Button>
      )}
    >
      {t(messageKey)}
      {editing ? <PublicNameForm t={t} onSaved={onSaved} onClose={() => setEditing(false)} /> : null}
    </Alert>
  );
}
