// Focused OAuth 2.1 consent page for connecting an external MCP client
// (ChatGPT, Claude, or another compatible client) to selected OpenFarmPlanner projects.

import { Alert, Box, Button, Container, Paper, Stack, Typography } from '@mui/material';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';

import { mcpOAuthAPI } from '../api/api';
import { extractApiErrorMessage } from '../api/errors';
import type { McpOAuthAuthorizeContext } from '../api/types';
import McpProjectSelectionFields from '../components/mcp/McpProjectSelectionFields';
import {
  initialMcpProjectSelection,
  isMcpSelectionEmpty,
  mcpSelectionToPayload,
  type McpProjectSelection,
} from '../components/mcp/mcpProjectSelection';
import { useTranslation } from '../i18n';

export default function McpOAuthAuthorizePage() {
  const { t } = useTranslation('account');
  const [searchParams] = useSearchParams();
  const [context, setContext] = useState<McpOAuthAuthorizeContext | null>(null);
  const [selection, setSelection] = useState<McpProjectSelection>({});
  const [autoAddNewProjects, setAutoAddNewProjects] = useState(false);
  const [libraryModerationRead, setLibraryModerationRead] = useState(false);
  const [libraryModerationSuggest, setLibraryModerationSuggest] = useState(false);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [selectionMissing, setSelectionMissing] = useState(false);
  const [rejectedSubmits, setRejectedSubmits] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const queryKey = searchParams.toString();
  const stableParams = useMemo(() => new URLSearchParams(queryKey), [queryKey]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    mcpOAuthAPI
      .getAuthorizeContext(stableParams)
      .then((res) => {
        if (cancelled) {
          return;
        }
        const data = res.data;
        setContext(data);
        // Least privilege: read access, and nothing preselected among several projects.
        setSelection(initialMcpProjectSelection(data.projects));
        setAutoAddNewProjects(false);
        setLibraryModerationRead(false);
        setLibraryModerationSuggest(false);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(extractApiErrorMessage(err, t, t('mcpOAuth.authorize.invalidRequest')));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [stableParams, t]);

  const submitDecision = async (decision: 'approve' | 'deny') => {
    if (!context) {
      return;
    }
    if (decision === 'approve' && isMcpSelectionEmpty(selection)) {
      setSelectionMissing(true);
      setRejectedSubmits((count) => count + 1);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await mcpOAuthAPI.submitAuthorizeDecision({
        client_id: context.client_id,
        redirect_uri: context.redirect_uri,
        response_type: stableParams.get('response_type') || 'code',
        code_challenge: stableParams.get('code_challenge') || '',
        code_challenge_method: stableParams.get('code_challenge_method') || 'S256',
        scope: stableParams.get('scope') || '',
        state: context.state,
        resource: context.resource,
        decision,
        projects: decision === 'approve' ? mcpSelectionToPayload(selection) : undefined,
        auto_add_new_projects: decision === 'approve' ? autoAddNewProjects : undefined,
        library_moderation_read:
          decision === 'approve' && context.can_read_library_moderation
            ? libraryModerationRead
            : undefined,
        library_moderation_suggest:
          decision === 'approve' && context.can_read_library_moderation
            ? libraryModerationRead && libraryModerationSuggest
            : undefined,
      });
      window.location.assign(res.data.redirect_url);
    } catch (err) {
      setError(extractApiErrorMessage(err, t, t('mcpOAuth.authorize.submitFailed')));
      setSubmitting(false);
    }
  };

  return (
    <Container maxWidth="sm" sx={{ py: { xs: 3, sm: 6 } }}>
      <Paper variant="outlined" sx={{ p: { xs: 2.5, sm: 4 } }}>
        <Stack spacing={2.5}>
          <Box>
            <Typography variant="h5" component="h1" gutterBottom>
              {t('mcpOAuth.authorize.title')}
            </Typography>
            {context ? (
              <Typography variant="body2" color="text.secondary">
                {t('mcpOAuth.authorize.subtitle', {
                  clientName: context.client_name,
                  host: context.client_id_host || context.redirect_host,
                })}
                {context.client_id_host && context.client_id_host !== context.redirect_host
                  ? <span>{` ${t('mcpOAuth.authorize.redirectNotice', { host: context.redirect_host })}`}</span>
                  : null}
              </Typography>
            ) : null}
          </Box>

          {loading ? (
            <Typography variant="body2" color="text.secondary">
              {t('mcpOAuth.authorize.loading')}
            </Typography>
          ) : null}

          {error ? <Alert severity="error">{error}</Alert> : null}

          {!loading && context ? (
            <>
              <Alert severity="info">{t('mcpOAuth.authorize.dataTransferNotice')}</Alert>

              {context.projects.length === 0 ? (
                <Alert severity="warning">{t('mcpOAuth.authorize.noProjects')}</Alert>
              ) : (
                <McpProjectSelectionFields
                  projects={context.projects}
                  allowedScopes={context.allowed_scopes}
                  selection={selection}
                  onSelectionChange={(next) => {
                    setSelection(next);
                    if (!isMcpSelectionEmpty(next)) setSelectionMissing(false);
                  }}
                  error={selectionMissing ? t('mcpOAuth.authorize.selectionRequired') : null}
                  errorFocusRequest={rejectedSubmits}
                  autoAddNewProjects={autoAddNewProjects}
                  onAutoAddNewProjectsChange={setAutoAddNewProjects}
                  moderationRead={
                    context.can_read_library_moderation
                      ? { checked: libraryModerationRead, onChange: setLibraryModerationRead }
                      : undefined
                  }
                  moderationSuggest={
                    context.can_read_library_moderation
                      ? { checked: libraryModerationSuggest, onChange: setLibraryModerationSuggest }
                      : undefined
                  }
                  disabled={submitting}
                />
              )}

              <Stack
                direction={{ xs: 'column-reverse', sm: 'row' }}
                spacing={1.5}
                sx={{ justifyContent: 'flex-end', pt: 1 }}
              >
                <Button
                  variant="outlined"
                  onClick={() => void submitDecision('deny')}
                  disabled={submitting}
                >
                  {t('mcpOAuth.authorize.deny')}
                </Button>
                <Button
                  variant="contained"
                  onClick={() => void submitDecision('approve')}
                  disabled={submitting || context.projects.length === 0}
                >
                  {t('mcpOAuth.authorize.approve')}
                </Button>
              </Stack>
            </>
          ) : null}
        </Stack>
      </Paper>
    </Container>
  );
}
