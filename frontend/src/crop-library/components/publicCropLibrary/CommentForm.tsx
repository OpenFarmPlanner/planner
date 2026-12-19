import { useRef, useState, type FormEvent, type Ref } from 'react';
import { Box, Button, Stack, TextField } from '@mui/material';
import { useForkRef } from '@mui/material/utils';

import { DisabledActionTooltip } from '../../../components/DisabledActionTooltip';
import { focusFirstInvalidField } from '../../../utils/formValidation';

export interface CommentFormProps {
  body: string;
  disabled?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  label: string;
  submitLabel: string;
  t: (key: string, options?: Record<string, unknown>) => string;
  onBodyChange: (body: string) => void;
  onCancel?: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

export function CommentForm({
  body,
  disabled = false,
  inputRef,
  label,
  submitLabel,
  t,
  onBodyChange,
  onCancel,
  onSubmit,
}: CommentFormProps) {
  const [showRequiredError, setShowRequiredError] = useState(false);
  const localInputRef = useRef<HTMLInputElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mergedInputRef = useForkRef(localInputRef, inputRef);
  const bodyError = showRequiredError && !body.trim();

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (disabled) return;
    if (!body.trim()) {
      setShowRequiredError(true);
      focusFirstInvalidField([{ focusTarget: localInputRef.current, scrollTarget: containerRef.current }]);
      return;
    }
    setShowRequiredError(false);
    onSubmit(event);
  };

  return (
    <Box component="form" noValidate onSubmit={handleSubmit} sx={{ display: 'grid', gap: 1, maxWidth: 720 }}>
      <Box ref={containerRef}>
        <TextField
          inputRef={mergedInputRef}
          label={label}
          value={body}
          onChange={(event) => {
            const nextValue = event.target.value;
            if (showRequiredError && nextValue.trim()) {
              setShowRequiredError(false);
            }
            onBodyChange(nextValue);
          }}
          error={bodyError}
          helperText={bodyError ? t('library.page.discussion.commentRequired') : undefined}
          slotProps={{ htmlInput: { 'aria-required': true } }}
          fullWidth
          multiline
          minRows={2}
          maxRows={8}
        />
      </Box>
      <Stack direction="row" spacing={1}>
        <DisabledActionTooltip title={disabled ? t('common:disabledReasons.busy') : ''}>
          <Button type="submit" variant="contained" disabled={disabled}>
            {submitLabel}
          </Button>
        </DisabledActionTooltip>
        {onCancel ? (
          <Button type="button" onClick={onCancel} disabled={disabled}>
            {t('library.page.discussion.cancel')}
          </Button>
        ) : null}
      </Stack>
    </Box>
  );
}

