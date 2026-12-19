import { useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Box, Button, FormHelperText, Stack, TextField } from '@mui/material';
import { getLocalizedFieldError, updatePublicDisplayName } from '../../../auth/authApi';
import { useAuth } from '../../../auth/useAuth';
import { focusFirstInvalidField } from '../../../utils/formValidation';

export interface PublicNameFormProps {
  t: (key: string, options?: Record<string, unknown>) => string;
  /** Called after the public name was stored and the session user refreshed. */
  onSaved?: () => void | Promise<void>;
  /** Called after a successful save and on cancel; the caller unmounts the form. */
  onClose: () => void;
  placeholder?: string;
  /** Render without a nested HTML `<form>` when mounted inside a dialog form. */
  nestedInForm?: boolean;
}

/** The inline "set a public name" editor shared by the anonymous-posting notices. */
export function PublicNameForm({
  t,
  onSaved,
  onClose,
  placeholder,
  nestedInForm = false,
}: PublicNameFormProps) {
  const { refreshUser } = useAuth();
  const inputId = useId();
  const errorId = `${inputId}-error`;
  const hintId = `${inputId}-hint`;
  const [name, setName] = useState('');
  const [requiredError, setRequiredError] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const errorMessage = requiredError
    ? t('library.page.discussion.anonymousNotice.publicNameRequired')
    : saveError;

  const submitName = async (): Promise<void> => {
    if (saving || savingRef.current) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      setRequiredError(true);
      setSaveError(null);
      focusFirstInvalidField([{ focusTarget: inputRef.current, scrollTarget: containerRef.current }]);
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setRequiredError(false);
    setSaveError(null);
    try {
      await updatePublicDisplayName(trimmedName);
      await refreshUser();
      await onSaved?.();
      onClose();
    } catch (error) {
      setSaveError(getLocalizedFieldError(error, 'public_display_name') ?? t('library.page.discussion.anonymousNotice.saveError'));
      setSaving(false);
    } finally {
      savingRef.current = false;
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    event.stopPropagation();
    void submitName();
  };

  const handleNestedKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (nestedInForm && event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      void submitName();
    }
  };

  const fields = (
    <>
      <Box ref={containerRef}>
        <TextField
          id={inputId}
          inputRef={inputRef}
          autoFocus
          required
          fullWidth
          size="small"
          label={t('library.page.discussion.anonymousNotice.publicNameLabel')}
          placeholder={placeholder}
          value={name}
          onChange={(event) => {
            const nextValue = event.target.value;
            setName(nextValue);
            if (requiredError && nextValue.trim()) {
              setRequiredError(false);
            }
            if (saveError) {
              setSaveError(null);
            }
          }}
          error={Boolean(errorMessage)}
          disabled={saving}
          slotProps={{
            htmlInput: {
              maxLength: 255,
              onKeyDown: handleNestedKeyDown,
              'aria-describedby': errorMessage ? `${errorId} ${hintId}` : hintId,
            },
          }}
        />
        {errorMessage ? (
          <FormHelperText id={errorId} error sx={{ mx: 1.75 }}>
            {errorMessage}
          </FormHelperText>
        ) : null}
        <FormHelperText id={hintId} sx={{ mx: 1.75 }}>
          {t('library.page.discussion.anonymousNotice.publicNameHelper')}
        </FormHelperText>
      </Box>
      <Stack direction="row" spacing={1}>
        <Button
          type={nestedInForm ? 'button' : 'submit'}
          onClick={nestedInForm ? () => void submitName() : undefined}
          variant="contained"
          size="small"
          disabled={saving}
        >
          {t('library.page.discussion.anonymousNotice.save')}
        </Button>
        <Button type="button" size="small" onClick={onClose} disabled={saving}>
          {t('library.page.discussion.anonymousNotice.cancel')}
        </Button>
      </Stack>
    </>
  );

  if (nestedInForm) {
    return (
      <Box sx={{ display: 'grid', gap: 1, mt: 1.5 }}>
        {fields}
      </Box>
    );
  }

  return (
    <Box component="form" noValidate onSubmit={handleSubmit} sx={{ display: 'grid', gap: 1, mt: 1.5 }}>
      {fields}
    </Box>
  );
}


