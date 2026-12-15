import { useState, type FormEvent } from 'react';
import { Box, Button, Stack, TextField } from '@mui/material';
import { getLocalizedFieldError, updatePublicDisplayName } from '../../../auth/authApi';
import { useAuth } from '../../../auth/useAuth';
import { DisabledActionTooltip } from '../../../components/DisabledActionTooltip';

export interface PublicNameFormProps {
  t: (key: string, options?: Record<string, unknown>) => string;
  /** Called after the public name was stored and the session user refreshed. */
  onSaved?: () => void | Promise<void>;
  /** Called after a successful save and on cancel; the caller unmounts the form. */
  onClose: () => void;
  placeholder?: string;
  /** Tooltip explaining the disabled "Save" button while the field is empty. */
  emptyNameHint?: string;
}

/** The inline "set a public name" editor shared by the anonymous-posting notices. */
export function PublicNameForm({ t, onSaved, onClose, placeholder, emptyNameHint }: PublicNameFormProps) {
  const { refreshUser } = useAuth();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    event.stopPropagation();
    setSaving(true);
    setError(null);
    try {
      await updatePublicDisplayName(name.trim());
      await refreshUser();
      await onSaved?.();
      onClose();
    } catch (saveError) {
      setError(getLocalizedFieldError(saveError, 'public_display_name') ?? t('library.page.discussion.anonymousNotice.saveError'));
      setSaving(false);
    }
  };

  const emptyName = !name.trim();
  const saveButton = (
    <Button type="submit" variant="contained" size="small" disabled={saving || emptyName}>
      {t('library.page.discussion.anonymousNotice.save')}
    </Button>
  );

  return (
    <Box component="form" onSubmit={(event) => void handleSubmit(event)} sx={{ display: 'grid', gap: 1, mt: 1.5 }}>
      <TextField
        autoFocus
        size="small"
        label={t('library.page.discussion.anonymousNotice.publicNameLabel')}
        placeholder={placeholder}
        value={name}
        onChange={(event) => setName(event.target.value)}
        error={Boolean(error)}
        helperText={error ?? t('library.page.discussion.anonymousNotice.publicNameHelper')}
        disabled={saving}
        slotProps={{ htmlInput: { maxLength: 255 } }}
      />
      <Stack direction="row" spacing={1}>
        {emptyNameHint ? (
          <DisabledActionTooltip title={emptyName && !saving ? emptyNameHint : ''}>{saveButton}</DisabledActionTooltip>
        ) : saveButton}
        <Button size="small" onClick={onClose} disabled={saving}>
          {t('library.page.discussion.anonymousNotice.cancel')}
        </Button>
      </Stack>
    </Box>
  );
}
