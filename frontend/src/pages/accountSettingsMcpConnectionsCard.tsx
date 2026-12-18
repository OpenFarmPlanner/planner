// Self-service listing and revocation of remote MCP OAuth 2.1 connections
// inside Account settings → API access.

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
  onRevoke: (connection: McpOAuthConnection) => void;
  showActions?: boolean;
}

function McpConnectionsTable({
  connections,
  onRevoke,
  showActions = true,
}: McpConnectionsTableProps) {
  const { t } = useTranslation('account');

  const columns = useMemo<GridColDef<McpOAuthConnection>[]>(() => {
    const base: GridColDef<McpOAuthConnection>[] = [
      {
        field: 'client_name',
        headerName: t('mcpOAuth.connections.columns.client'),
        flex: 1.4,
        minWidth: 180,
      },
      {
        field: 'scope',
        headerName: t('apiTokens.columns.scope'),
        flex: 0.9,
        minWidth: 120,
        renderCell: (params) => (
          <Chip size="small" variant="outlined" label={t(`apiTokens.scopes.${params.value}`)} />
        ),
      },
      {
        field: 'project_name',
        headerName: t('apiTokens.columns.project'),
        flex: 1.2,
        minWidth: 160,
      },
      {
        field: 'created_at',
        headerName: t('mcpOAuth.connections.columns.connected'),
        flex: 1,
        minWidth: 150,
        sortComparator: (a, b) => getTimestamp(a) - getTimestamp(b),
        valueFormatter: (value) => formatMoment(value, '—'),
      },
      {
        field: 'last_used_at',
        headerName: t('apiTokens.columns.lastUsed'),
        flex: 1,
        minWidth: 150,
        sortComparator: (a, b) => getTimestamp(a) - getTimestamp(b),
        valueFormatter: (value) => formatMoment(value, t('apiTokens.meta.neverUsed')),
      },
    ];

    if (showActions) {
      base.push({
        field: 'actions',
        headerName: t('apiTokens.columns.action'),
        sortable: false,
        filterable: false,
        width: 130,
        align: 'right',
        headerAlign: 'right',
        renderCell: (params) => (
          <Button
            size="small"
            color="error"
            variant="outlined"
            onClick={() => onRevoke(params.row)}
          >
            {t('apiTokens.actions.revoke')}
          </Button>
        ),
      });
    }
    return base;
  }, [onRevoke, showActions, t]);

  return (
    <Box sx={{ width: '100%' }}>
      <DataGrid
        rows={connections}
        columns={columns}
        autoHeight
        density="compact"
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
        setSuccess(
          t('mcpOAuth.connections.revoked', {
            clientName: connection.client_name,
            projectName: connection.project_name,
          }),
        );
        await loadConnections();
      } catch (err) {
        setError(extractApiErrorMessage(err, t, t('mcpOAuth.connections.revokeFailed')));
      }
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
          <McpConnectionsTable connections={activeConnections} onRevoke={handleRevoke} />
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
                <McpConnectionsTable
                  connections={revokedConnections}
                  onRevoke={handleRevoke}
                  showActions={false}
                />
              </Box>
            </Collapse>
          </Box>
        ) : null}
      </Stack>
    </SettingsSubsection>
  );
}
