import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { extractApiErrorMessage } from '../../api/errors';
import { SaveErrorAlert } from '../../deployAnnouncement/SaveErrorAlert';
import {
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  TextField,
} from '@mui/material';
import { supplierAPI } from '../../api/api';
import type { Supplier } from '../../api/types';
import { useTranslation } from '../../i18n';
import { wideFieldSx } from '../forms/formLayout';
import { DisabledActionTooltip } from '../DisabledActionTooltip';
import { useOverlayHistory } from '../../hooks/useOverlayHistory';
import { focusFirstInvalidField } from '../../utils/formValidation';

interface SupplierDraft {
  name: string;
  homepage_url: string;
}

interface SupplierFieldErrors {
  name?: string;
  homepage_url?: string;
}

interface SupplierFormDialogProps {
  open: boolean;
  supplier?: Supplier | null;
  title?: ReactNode;
  submitLabel?: ReactNode;
  trackHistory?: boolean;
  onClose: () => void;
  onSaved: (supplier: Supplier) => Promise<void> | void;
}

const SUPPLIER_NAME_MAX_LENGTH = 200;
const SUPPLIER_HOMEPAGE_MAX_LENGTH = 2048;

const normalizeUrl = (input: string): string => {
  const trimmed = input.trim();
  if (!trimmed) return trimmed;

  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  return `https://${trimmed}`;
};

const isValidUrl = (url: string): boolean => {
  try {
    const parsedUrl = new URL(url);
    return parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:';
  } catch {
    return false;
  }
};

export function SupplierFormDialog({
  open,
  supplier,
  title,
  submitLabel,
  trackHistory = false,
  onClose,
  onSaved,
}: SupplierFormDialogProps) {
  const { t } = useTranslation('suppliers');
  const [draft, setDraft] = useState<SupplierDraft>({ name: '', homepage_url: '' });
  const [fieldErrors, setFieldErrors] = useState<SupplierFieldErrors>({});
  const [error, setError] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [invalidFocusRequest, setInvalidFocusRequest] = useState<{
    seq: number;
    target: 'name' | 'homepage_url';
  } | null>(null);
  const isSavingRef = useRef(false);
  const nameFieldRef = useRef<HTMLDivElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const homepageFieldRef = useRef<HTMLDivElement | null>(null);
  const homepageInputRef = useRef<HTMLInputElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    if (!invalidFocusRequest) return;
    focusFirstInvalidField([
      invalidFocusRequest.target === 'name' && { focusTarget: nameInputRef.current, scrollTarget: nameFieldRef.current },
      invalidFocusRequest.target === 'homepage_url' && {
        focusTarget: homepageInputRef.current, scrollTarget: homepageFieldRef.current,
      },
    ]);
  }, [invalidFocusRequest]);

  useEffect(() => {
    if (!open) {
      return;
    }

    setDraft({
      name: supplier?.name ?? '',
      homepage_url: supplier?.homepage_url ?? '',
    });
    setFieldErrors({});
    setError('');
    setIsSaving(false);
    setInvalidFocusRequest(null);
    isSavingRef.current = false;

    const focusId = window.setTimeout(() => {
      nameInputRef.current?.focus();
    }, 0);
    return () => window.clearTimeout(focusId);
  }, [open, supplier]);

  const saveSupplier = async (): Promise<void> => {
    if (isSavingRef.current) {
      return;
    }

    const name = draft.name.trim();
    const normalizedUrl = normalizeUrl(draft.homepage_url);
    const validationErrors: SupplierFieldErrors = {};
    if (!name) {
      validationErrors.name = t('nameRequired');
    } else if (Array.from(name).length > SUPPLIER_NAME_MAX_LENGTH) {
      validationErrors.name = t('auth:error.messages.maxLength', { count: SUPPLIER_NAME_MAX_LENGTH });
    }
    if (Array.from(normalizedUrl).length > SUPPLIER_HOMEPAGE_MAX_LENGTH) {
      validationErrors.homepage_url = t('auth:error.messages.maxLength', { count: SUPPLIER_HOMEPAGE_MAX_LENGTH });
    } else if (normalizedUrl && !isValidUrl(normalizedUrl)) {
      validationErrors.homepage_url = t('invalidUrl');
    }
    if (validationErrors.name || validationErrors.homepage_url) {
      setError('');
      setFieldErrors(validationErrors);
      setInvalidFocusRequest((prev) => ({
        seq: (prev?.seq ?? 0) + 1,
        target: validationErrors.name ? 'name' : 'homepage_url',
      }));
      return;
    }

    try {
      isSavingRef.current = true;
      setIsSaving(true);
      setError('');
      setFieldErrors({});

      const payload = {
        name,
        homepage_url: normalizedUrl,
        allowed_domains: [],
      };
      const response = supplier?.id
        ? await supplierAPI.update(supplier.id, payload)
        : await supplierAPI.create(payload.name, payload.homepage_url, []);

      await onSaved(response.data);
      onClose();
    } catch (saveError) {
      let fieldsShown = false;
      const message = extractApiErrorMessage(saveError, t, t('saveError'), 'supplier_save', fields => {
        if (Object.keys(fields).length && Object.keys(fields).every(key => key === 'name' || key === 'homepage_url')) {
          fieldsShown = true;
          setFieldErrors(fields);
          setInvalidFocusRequest((prev) => ({
            seq: (prev?.seq ?? 0) + 1,
            target: fields.name ? 'name' : 'homepage_url',
          }));
        }
      });
      if (!fieldsShown) setError(message);
    } finally {
      isSavingRef.current = false;
      setIsSaving(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void saveSupplier();
  };

  const handleClose = useCallback((): void | false => {
    if (isSavingRef.current) return false;
    onClose();
  }, [onClose]);
  useOverlayHistory({ open, onClose: handleClose, enabled: trackHistory, historyKey: 'supplierFormDialog' });

  useEffect(() => {
    if (!open) {
      return;
    }

    const handleEscape = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape' || isSavingRef.current) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      handleClose();
    };

    document.addEventListener('keydown', handleEscape, true);
    return () => document.removeEventListener('keydown', handleEscape, true);
  }, [handleClose, open]);

  return (
    <Dialog open={open} onClose={handleClose} fullWidth maxWidth="sm" aria-labelledby={titleId}>
      <Box component="form" noValidate onSubmit={handleSubmit}>
        <DialogTitle id={titleId}>{title ?? (supplier?.id ? t('edit') : t('create'))}</DialogTitle>
        <DialogContent>
          <TextField
            ref={nameFieldRef}
            inputRef={nameInputRef}
            margin="dense"
            sx={wideFieldSx}
            label={t('name')}
            value={draft.name}
            error={Boolean(fieldErrors.name)}
            helperText={fieldErrors.name}
            disabled={isSaving}
            onChange={(event) => {
              const value = event.target.value;
              setDraft((prev) => ({ ...prev, name: value }));
              setFieldErrors((prev) => ({ ...prev, name: undefined }));
            }}
          />
          <TextField
            ref={homepageFieldRef}
            inputRef={homepageInputRef}
            margin="dense"
            sx={wideFieldSx}
            label={t('homepage')}
            value={draft.homepage_url}
            error={Boolean(fieldErrors.homepage_url)}
            helperText={fieldErrors.homepage_url}
            disabled={isSaving}
            onChange={(event) => {
              const value = event.target.value;
              setDraft((prev) => ({ ...prev, homepage_url: value }));
              setFieldErrors((prev) => ({ ...prev, homepage_url: undefined }));
            }}
          />
          {error ? <SaveErrorAlert sx={{ mt: 2 }}>{error}</SaveErrorAlert> : null}
        </DialogContent>
        <DialogActions>
          <DisabledActionTooltip title={isSaving ? t('common:disabledReasons.busy') : ''}>
            <Button type="button" onClick={handleClose} disabled={isSaving}>{t('cancel')}</Button>
          </DisabledActionTooltip>
          <DisabledActionTooltip title={isSaving ? t('common:disabledReasons.busy') : ''}>
            <Button type="submit" disabled={isSaving} variant="contained" startIcon={isSaving ? <CircularProgress size={16} color="inherit" /> : undefined}>
              <span>{submitLabel ?? t('save')}</span>
            </Button>
          </DisabledActionTooltip>
        </DialogActions>
      </Box>
    </Dialog>
  );
}
