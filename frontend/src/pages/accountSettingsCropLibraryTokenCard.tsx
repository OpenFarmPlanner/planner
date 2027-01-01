// Crop-library API-token management for the account settings page.
//
// A separate credential from accountSettingsApiTokensCard's project-bound
// tokens: platform-wide, superuser-only, and reaching only the official
// crop-species API (never a project's own data). See
// docs/crop-library-api-tokens.md. This card renders nothing for a
// non-superuser — the backend would reject creation anyway, but hiding the
// card avoids showing a button that always 403s.

import {
  Alert,
  Box,
  Button,
  Chip,
  Collapse,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Link,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { DataGrid, type GridColDef, type GridSortModel } from '@mui/x-data-grid';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { cropLibraryTokenAPI } from '../api/api';
import { CROP_LIBRARY_TOKEN_DOCS_URL } from '../api/apiDocsUrl';
import type { CropLibraryToken, CropLibraryTokenCreated, CropLibraryTokenScope } from '../api/types';
import { extractApiErrorMessage } from '../api/errors';
import { useAuth } from '../auth/useAuth';
import { useTranslation } from '../i18n';
import { getDataGridLocaleText } from '../components/data-grid/localeText';
import { mediumStackedFieldSx, wideSingleColumnFieldSx } from '../components/forms/formLayout';
import { actionButtonSx } from './accountSettingsForm';
import MomentCell from './AccountSettingsMomentCell';
import { MOMENT_COLUMN_MIN_WIDTH, settingsAccessTableSx, useWideSettingsTable } from './accountSettingsTable';
import { InlineEditor, SectionAlerts } from './accountSettingsCards';
import { useSubmitFieldErrors } from '../hooks/useSubmitFieldErrors';
import { SettingsSubsection } from '../components/settings/SettingsSection';
import { focusFirstInvalidField } from '../utils/formValidation';
import {
  TOKEN_MAX_LIFETIME_DAYS,
  expiryDateLimits,
  expiryRangeError,
  tokenCreateError,
} from './accountSettingsTokenExpiry';

const SCOPES: CropLibraryTokenScope[] = ['read', 'write'];

function isInactiveToken(token: CropLibraryToken): boolean {
  if (token.status === 'revoked' || token.status === 'expired' || token.revoked_at) {
    return true;
  }
  if (!token.expires_at) {
    return false;
  }
  const expiresAt = new Date(token.expires_at);
  return !Number.isNaN(expiresAt.getTime()) && expiresAt < new Date();
}

interface CropLibraryTokenTableProps {
  tokens: CropLibraryToken[];
  onRevoke: (token: CropLibraryToken) => void;
  showActions?: boolean;
}

const TOKEN_SORT_MODEL: GridSortModel = [{ field: 'created_at', sort: 'desc' }];

function getTimestamp(value: string | null): number {
  if (!value) {
    return 0;
  }
  const timestamp = new Date(value).getTime();
  return Number.isNaN(timestamp) ? 0 : timestamp;
}

function CropLibraryTokenTable({ tokens, onRevoke, showActions = true }: CropLibraryTokenTableProps) {
  const { t } = useTranslation('account');
  const wide = useWideSettingsTable();

  const columns = useMemo<GridColDef<CropLibraryToken>[]>(
    () => {
      const baseColumns: GridColDef<CropLibraryToken>[] = [
        {
          field: 'name',
          headerName: t('cropLibraryToken.columns.name'),
          flex: wide ? 1.5 : 1.7,
          minWidth: wide ? 130 : 240,
          renderCell: (params) => (
            <Typography
              variant="body2"
              title={`${t('cropLibraryToken.meta.prefix')}: ${params.row.token_prefix}...`}
              sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
            >
              {params.value}
            </Typography>
          ),
        },
        {
          field: 'scope',
          headerName: t('cropLibraryToken.columns.scope'),
          flex: 1,
          minWidth: wide ? 160 : 140,
          renderCell: (params) => (
            <Chip size="small" variant="outlined" label={t(`cropLibraryToken.scopes.${params.value}`)} />
          ),
        },
        {
          field: 'created_at',
          headerName: t('cropLibraryToken.columns.created'),
          flex: 1,
          minWidth: wide ? MOMENT_COLUMN_MIN_WIDTH : 150,
          valueGetter: (_value, row) => getTimestamp(row.created_at),
          renderCell: (params) => <MomentCell value={params.row.created_at} fallback="–" />,
        },
        {
          field: 'expires_at',
          headerName: t('cropLibraryToken.columns.expires'),
          flex: 1,
          minWidth: wide ? MOMENT_COLUMN_MIN_WIDTH : 150,
          valueGetter: (_value, row) => getTimestamp(row.expires_at),
          renderCell: (params) => (
            <MomentCell value={params.row.expires_at} fallback={t('cropLibraryToken.meta.never')} />
          ),
        },
        {
          field: 'last_used_at',
          headerName: t('cropLibraryToken.columns.lastUsed'),
          flex: 1,
          minWidth: wide ? 175 : 150,
          valueGetter: (_value, row) => getTimestamp(row.last_used_at),
          renderCell: (params) => (
            <MomentCell value={params.row.last_used_at} fallback={t('cropLibraryToken.meta.neverUsed')} />
          ),
        },
      ];

      if (!showActions) {
        return baseColumns;
      }

      return [
        ...baseColumns,
        {
          field: 'actions',
          headerName: t('cropLibraryToken.columns.action'),
          width: 150,
          minWidth: 150,
          sortable: false,
          filterable: false,
          align: 'right',
          headerAlign: 'right',
          renderCell: (params) => (
            params.row.status === 'active' ? (
              <Button
                color="error"
                variant="outlined"
                size="small"
                sx={actionButtonSx}
                onClick={() => onRevoke(params.row)}
              >
                {t('cropLibraryToken.actions.revoke')}
              </Button>
            ) : null
          ),
        },
      ];
    },
    [onRevoke, showActions, t, wide],
  );

  return (
    <DataGrid<CropLibraryToken>
      rows={tokens}
      columns={columns}
      autoHeight
      hideFooter
      disableRowSelectionOnClick
      initialState={{ sorting: { sortModel: TOKEN_SORT_MODEL } }}
      localeText={getDataGridLocaleText()}
      sx={settingsAccessTableSx}
    />
  );
}

export default function AccountSettingsCropLibraryTokenCard() {
  const { t } = useTranslation('account');
  const { user } = useAuth();

  const [tokens, setTokens] = useState<CropLibraryToken[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [createdToken, setCreatedToken] = useState<CropLibraryTokenCreated | null>(null);
  const [inactiveTokensOpen, setInactiveTokensOpen] = useState(false);

  const [name, setName] = useState('');
  const [scope, setScope] = useState<CropLibraryTokenScope>('read');
  const [expiresAt, setExpiresAt] = useState('');
  const [expiryError, setExpiryError] = useState<string | null>(null);
  const expiresAtInputRef = useRef<HTMLInputElement | null>(null);
  // The whole field is scrolled into view, so its scroll margin clears the sticky top bar.
  const focusExpiryField = (): void => {
    const input = expiresAtInputRef.current;
    focusFirstInvalidField([input && { focusTarget: input, scrollTarget: input.closest<HTMLElement>('.MuiFormControl-root') }]);
  };

  const isSuperuser = user?.is_superuser ?? false;

  const loadTokens = useCallback(async () => {
    setLoading(true);
    setListError(null);
    try {
      const response = await cropLibraryTokenAPI.list();
      setTokens(response.data);
    } catch (error) {
      setListError(extractApiErrorMessage(error, t, t('errors.generic')));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (isSuperuser) {
      void loadTokens();
    }
  }, [isSuperuser, loadTokens]);

  const { activeTokens, inactiveTokens } = useMemo(() => {
    const nextActiveTokens: CropLibraryToken[] = [];
    const nextInactiveTokens: CropLibraryToken[] = [];

    for (const token of tokens) {
      if (isInactiveToken(token)) {
        nextInactiveTokens.push(token);
      } else {
        nextActiveTokens.push(token);
      }
    }

    return { activeTokens: nextActiveTokens, inactiveTokens: nextInactiveTokens };
  }, [tokens]);

  const fields = useSubmitFieldErrors({
    name: name.trim() ? '' : t('cropLibraryToken.form.nameRequired'),
  });

  const resetForm = () => {
    fields.reset();
    setName('');
    setScope('read');
    setExpiresAt('');
    setExpiryError(null);
    setFormError(null);
  };

  const closeForm = () => {
    setFormOpen(false);
    resetForm();
  };

  const handleCreate = async () => {
    const complete = fields.validate();
    const rangeError = expiryRangeError(expiresAt, TOKEN_MAX_LIFETIME_DAYS, t);
    setExpiryError(rangeError);
    if (!complete) return;
    if (rangeError) {
      focusExpiryField();
      return;
    }
    setSubmitting(true);
    setFormError(null);
    setMessage(null);
    try {
      const response = await cropLibraryTokenAPI.create({
        name: name.trim(),
        scope,
        expires_at: expiresAt ? new Date(`${expiresAt}T23:59:59`).toISOString() : null,
      });
      setCreatedToken(response.data);
      closeForm();
      await loadTokens();
    } catch (error) {
      const rejection = tokenCreateError(error, t, t('errors.generic'));
      setFormError(rejection.formError);
      setExpiryError(rejection.expiryError);
      if (rejection.expiryError) {
        focusExpiryField();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevoke = async (token: CropLibraryToken) => {
    setMessage(null);
    setListError(null);
    try {
      await cropLibraryTokenAPI.revoke(token.id);
      setMessage(t('cropLibraryToken.revoked', { name: token.name }));
      await loadTokens();
    } catch (error) {
      setListError(extractApiErrorMessage(error, t, t('errors.generic')));
    }
  };

  if (!isSuperuser) {
    return null;
  }

  return (
    <SettingsSubsection title={t('cropLibraryToken.title')} description={t('cropLibraryToken.description')}>
      <Stack spacing={2}>
        <Typography variant="body2" color="text.secondary">
          <Link href={CROP_LIBRARY_TOKEN_DOCS_URL} target="_blank" rel="noopener noreferrer" underline="hover">
            {t('cropLibraryToken.docsLink')}
          </Link>
        </Typography>
        <SectionAlerts message={message} error={listError} />

        {loading ? (
          <Typography variant="body2" color="text.secondary">
            {t('cropLibraryToken.loading')}
          </Typography>
        ) : tokens.length === 0 ? (
          <Typography variant="body2" color="text.secondary">
            {t('cropLibraryToken.empty')}
          </Typography>
        ) : (
          <Stack spacing={1.5}>
            {activeTokens.length > 0 ? (
              <CropLibraryTokenTable tokens={activeTokens} onRevoke={(token) => void handleRevoke(token)} />
            ) : null}
            {inactiveTokens.length > 0 ? (
              <Box>
                <Button
                  type="button"
                  variant="text"
                  sx={actionButtonSx}
                  onClick={() => setInactiveTokensOpen((open) => !open)}
                  aria-expanded={inactiveTokensOpen}
                >
                  {t('cropLibraryToken.inactiveToggle', { count: inactiveTokens.length })}
                </Button>
                <Collapse in={inactiveTokensOpen} unmountOnExit>
                  <Box sx={{ pt: 1.5 }}>
                    <CropLibraryTokenTable
                      tokens={inactiveTokens}
                      onRevoke={(token) => void handleRevoke(token)}
                      showActions={false}
                    />
                  </Box>
                </Collapse>
              </Box>
            ) : null}
          </Stack>
        )}

        <Box>
          {!formOpen ? (
            <Button variant="outlined" sx={actionButtonSx} onClick={() => setFormOpen(true)}>
              {t('cropLibraryToken.actions.create')}
            </Button>
          ) : null}
        </Box>

        <InlineEditor
          open={formOpen}
          saveLabel={t('cropLibraryToken.actions.create')}
          onSave={() => void handleCreate()}
          onCancel={closeForm}
          submitting={submitting}
        >
          {formError ? <Alert severity="error">{formError}</Alert> : null}
          <TextField
            label={t('cropLibraryToken.form.name')}
            inputRef={fields.inputRefFor('name')}
            error={Boolean(fields.messageFor('name'))}
            helperText={fields.messageFor('name') || undefined}
            value={name}
            onChange={(event) => setName(event.target.value)}
            sx={wideSingleColumnFieldSx}
            slotProps={{ htmlInput: { maxLength: 120 } }}
          />
          <TextField
            select
            label={t('cropLibraryToken.form.scope')}
            value={scope}
            onChange={(event) => setScope(event.target.value as CropLibraryTokenScope)}
            sx={mediumStackedFieldSx}
            helperText={t(`cropLibraryToken.scopeHelp.${scope}`)}
          >
            {SCOPES.map((value) => (
              <MenuItem key={value} value={value}>
                {t(`cropLibraryToken.scopes.${value}`)}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            type="date"
            label={t('cropLibraryToken.form.expiresAt')}
            value={expiresAt}
            onChange={(event) => {
              setExpiresAt(event.target.value);
              setExpiryError(null);
            }}
            sx={mediumStackedFieldSx}
            error={Boolean(expiryError)}
            helperText={expiryError ?? t('cropLibraryToken.form.expiresAtHelper')}
            inputRef={expiresAtInputRef}
            slotProps={{ inputLabel: { shrink: true }, htmlInput: expiryDateLimits(TOKEN_MAX_LIFETIME_DAYS) }}
          />
        </InlineEditor>
      </Stack>

      <Dialog open={createdToken !== null} onClose={() => setCreatedToken(null)} fullWidth maxWidth="sm">
        <DialogTitle>{t('cropLibraryToken.created.title')}</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ pt: 1 }}>
            <Alert severity="warning">{t('cropLibraryToken.created.warning')}</Alert>
            <DialogContentText>{t('cropLibraryToken.created.description')}</DialogContentText>
            <TextField
              label={t('cropLibraryToken.created.tokenLabel')}
              value={createdToken?.token ?? ''}
              multiline
              minRows={2}
              sx={wideSingleColumnFieldSx}
              slotProps={{ htmlInput: { readOnly: true, 'aria-label': t('cropLibraryToken.created.tokenLabel') } }}
            />
            <DialogContentText>{t('cropLibraryToken.created.usageHint')}</DialogContentText>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button variant="contained" onClick={() => setCreatedToken(null)}>
            {t('cropLibraryToken.created.confirm')}
          </Button>
        </DialogActions>
      </Dialog>
    </SettingsSubsection>
  );
}
