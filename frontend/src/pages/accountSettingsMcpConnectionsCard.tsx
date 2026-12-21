// Self-service listing, editing and revocation of remote MCP OAuth 2.1
// connections inside Account settings → API access.

import {
  Alert,
  Box,
  Button,
  Chip,
  Collapse,
  Link,
  Stack,
  Typography,
} from '@mui/material';
import { DataGrid, type GridColDef, type GridSortModel } from '@mui/x-data-grid';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { mcpOAuthAPI } from '../api/api';
import { MCP_ENDPOINT_PATH } from '../api/apiDocsUrl';
import { extractApiErrorMessage } from '../api/errors';
import type { McpOAuthConnection } from '../api/types';
import { getDataGridLocaleText } from '../components/data-grid/localeText';
import { SettingsSubsection } from '../components/settings/SettingsSection';
import { settingsFlatAlertSx } from '../components/settings/settingsStyles';
import { useTranslation } from '../i18n';
import { useManualChapterHref } from '../manual/useManualChapterHref';
import { getActiveFormattingLocale } from '../utils/numberLocalization';
import { SectionAlerts } from './accountSettingsCards';
import McpConnectionEditDialog from './accountSettingsMcpConnectionEditDialog';

const CONNECTION_SORT_MODEL: GridSortModel = [{ field: 'created_at', sort: 'desc' }];

function formatMoment(value: string | null, fallback: string): string {
  if (!value) {
    return fallback;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? fallback
    : parsed.toLocaleString(getActiveFormattingLocale());
}

function getTimestamp(value: string | null): number {
  if (!value) {
    return 0;
  }
  const timestamp = new Date(value).getTime();
  return Number.isNaN(timestamp) ? 0 : timestamp;
}

interface McpConnectionsTableProps {
  connections: McpOAuthConnection[];
  onEdit?: (connection: McpOAuthConnection) => void;
  onRevoke?: (connection: McpOAuthConnection) => void;
}

function ConnectionProjects({ connection }: { connection: McpOAuthConnection }) {
  const { t } = useTranslation('account');
  const moderationChip = connection.library_moderation_read ? (
    <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', gap: 0.5 }}>
      <Chip
        size="small"
        color="info"
        variant="outlined"
        label={t('apiTokens.libraryModerationRead')}
      />
      {connection.library_moderation_suggest ? (
        <Chip
          size="small"
          color="info"
          variant="outlined"
          label={t('apiTokens.libraryModerationSuggest')}
        />
      ) : null}
    </Stack>
  ) : null;
  if (connection.projects.length === 0) {
    const noProjects = (
      <Typography variant="body2" color="text.secondary">
        {t('mcpOAuth.connections.noProjects')}
      </Typography>
    );
    return moderationChip ? (
      <Stack spacing={0.5} sx={{ py: 0.75, minWidth: 0 }}>
        {noProjects}
        {moderationChip}
      </Stack>
    ) : (
      noProjects
    );
  }
  return (
    <Stack spacing={0.5} sx={{ py: 0.75, minWidth: 0 }}>
      {connection.projects.map((project) => (
        <Stack
          key={project.id}
          direction="row"
          useFlexGap
          sx={{ alignItems: 'center', flexWrap: 'wrap', columnGap: 1, rowGap: 0.25, minWidth: 0 }}
        >
          <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
            {project.name}
          </Typography>
          <Chip size="small" variant="outlined" label={t(`apiTokens.scopes.${project.scope}`)} />
        </Stack>
      ))}
      {moderationChip}
    </Stack>
  );
}

function McpConnectionsTable({ connections, onEdit, onRevoke }: McpConnectionsTableProps) {
  const { t } = useTranslation(['account', 'common']);

  const columns = useMemo<GridColDef<McpOAuthConnection>[]>(() => {
    const base: GridColDef<McpOAuthConnection>[] = [
      {
        field: 'client_name',
        headerName: t('mcpOAuth.connections.columns.client'),
        flex: 1,
        minWidth: 130,
      },
      {
        field: 'projects',
        headerName: t('mcpOAuth.connections.columns.projects'),
        flex: 2,
        minWidth: 200,
        sortable: false,
        renderCell: (params) => <ConnectionProjects connection={params.row} />,
      },
      {
        field: 'created_at',
        headerName: t('mcpOAuth.connections.columns.connected'),
        flex: 1,
        minWidth: 110,
        sortComparator: (a, b) => getTimestamp(a) - getTimestamp(b),
        valueFormatter: (value) => formatMoment(value, '—'),
      },
      {
        field: 'last_used_at',
        headerName: t('apiTokens.columns.lastUsed'),
        flex: 1,
        minWidth: 110,
        sortComparator: (a, b) => getTimestamp(a) - getTimestamp(b),
        valueFormatter: (value) => formatMoment(value, t('apiTokens.meta.neverUsed')),
      },
    ];

    if (onEdit && onRevoke) {
      base.push({
        field: 'actions',
        headerName: t('apiTokens.columns.action'),
        sortable: false,
        filterable: false,
        width: 150,
        align: 'right',
        headerAlign: 'right',
        renderCell: (params) => (
          <Stack spacing={0.75} sx={{ py: 0.75, width: '100%' }}>
            <Button size="small" variant="outlined" fullWidth onClick={() => onEdit(params.row)}>
              {t('common:actions.edit')}
            </Button>
            <Button
              size="small"
              color="error"
              variant="outlined"
              fullWidth
              onClick={() => onRevoke(params.row)}
            >
              {t('apiTokens.actions.revoke')}
            </Button>
          </Stack>
        ),
      });
    }
    return base;
  }, [onEdit, onRevoke, t]);

  return (
    <Box sx={{ width: '100%' }}>
      <DataGrid
        rows={connections}
        columns={columns}
        autoHeight
        density="compact"
        getRowHeight={() => 'auto'}
        disableRowSelectionOnClick
        hideFooter={connections.length <= 25}
        initialState={{ sorting: { sortModel: CONNECTION_SORT_MODEL } }}
        localeText={getDataGridLocaleText()}
        sx={{
          borderColor: 'divider',
          '& .MuiDataGrid-cell': { display: 'flex', alignItems: 'center' },
        }}
      />
    </Box>
  );
}

export default function AccountSettingsMcpConnectionsCard() {
  const { t } = useTranslation('account');
  const [connections, setConnections] = useState<McpOAuthConnection[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [showRevoked, setShowRevoked] = useState(false);
  const [editing, setEditing] = useState<McpOAuthConnection | null>(null);

  const loadConnections = useCallback(async () => {
    try {
      const response = await mcpOAuthAPI.listConnections();
      setConnections(response.data);
      setError(null);
    } catch (err) {
      setError(extractApiErrorMessage(err, t, t('mcpOAuth.connections.loadFailed')));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void loadConnections();
  }, [loadConnections]);

  const handleRevoke = useCallback(
    async (connection: McpOAuthConnection) => {
      setError(null);
      setSuccess(null);
      try {
        await mcpOAuthAPI.revokeConnection(connection.id);
        setSuccess(t('mcpOAuth.connections.revoked', { clientName: connection.client_name }));
        await loadConnections();
      } catch (err) {
        setError(extractApiErrorMessage(err, t, t('mcpOAuth.connections.revokeFailed')));
      }
    },
    [loadConnections, t],
  );

  const handleEdit = useCallback((connection: McpOAuthConnection) => {
    setError(null);
    setSuccess(null);
    setEditing(connection);
  }, []);

  const handleSaved = useCallback(
    async (connection: McpOAuthConnection) => {
      setEditing(null);
      setSuccess(t('mcpOAuth.connections.saved', { clientName: connection.client_name }));
      await loadConnections();
    },
    [loadConnections, t],
  );

  const activeConnections = useMemo(
    () => connections.filter((item) => item.status === 'active'),
    [connections],
  );
  const revokedConnections = useMemo(
    () => connections.filter((item) => item.status !== 'active'),
    [connections],
  );

  const guideHref = useManualChapterHref('ai-assistants');

  const endpointUrl = useMemo(() => {
    if (MCP_ENDPOINT_PATH.startsWith('http://') || MCP_ENDPOINT_PATH.startsWith('https://')) {
      return MCP_ENDPOINT_PATH;
    }
    return `${window.location.origin}${MCP_ENDPOINT_PATH}`;
  }, []);

  return (
    <SettingsSubsection
      title={t('mcpOAuth.connections.title')}
      description={
        <>
          {t('mcpOAuth.connections.description')}{' '}
          <Link href={guideHref} target="_blank" rel="noopener">
            {t('mcpOAuth.connections.docsLink')}
          </Link>
        </>
      }
    >
      <Stack spacing={2}>
        <Alert severity="info" sx={settingsFlatAlertSx}>
          <Typography variant="body2">
            {t('mcpOAuth.connections.endpointLabel')}{' '}
            <Box component="code" sx={{ fontWeight: 600, wordBreak: 'break-all' }}>
              {endpointUrl}
            </Box>
          </Typography>
        </Alert>

        <SectionAlerts error={error} message={success} />

        {loading ? (
          <Typography variant="body2" color="text.secondary">
            {t('mcpOAuth.connections.loading')}
          </Typography>
        ) : activeConnections.length === 0 ? (
          <Typography variant="body2" color="text.secondary">
            {t('mcpOAuth.connections.empty')}
          </Typography>
        ) : (
          <McpConnectionsTable
            connections={activeConnections}
            onEdit={handleEdit}
            onRevoke={handleRevoke}
          />
        )}

        {revokedConnections.length > 0 ? (
          <Box>
            <Button
              size="small"
              variant="text"
              onClick={() => setShowRevoked((prev) => !prev)}
            >
              {t('mcpOAuth.connections.inactiveToggle', { count: revokedConnections.length })}
            </Button>
            <Collapse in={showRevoked} unmountOnExit>
              <Box sx={{ mt: 1 }}>
                <McpConnectionsTable connections={revokedConnections} />
              </Box>
            </Collapse>
          </Box>
        ) : null}
      </Stack>

      {editing ? (
        <McpConnectionEditDialog
          connection={editing}
          onClose={() => setEditing(null)}
          onSaved={(connection) => void handleSaved(connection)}
        />
      ) : null}
    </SettingsSubsection>
  );
}
