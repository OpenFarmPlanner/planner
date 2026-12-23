// Project and permission choice for an MCP connection, shared by the OAuth
// consent page and the edit dialog in the account settings (#2752), plus the
// moderators' switches for reading the crop-library moderation queue (#2750)
// and for adding suggested decisions to it (#2751).

import {
  Box,
  Checkbox,
  Divider,
  FormControl,
  FormControlLabel,
  FormHelperText,
  FormLabel,
  MenuItem,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import { Fragment, useEffect, useId, useRef } from 'react';

import type { ApiTokenScope } from '../../api/types';
import { useTranslation } from '../../i18n';
import { findFirstInvalidControl, focusFirstInvalidField } from '../../utils/formValidation';
import type { McpProjectSelection, McpSelectableProject } from './mcpProjectSelection';

interface McpProjectSelectionFieldsProps {
  projects: McpSelectableProject[];
  /** Permissions offered per project; the consent page caps them at the client's request. */
  allowedScopes: ApiTokenScope[];
  selection: McpProjectSelection;
  onSelectionChange: (next: McpProjectSelection) => void;
  autoAddNewProjects: boolean;
  onAutoAddNewProjectsChange: (next: boolean) => void;
  /**
   * Read access to the crop-library moderation queue for the whole connection
   * (#2750). The switch is shown only when this is passed, i.e. to moderators.
   */
  moderationRead?: {
    checked: boolean;
    onChange: (next: boolean) => void;
  };
  /**
   * Suggested moderation decisions (#2751), shown with `moderationRead` only.
   * It needs the queue access: it is off while that is off, and switching the
   * queue access off switches it off too.
   */
  moderationSuggest?: {
    checked: boolean;
    onChange: (next: boolean) => void;
  };
  error?: string | null;
  /** Count of rejected submits; each new one moves focus to the selection (#2711). */
  errorFocusRequest?: number;
  disabled?: boolean;
}

export default function McpProjectSelectionFields({
  projects,
  allowedScopes,
  selection,
  onSelectionChange,
  autoAddNewProjects,
  onAutoAddNewProjectsChange,
  moderationRead,
  moderationSuggest,
  error = null,
  errorFocusRequest = 0,
  disabled = false,
}: McpProjectSelectionFieldsProps) {
  const { t } = useTranslation('account');
  const autoAddHelperId = useId();
  const moderationReadHelperId = useId();
  const moderationSuggestHelperId = useId();
  const errorId = useId();
  const fieldsetRef = useRef<HTMLFieldSetElement>(null);
  const invalidInputProps = error ? { 'aria-invalid': true, 'aria-describedby': errorId } : {};
  // Runs after the render that shows the error, so the focused box already announces it.
  useEffect(() => {
    if (errorFocusRequest > 0) focusFirstInvalidField([findFirstInvalidControl(fieldsetRef.current)]);
  }, [errorFocusRequest]);
  const selectedCount = projects.filter((project) => selection[project.id] !== undefined).length;
  const allSelected = projects.length > 0 && selectedCount === projects.length;

  const toggleProject = (projectId: number, checked: boolean) => {
    const next = { ...selection };
    if (checked) {
      next[projectId] = 'read';
    } else {
      delete next[projectId];
    }
    onSelectionChange(next);
  };

  // Selecting all keeps the permissions already chosen and adds the rest with
  // read access, so delete can never be granted to every project in one step.
  const toggleAll = (checked: boolean) => {
    if (!checked) {
      onSelectionChange({});
      return;
    }
    const next = { ...selection };
    for (const project of projects) {
      next[project.id] ??= 'read';
    }
    onSelectionChange(next);
  };

  const changeScope = (projectId: number, scope: ApiTokenScope) => {
    onSelectionChange({ ...selection, [projectId]: scope });
  };

  return (
    <Stack spacing={2}>
      <FormControl ref={fieldsetRef} component="fieldset" error={Boolean(error)} disabled={disabled}>
        <FormLabel component="legend" sx={{ mb: 0.5 }}>
          {t('mcpOAuth.selection.title')}
        </FormLabel>
        {projects.length > 1 ? (
          <FormControlLabel
            control={
              <Checkbox
                checked={allSelected}
                indeterminate={selectedCount > 0 && !allSelected}
                onChange={(event) => toggleAll(event.target.checked)}
                slotProps={{ input: invalidInputProps }}
              />
            }
            label={t('mcpOAuth.selection.selectAll')}
          />
        ) : null}
        {error ? (
          <FormHelperText id={errorId} role="alert" sx={{ mt: 0, mb: 0.75 }}>
            {error}
          </FormHelperText>
        ) : null}
        <Box
          sx={{
            border: 1,
            borderColor: error ? 'error.main' : 'divider',
            borderRadius: 1,
          }}
        >
          {projects.map((project, index) => {
            const scope = selection[project.id];
            const selected = scope !== undefined;
            return (
              <Fragment key={project.id}>
                {index > 0 ? <Divider /> : null}
                <Stack
                  direction={{ xs: 'column', sm: 'row' }}
                  spacing={{ xs: 0.5, sm: 2 }}
                  sx={{ alignItems: { xs: 'stretch', sm: 'center' }, px: 1.5, py: 1 }}
                >
                  <FormControlLabel
                    sx={{ flex: 1, minWidth: 0, mr: 0 }}
                    control={
                      <Checkbox
                        checked={selected}
                        onChange={(event) => toggleProject(project.id, event.target.checked)}
                        slotProps={{ input: invalidInputProps }}
                      />
                    }
                    label={
                      <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                        {project.name}
                      </Typography>
                    }
                  />
                  <TextField
                    select
                    size="small"
                    value={scope ?? 'read'}
                    onChange={(event) =>
                      changeScope(project.id, event.target.value as ApiTokenScope)
                    }
                    disabled={disabled || !selected}
                    sx={{ width: { xs: '100%', sm: 265 }, flexShrink: 0 }}
                    slotProps={{
                      select: {
                        SelectDisplayProps: {
                          'aria-label': t('mcpOAuth.selection.permissionFor', {
                            projectName: project.name,
                          }),
                        },
                      },
                    }}
                  >
                    {allowedScopes.map((option) => (
                      <MenuItem key={option} value={option}>
                        {t(`apiTokens.scopes.${option}`)}
                      </MenuItem>
                    ))}
                  </TextField>
                </Stack>
              </Fragment>
            );
          })}
        </Box>
        <FormHelperText error={false}>
          {t('mcpOAuth.selection.helper')}
        </FormHelperText>
      </FormControl>

      <Box>
        <FormControlLabel
          disabled={disabled}
          control={
            <Switch
              checked={autoAddNewProjects}
              onChange={(event) => onAutoAddNewProjectsChange(event.target.checked)}
              slotProps={{ input: { 'aria-describedby': autoAddHelperId } }}
            />
          }
          label={t('mcpOAuth.selection.autoAdd')}
        />
        <FormHelperText id={autoAddHelperId}>{t('mcpOAuth.selection.autoAddHelper')}</FormHelperText>
      </Box>

      {moderationRead ? (
        <Box>
          <FormControlLabel
            disabled={disabled}
            control={
              <Switch
                checked={moderationRead.checked}
                onChange={(event) => {
                  moderationRead.onChange(event.target.checked);
                  if (!event.target.checked) moderationSuggest?.onChange(false);
                }}
                slotProps={{ input: { 'aria-describedby': moderationReadHelperId } }}
              />
            }
            label={t('mcpOAuth.selection.moderationRead')}
          />
          <FormHelperText id={moderationReadHelperId}>
            {t('mcpOAuth.selection.moderationReadHelper')}
          </FormHelperText>
          {moderationSuggest ? (
            <Box sx={{ pl: 4, mt: 1 }}>
              <FormControlLabel
                disabled={disabled || !moderationRead.checked}
                control={
                  <Switch
                    checked={moderationRead.checked && moderationSuggest.checked}
                    onChange={(event) => moderationSuggest.onChange(event.target.checked)}
                    slotProps={{ input: { 'aria-describedby': moderationSuggestHelperId } }}
                  />
                }
                label={t('mcpOAuth.selection.moderationSuggest')}
              />
              <FormHelperText id={moderationSuggestHelperId}>
                {t('mcpOAuth.selection.moderationSuggestHelper')}
              </FormHelperText>
            </Box>
          ) : null}
        </Box>
      ) : null}
    </Stack>
  );
}
