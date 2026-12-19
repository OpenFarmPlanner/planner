import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  TextField,
} from '@mui/material';

import { useTranslation } from '../i18n';
import { DisabledActionTooltip } from '../components/DisabledActionTooltip';
import { focusFirstInvalidField } from '../utils/formValidation';

interface CreateProjectDialogProps {
  open: boolean;
  name: string;
  onNameChange: (value: string) => void;
  isCreating: boolean;
  onClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

/**
 * Presentational create-project dialog. The draft name, submit handler and
 * open state live in RootLayout.tsx; this component only renders the form.
 */
export function CreateProjectDialog({
  open,
  name,
  onNameChange,
  isCreating,
  onClose,
  onSubmit,
}: CreateProjectDialogProps) {
  const { t } = useTranslation('navigation');
  const fieldRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const hasAppliedOpeningFocusRef = useRef(false);
  const [prevOpen, setPrevOpen] = useState(open);
  const [nameRequiredError, setNameRequiredError] = useState(false);
  const [invalidFocusSeq, setInvalidFocusSeq] = useState(0);

  if (open !== prevOpen) {
    setPrevOpen(open);
    if (!open) {
      setNameRequiredError(false);
      setInvalidFocusSeq(0);
    }
  }

  const focusProjectNameInput = useCallback((input: HTMLInputElement): void => {
    input.focus({ preventScroll: true });
    if (input.value) {
      input.select();
      return;
    }
    input.setSelectionRange(input.value.length, input.value.length);
  }, []);

  const setProjectNameInputRef = useCallback((input: HTMLInputElement | null): void => {
    inputRef.current = input;
    if (!input || !open || hasAppliedOpeningFocusRef.current) {
      return;
    }
    hasAppliedOpeningFocusRef.current = true;
    focusProjectNameInput(input);
  }, [focusProjectNameInput, open]);

  useEffect(() => {
    if (!open) {
      hasAppliedOpeningFocusRef.current = false;
      return;
    }
    if (!inputRef.current || hasAppliedOpeningFocusRef.current) {
      return;
    }
    hasAppliedOpeningFocusRef.current = true;
    focusProjectNameInput(inputRef.current);
  }, [focusProjectNameInput, open]);

  useEffect(() => {
    if (invalidFocusSeq === 0) {
      return;
    }
    focusFirstInvalidField([{ focusTarget: inputRef.current, scrollTarget: fieldRef.current }]);
  }, [invalidFocusSeq]);

  const showNameError = nameRequiredError && !name.trim();
  const busyTooltip = isCreating ? t('common:disabledReasons.busy') : '';

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (isCreating) {
      return;
    }
    if (!name.trim()) {
      setNameRequiredError(true);
      setInvalidFocusSeq((seq) => seq + 1);
      return;
    }
    onSubmit(event);
  };

  return (
    <Dialog open={open} onClose={isCreating ? undefined : onClose} fullWidth maxWidth="xs">
      <Box component="form" noValidate onSubmit={handleFormSubmit}>
        <DialogTitle>{t('projectSwitcher.createDialogTitle')}</DialogTitle>
        <DialogContent sx={{ pt: 1, pb: 1 }}>
          <Stack spacing={1.5} sx={{ mt: 0.5 }}>
            <TextField
              ref={fieldRef}
              label={t('projectSwitcher.createNameLabel')}
              value={name}
              onChange={(event) => {
                const nextValue = event.target.value;
                onNameChange(nextValue);
                if (nameRequiredError && nextValue.trim() !== '') {
                  setNameRequiredError(false);
                }
              }}
              error={showNameError}
              helperText={showNameError ? t('projectSwitcher.createNameRequired') : undefined}
              disabled={isCreating}
              autoFocus
              inputRef={setProjectNameInputRef}
              fullWidth
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <DisabledActionTooltip title={busyTooltip}>
            <Button type="button" onClick={onClose} disabled={isCreating}>
              {t('projectSwitcher.createCancel')}
            </Button>
          </DisabledActionTooltip>
          <DisabledActionTooltip title={busyTooltip}>
            <Button type="submit" variant="contained" disabled={isCreating}>
              {t('projectSwitcher.createSubmit')}
            </Button>
          </DisabledActionTooltip>
        </DialogActions>
      </Box>
    </Dialog>
  );
}
