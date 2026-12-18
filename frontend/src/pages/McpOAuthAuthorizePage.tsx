// Focused OAuth 2.1 consent page for connecting an external MCP client
// (ChatGPT, Claude, or another compatible client) to one OpenFarmPlanner project.

import {
  Alert,
  Box,
  Button,
  Container,
  MenuItem,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';

import { mcpOAuthAPI } from '../api/api';
import { extractApiErrorMessage } from '../api/errors';
import type { ApiTokenScope, McpOAuthAuthorizeContext } from '../api/types';
import { useTranslation } from '../i18n';

export default function McpOAuthAuthorizePage() {
  const { t } = useTranslation('account');
  const [searchParams] = useSearchParams();
  const [context, setContext] = useState<McpOAuthAuthorizeContext | null>(null);
  const [projectId, setProjectId] = useState<string>('');
  const [scope, setScope] = useState<ApiTokenScope>('read');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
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
        // Least privilege: start with read access; the user can choose more.
        setScope('read');
        if (data.projects.length > 0) {
          setProjectId(String(data.projects[0].id));
        }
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
        project_id: decision === 'approve' ? Number(projectId) : undefined,
        granted_scope: decision === 'approve' ? scope : undefined,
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
                  ? ` ${t('mcpOAuth.authorize.redirectNotice', { host: context.redirect_host })}`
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
                <Stack spacing={2}>
                  <TextField
                    select
                    fullWidth
                    label={t('apiTokens.form.project')}
                    value={projectId}
                    onChange={(event) => setProjectId(event.target.value)}
                    helperText={t('mcpOAuth.authorize.projectHelper')}
                    disabled={submitting}
                  >
                    {context.projects.map((project) => (
                      <MenuItem key={project.id} value={String(project.id)}>
                        {project.name}
                      </MenuItem>
                    ))}
                  </TextField>

                  <TextField
                    select
                    fullWidth
                    label={t('apiTokens.form.scope')}
                    value={scope}
                    onChange={(event) => setScope(event.target.value as ApiTokenScope)}
                    helperText={t(`apiTokens.scopeHelp.${scope}`)}
                    disabled={submitting}
                  >
                    {context.allowed_scopes.map((option) => (
                      <MenuItem key={option} value={option}>
                        {t(`apiTokens.scopes.${option}`)}
                      </MenuItem>
                    ))}
                  </TextField>
                </Stack>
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
                  disabled={submitting || !projectId}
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
