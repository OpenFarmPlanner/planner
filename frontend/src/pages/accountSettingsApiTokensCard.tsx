// API-token management for the account settings page.
//
// A token is bound to exactly one project and can never be pointed at another
// one, so the project is chosen at creation time and shown read-only
// afterwards. The plaintext value is displayed once, in a dialog the user has
// to dismiss deliberately — the backend stores only a hash and cannot show it
// again.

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
  FormControlLabel,
  FormHelperText,
  Link,
  MenuItem,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import { DataGrid, type GridColDef, type GridSortModel } from '@mui/x-data-grid';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { apiTokenAPI } from '../api/api';
import { API_DOCS_URL } from '../api/apiDocsUrl';
import type { ApiToken, ApiTokenCreated, ApiTokenScope } from '../api/types';
import { extractApiErrorMessage } from '../api/errors';
import { useAuth } from '../auth/useAuth';
import { useTranslation } from '../i18n';
import { getDataGridLocaleText } from '../components/data-grid/localeText';
import { mediumStackedFieldSx, wideSingleColumnFieldSx } from '../components/forms/formLayout';
import { actionButtonSx } from './accountSettingsForm';
import { getActiveFormattingLocale } from '../utils/numberLocalization';
import MomentCell from './AccountSettingsMomentCell';
import { settingsAccessTableSx, useWideSettingsTable } from './accountSettingsTable';
import { InlineEditor, SectionAlerts } from './accountSettingsCards';
import { useSubmitFieldErrors } from '../hooks/useSubmitFieldErrors';
import { SettingsSubsection } from '../components/settings/SettingsSection';
import { settingsFlatAlertSx } from '../components/settings/settingsStyles';
import { focusFirstInvalidField } from '../utils/formValidation';
import {
  TOKEN_MAX_LIFETIME_DAYS,
  dateInputInDays,
  expiryDateLimits,
  expiryRangeError,
  tokenCreateError,
} from './accountSettingsTokenExpiry';

const SCOPES: ApiTokenScope[] = ['read', 'write', 'delete'];
// Mirrors LIBRARY_DIRECT_EDIT_MAX_LIFETIME_DAYS in backend/farm/models/agent_api.py (#2761).
const LIBRARY_DIRECT_EDIT_MAX_LIFETIME_DAYS = 7;
// Preselected lifetime when switching on prepare-only library changes (#3161).
const LIBRARY_PREPARE_CHANGES_DEFAULT_LIFETIME_DAYS = 90;

function formatDateInput(value: string): string {
  return new Date(`${value}T00:00:00`).toLocaleDateString(getActiveFormattingLocale());
}

function isInactiveToken(token: ApiToken): boolean {
  if (token.status === 'revoked' || token.status === 'expired' || token.revoked_at) {
    return true;
  }
  if (!token.expires_at) {
    return false;
  }
  const expiresAt = new Date(token.expires_at);
  return !Number.isNaN(expiresAt.getTime()) && expiresAt < new Date();
}

interface ApiTokenTableProps {
  tokens: ApiToken[];
  onRevoke: (token: ApiToken) => void;
  showActions?: boolean;
}

const API_TOKEN_SORT_MODEL: GridSortModel = [{ field: 'created_at', sort: 'desc' }];

function getTimestamp(value: string | null): number {
  if (!value) {
    return 0;
  }
  const timestamp = new Date(value).getTime();
  return Number.isNaN(timestamp) ? 0 : timestamp;
}

function ApiTokenTable({ tokens, onRevoke, showActions = true }: ApiTokenTableProps) {
  const { t } = useTranslation('account');
  const wide = useWideSettingsTable();

  const columns = useMemo<GridColDef<ApiToken>[]>(
    () => {
      const baseColumns: GridColDef<ApiToken>[] = [
        {
          field: 'name',
          headerName: t('apiTokens.columns.name'),
          flex: wide ? 1.5 : 1.7,
          minWidth: wide ? 130 : 240,
          renderCell: (params) => (
            <Typography
              variant="body2"
              title={`${t('apiTokens.meta.prefix')}: ${params.row.token_prefix}...`}
              sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
            >
              {params.value}
            </Typography>
          ),
        },
        {
          field: 'scope',
          headerName: t('apiTokens.columns.scope'),
          flex: wide ? 1.2 : 1,
          minWidth: wide ? 170 : 140,
          renderCell: (params) => (
            <Stack
              direction="row"
              useFlexGap
              sx={{
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 0.5,
                py: 0.75,
                minWidth: 0,
                '& .MuiChip-root': { height: 'auto', minHeight: 24 },
                '& .MuiChip-label': { whiteSpace: 'normal', py: 0.25 },
              }}
            >
              <Chip size="small" variant="outlined" label={t(`apiTokens.scopes.${params.value}`)} />
              {params.row.library_changes === 'direct' ? (
                <Chip size="small" color="warning" variant="outlined" label={t('apiTokens.libraryDirectEdit')} />
              ) : null}
              {params.row.library_changes === 'prepare' ? (
                <Chip size="small" color="info" variant="outlined" label={t('apiTokens.libraryPrepareChanges')} />
              ) : null}
              {params.row.library_moderation_read ? (
                <Chip size="small" color="info" variant="outlined" label={t('apiTokens.libraryModerationRead')} />
              ) : null}
              {params.row.library_moderation_suggest ? (
                <Chip size="small" color="info" variant="outlined" label={t('apiTokens.libraryModerationSuggest')} />
              ) : null}
            </Stack>
          ),
        },
        {
          field: 'project_name',
          headerName: t('apiTokens.columns.project'),
          flex: 1,
          minWidth: wide ? 130 : 160,
          renderCell: wide
            ? (params) => (
              <Typography variant="body2" sx={{ py: 0.75, overflowWrap: 'anywhere' }}>
                {params.value}
              </Typography>
            )
            : undefined,
        },
        {
          field: 'created_at',
          headerName: t('apiTokens.columns.created'),
          flex: 1,
          minWidth: wide ? 140 : 150,
          valueGetter: (_value, row) => getTimestamp(row.created_at),
          renderCell: (params) => <MomentCell value={params.row.created_at} fallback="–" />,
        },
        {
          field: 'expires_at',
          headerName: t('apiTokens.columns.expires'),
          flex: 1,
          minWidth: wide ? 140 : 150,
          valueGetter: (_value, row) => getTimestamp(row.expires_at),
          renderCell: (params) => (
            <MomentCell value={params.row.expires_at} fallback={t('apiTokens.meta.never')} />
          ),
        },
        {
          field: 'last_used_at',
          headerName: t('apiTokens.columns.lastUsed'),
          flex: 1,
          minWidth: wide ? 175 : 150,
          valueGetter: (_value, row) => getTimestamp(row.last_used_at),
          renderCell: (params) => (
            <MomentCell value={params.row.last_used_at} fallback={t('apiTokens.meta.neverUsed')} />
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
          headerName: t('apiTokens.columns.action'),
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
                {t('apiTokens.actions.revoke')}
              </Button>
            ) : null
          ),
        },
      ];
    },
    [onRevoke, showActions, t, wide],
  );

  return (
    <DataGrid<ApiToken>
      rows={tokens}
      columns={columns}
      autoHeight
      getRowHeight={() => 'auto'}
      hideFooter
      disableRowSelectionOnClick
      initialState={{ sorting: { sortModel: API_TOKEN_SORT_MODEL } }}
      localeText={getDataGridLocaleText()}
      sx={settingsAccessTableSx}
    />
  );
}

export default function AccountSettingsApiTokensCard() {
  const { t } = useTranslation('account');
  const { user } = useAuth();

  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [createdToken, setCreatedToken] = useState<ApiTokenCreated | null>(null);
  const [inactiveTokensOpen, setInactiveTokensOpen] = useState(false);

  const [name, setName] = useState('');
  const [projectId, setProjectId] = useState<number | ''>('');
  const [scope, setScope] = useState<ApiTokenScope>('read');
  const [expiresAt, setExpiresAt] = useState('');
  const [libraryDirectEdit, setLibraryDirectEdit] = useState(false);
  const [libraryPrepareChanges, setLibraryPrepareChanges] = useState(false);
  const [libraryModerationRead, setLibraryModerationRead] = useState(false);
  const [libraryModerationSuggest, setLibraryModerationSuggest] = useState(false);
  const [expiryError, setExpiryError] = useState<string | null>(null);
  const expiresAtInputRef = useRef<HTMLInputElement | null>(null);
  // Tracks the auto-filled 90-day date while the user has not edited it (#3161).
  const preselectedExpiryRef = useRef<string | null>(null);
  // The whole field is scrolled into view, so its scroll margin clears the sticky top bar.
  const focusExpiryField = (): void => {
    const input = expiresAtInputRef.current;
    focusFirstInvalidField([input && { focusTarget: input, scrollTarget: input.closest<HTMLElement>('.MuiFormControl-root') }]);
  };

  const memberships = useMemo(() => user?.memberships ?? [], [user?.memberships]);
  // Only a public-library moderator may opt a token into read-only moderation queue access (#2503).
  const canReadLibraryModeration = Boolean(
    user?.is_public_library_moderator || user?.is_staff || user?.is_superuser,
  );
  // Moderators and superusers may let a writing token prepare library changes
  // for confirmation in moderation (#2931); only a superuser's token may edit
  // the library live (#1650). The two options exclude each other.
  const canPrepareLibraryChanges = canReadLibraryModeration && scope !== 'read';
  const canEditLibraryDirectly = canPrepareLibraryChanges && Boolean(user?.is_superuser);
  const editsLibraryDirectly = canEditLibraryDirectly && libraryDirectEdit;
  const preparesLibraryChanges = canPrepareLibraryChanges && libraryPrepareChanges;
  const changesLibrary = editsLibraryDirectly || preparesLibraryChanges;
  const latestDirectEditExpiry = dateInputInDays(LIBRARY_DIRECT_EDIT_MAX_LIFETIME_DAYS);
  const latestPrepareExpiry = dateInputInDays(TOKEN_MAX_LIFETIME_DAYS);
  const expiryLimits = expiryDateLimits(
    editsLibraryDirectly ? LIBRARY_DIRECT_EDIT_MAX_LIFETIME_DAYS : TOKEN_MAX_LIFETIME_DAYS,
  );

  const loadTokens = useCallback(async () => {
    setLoading(true);
    setListError(null);
    try {
      const response = await apiTokenAPI.list();
      setTokens(response.data);
    } catch (error) {
      setListError(extractApiErrorMessage(error, t, t('errors.generic')));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void loadTokens();
  }, [loadTokens]);

  useEffect(() => {
    if (projectId === '' && memberships.length > 0) {
      setProjectId(memberships[0].project_id);
    }
  }, [memberships, projectId]);

  const { activeTokens, inactiveTokens } = useMemo(() => {
    const nextActiveTokens: ApiToken[] = [];
    const nextInactiveTokens: ApiToken[] = [];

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
    name: name.trim() ? '' : t('apiTokens.form.nameRequired'),
  });

  const clearPreselectedExpiryIfUntouched = () => {
    if (preselectedExpiryRef.current !== null && expiresAt === preselectedExpiryRef.current) {
      setExpiresAt('');
      preselectedExpiryRef.current = null;
    }
  };

  const resetForm = () => {
    fields.reset();
    setName('');
    setScope('read');
    setExpiresAt('');
    preselectedExpiryRef.current = null;
    setLibraryDirectEdit(false);
    setLibraryPrepareChanges(false);
    setLibraryModerationRead(false);
    setLibraryModerationSuggest(false);
    setExpiryError(null);
    setFormError(null);
  };

  /** A token that changes the crop library needs an expiry within its option's lifetime (#2761, #2931, #3161). */
  const directEditExpiryError = (): string | null => {
    if (!changesLibrary) {
      return null;
    }
    const maxExpiry = editsLibraryDirectly ? latestDirectEditExpiry : latestPrepareExpiry;
    const date = formatDateInput(maxExpiry);
    if (!expiresAt) {
      return editsLibraryDirectly
        ? t('apiTokens.form.expiresAtDirectEditRequired', { date })
        : t('apiTokens.form.expiresAtPrepareRequired', { date });
    }
    if (expiresAt > maxExpiry) {
      return t('apiTokens.form.expiresAtDirectEditTooLate', { date });
    }
    return null;
  };

  const closeForm = () => {
    setFormOpen(false);
    resetForm();
  };

  const handleCreate = async () => {
    // A project is preselected as soon as there is one; without any the form cannot be opened.
    if (projectId === '') {
      return;
    }
    const complete = fields.validate();
    const nextExpiryError = directEditExpiryError() ?? expiryRangeError(expiresAt, TOKEN_MAX_LIFETIME_DAYS, t);
    setExpiryError(nextExpiryError);
    if (!complete) return;
    if (nextExpiryError) {
      focusExpiryField();
      return;
    }
    setSubmitting(true);
    setFormError(null);
    setMessage(null);
    try {
      const response = await apiTokenAPI.create({
        name: name.trim(),
        project: projectId,
        scope,
        // A date input yields a plain date; the API expects a timestamp, and
        // end-of-day keeps the token usable for the whole chosen day.
        expires_at: expiresAt ? new Date(`${expiresAt}T23:59:59`).toISOString() : null,
        ...(editsLibraryDirectly ? { library_direct_edit: true } : {}),
        ...(preparesLibraryChanges ? { library_prepare_changes: true } : {}),
        ...(canReadLibraryModeration && libraryModerationRead
          ? {
            library_moderation_read: true,
            ...(libraryModerationSuggest ? { library_moderation_suggest: true } : {}),
          }
          : {}),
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

  const handleRevoke = async (token: ApiToken) => {
    setMessage(null);
    setListError(null);
    try {
      await apiTokenAPI.revoke(token.id);
      setMessage(t('apiTokens.revoked', { name: token.name }));
      await loadTokens();
    } catch (error) {
      setListError(extractApiErrorMessage(error, t, t('errors.generic')));
    }
  };

  const hasProjects = memberships.length > 0;

  return (
    <SettingsSubsection title={t('apiTokens.title')} description={t('apiTokens.description')}>
      <Stack spacing={2}>
        <Typography variant="body2" color="text.secondary">
          <Link href={API_DOCS_URL} target="_blank" rel="noopener noreferrer" underline="hover">
            {t('apiTokens.docsLink')}
          </Link>
        </Typography>
        <SectionAlerts message={message} error={listError} />

        {!hasProjects ? <Alert severity="info" sx={settingsFlatAlertSx}>{t('apiTokens.noProjects')}</Alert> : null}

        {loading ? (
          <Typography variant="body2" color="text.secondary">
            {t('apiTokens.loading')}
          </Typography>
        ) : tokens.length === 0 ? (
          <Typography variant="body2" color="text.secondary">
            {t('apiTokens.empty')}
          </Typography>
        ) : (
          <Stack spacing={1.5}>
            {activeTokens.length > 0 ? (
              <ApiTokenTable tokens={activeTokens} onRevoke={(token) => void handleRevoke(token)} />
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
                  {t('apiTokens.inactiveToggle', { count: inactiveTokens.length })}
                </Button>
                <Collapse in={inactiveTokensOpen} unmountOnExit>
                  <Box sx={{ pt: 1.5 }}>
                    <ApiTokenTable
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
            <Button
              variant="outlined"
              sx={actionButtonSx}
              disabled={!hasProjects}
              onClick={() => setFormOpen(true)}
            >
              {t('apiTokens.actions.create')}
            </Button>
          ) : null}
        </Box>

        <InlineEditor
          open={formOpen}
          saveLabel={t('apiTokens.actions.create')}
          onSave={() => void handleCreate()}
          onCancel={closeForm}
          submitting={submitting}
        >
          {formError ? <Alert severity="error">{formError}</Alert> : null}
          <TextField
            label={t('apiTokens.form.name')}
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
            label={t('apiTokens.form.project')}
            value={projectId}
            onChange={(event) => setProjectId(Number(event.target.value))}
            sx={mediumStackedFieldSx}
            helperText={t('apiTokens.form.projectHelper')}
          >
            {memberships.map((membership) => (
              <MenuItem key={membership.project_id} value={membership.project_id}>
                {membership.project_name}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            select
            label={t('apiTokens.form.scope')}
            value={scope}
            onChange={(event) => {
              setScope(event.target.value as ApiTokenScope);
              setExpiryError(null);
            }}
            sx={mediumStackedFieldSx}
            helperText={t(`apiTokens.scopeHelp.${scope}`)}
          >
            {SCOPES.map((value) => (
              <MenuItem key={value} value={value}>
                {t(`apiTokens.scopes.${value}`)}
              </MenuItem>
            ))}
          </TextField>
          {canPrepareLibraryChanges ? (
            <Box>
              <FormControlLabel
                control={(
                  <Switch
                    checked={libraryPrepareChanges}
                    onChange={(_, checked) => {
                      setLibraryPrepareChanges(checked);
                      if (checked) {
                        setLibraryDirectEdit(false);
                        if (!expiresAt) {
                          const suggested = dateInputInDays(LIBRARY_PREPARE_CHANGES_DEFAULT_LIFETIME_DAYS);
                          setExpiresAt(suggested);
                          preselectedExpiryRef.current = suggested;
                        }
                      } else {
                        clearPreselectedExpiryIfUntouched();
                      }
                      setExpiryError(null);
                    }}
                    slotProps={{ input: { 'aria-describedby': 'api-token-library-prepare-changes-helper' } }}
                  />
                )}
                label={t('apiTokens.form.libraryPrepareChanges')}
              />
              <FormHelperText id="api-token-library-prepare-changes-helper" sx={{ mt: 0 }}>
                {t('apiTokens.form.libraryPrepareChangesHelper')}
              </FormHelperText>
            </Box>
          ) : null}
          {canEditLibraryDirectly ? (
            <Box>
              <FormControlLabel
                control={(
                  <Switch
                    checked={libraryDirectEdit}
                    onChange={(_, checked) => {
                      setLibraryDirectEdit(checked);
                      if (checked) {
                        setLibraryPrepareChanges(false);
                        clearPreselectedExpiryIfUntouched();
                      }
                      setExpiryError(null);
                    }}
                    slotProps={{ input: { 'aria-describedby': 'api-token-library-direct-edit-helper' } }}
                  />
                )}
                label={t('apiTokens.form.libraryDirectEdit')}
              />
              <FormHelperText id="api-token-library-direct-edit-helper" sx={{ mt: 0 }}>
                {t('apiTokens.form.libraryDirectEditHelper')}
              </FormHelperText>
            </Box>
          ) : null}
          {canReadLibraryModeration ? (
            <Box>
              <FormControlLabel
                control={(
                  <Switch
                    checked={libraryModerationRead}
                    onChange={(_, checked) => {
                      setLibraryModerationRead(checked);
                      if (!checked) setLibraryModerationSuggest(false);
                    }}
                    slotProps={{ input: { 'aria-describedby': 'api-token-library-moderation-read-helper' } }}
                  />
                )}
                label={t('apiTokens.form.libraryModerationRead')}
              />
              <FormHelperText id="api-token-library-moderation-read-helper" sx={{ mt: 0 }}>
                {t('apiTokens.form.libraryModerationReadHelper')}
              </FormHelperText>
              <Box sx={{ pl: 4, mt: 1 }}>
                <FormControlLabel
                  disabled={!libraryModerationRead}
                  control={(
                    <Switch
                      checked={libraryModerationRead && libraryModerationSuggest}
                      onChange={(_, checked) => setLibraryModerationSuggest(checked)}
                      slotProps={{ input: { 'aria-describedby': 'api-token-library-moderation-suggest-helper' } }}
                    />
                  )}
                  label={t('apiTokens.form.libraryModerationSuggest')}
                />
                <FormHelperText id="api-token-library-moderation-suggest-helper" sx={{ mt: 0 }}>
                  {t('apiTokens.form.libraryModerationSuggestHelper')}
                </FormHelperText>
              </Box>
            </Box>
          ) : null}
          <TextField
            type="date"
            label={changesLibrary ? t('apiTokens.form.expiresAtRequired') : t('apiTokens.form.expiresAt')}
            value={expiresAt}
            onChange={(event) => {
              setExpiresAt(event.target.value);
              preselectedExpiryRef.current = null;
              setExpiryError(null);
            }}
            sx={mediumStackedFieldSx}
            error={Boolean(expiryError)}
            helperText={expiryError ?? (editsLibraryDirectly
              ? t('apiTokens.form.expiresAtDirectEditHelper', { date: formatDateInput(latestDirectEditExpiry) })
              : preparesLibraryChanges
                ? t('apiTokens.form.expiresAtPrepareHelper', { date: formatDateInput(latestPrepareExpiry) })
                : t('apiTokens.form.expiresAtHelper'))}
            inputRef={expiresAtInputRef}
            slotProps={{ inputLabel: { shrink: true }, htmlInput: expiryLimits }}
          />
        </InlineEditor>
      </Stack>

      <Dialog
        open={createdToken !== null}
        onClose={() => setCreatedToken(null)}
        fullWidth
        maxWidth="sm"
      >
        <DialogTitle>{t('apiTokens.created.title')}</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ pt: 1 }}>
            <Alert severity="warning">{t('apiTokens.created.warning')}</Alert>
            <DialogContentText>{t('apiTokens.created.description')}</DialogContentText>
            <TextField
              label={t('apiTokens.created.tokenLabel')}
              value={createdToken?.token ?? ''}
              multiline
              minRows={2}
              sx={wideSingleColumnFieldSx}
              slotProps={{ htmlInput: { readOnly: true, 'aria-label': t('apiTokens.created.tokenLabel') } }}
            />
            <DialogContentText>{t('apiTokens.created.usageHint')}</DialogContentText>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button variant="contained" onClick={() => setCreatedToken(null)}>
            {t('apiTokens.created.confirm')}
          </Button>
        </DialogActions>
      </Dialog>
    </SettingsSubsection>
  );
}
