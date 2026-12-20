// Edit dialog for the projects and permissions of one active MCP connection (#2752).

import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import { useMemo, useState } from 'react';

import { mcpOAuthAPI } from '../api/api';
import { extractApiErrorMessage } from '../api/errors';
import type { ApiTokenScope, McpOAuthConnection } from '../api/types';
import { useAuth } from '../auth/useAuth';
import McpProjectSelectionFields from '../components/mcp/McpProjectSelectionFields';
import {
  isMcpSelectionEmpty,
  mcpSelectionFromConnection,
  mcpSelectionGrantsMore,
  mcpSelectionToPayload,
  type McpProjectSelection,
  type McpSelectableProject,
} from '../components/mcp/mcpProjectSelection';
import { useTranslation } from '../i18n';

const ALL_SCOPES: ApiTokenScope[] = ['read', 'write', 'delete'];

interface McpConnectionEditDialogProps {
  connection: McpOAuthConnection;
  onClose: () => void;
  onSaved: (connection: McpOAuthConnection) => void;
}

export default function McpConnectionEditDialog({
  connection,
  onClose,
  onSaved,
}: McpConnectionEditDialogProps) {
  const { t } = useTranslation(['account', 'common']);
  const theme = useTheme();
  const fullScreen = useMediaQuery(theme.breakpoints.down('sm'));
  const { user } = useAuth();
  const initialSelection = useMemo(
    () => mcpSelectionFromConnection(connection.projects),
    [connection.projects],
  );
  const [selection, setSelection] = useState<McpProjectSelection>(initialSelection);
  const [autoAddNewProjects, setAutoAddNewProjects] = useState(connection.auto_add_new_projects);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const projects = useMemo<McpSelectableProject[]>(
    () =>
      (user?.memberships ?? []).map((membership) => ({
        id: membership.project_id,
        name: membership.project_name,
      })),
    [user?.memberships],
  );

  const grantsMore = mcpSelectionGrantsMore(
    initialSelection,
    selection,
    connection.auto_add_new_projects,
    autoAddNewProjects,
  );

  const changeSelection = (next: McpProjectSelection) => {
    setSelection(next);
    setSelectionError(null);
  };

  const save = async () => {
    if (isMcpSelectionEmpty(selection)) {
      setSelectionError(t('mcpOAuth.selection.emptyError'));
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const response = await mcpOAuthAPI.updateConnection(connection.id, {
        projects: mcpSelectionToPayload(selection),
        auto_add_new_projects: autoAddNewProjects,
      });
      onSaved(response.data);
    } catch (error) {
      setSaveError(extractApiErrorMessage(error, t, t('mcpOAuth.connections.saveFailed')));
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      fullWidth
      fullScreen={fullScreen}
      maxWidth="sm"
      onClose={saving ? undefined : onClose}
      aria-labelledby="mcp-connection-edit-title"
    >
      <DialogTitle id="mcp-connection-edit-title">
        {t('mcpOAuth.connections.editTitle')}
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          {grantsMore ? (
            <Alert severity="info">{t('mcpOAuth.authorize.dataTransferNotice')}</Alert>
          ) : null}
          {saveError ? <Alert severity="error">{saveError}</Alert> : null}
          <McpProjectSelectionFields
            projects={projects}
            allowedScopes={ALL_SCOPES}
            selection={selection}
            onSelectionChange={changeSelection}
            autoAddNewProjects={autoAddNewProjects}
            onAutoAddNewProjectsChange={setAutoAddNewProjects}
            error={selectionError}
            disabled={saving}
          />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={saving}>
          {t('common:actions.cancel')}
        </Button>
        <Button variant="contained" onClick={() => void save()} disabled={saving}>
          {t('common:actions.save')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
