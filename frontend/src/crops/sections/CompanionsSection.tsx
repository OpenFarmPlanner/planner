import DeleteIcon from '@mui/icons-material/Delete';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import { useState, type MouseEvent } from 'react';
import SwapVertIcon from '@mui/icons-material/SwapVert';
import SyncAltIcon from '@mui/icons-material/SyncAlt';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  IconButton,
  InputAdornment,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';

import type { CompanionKind, CompanionReason } from '../../api/types';
import { AppTooltip } from '../../components/AppTooltip';
import { CompanionNoteLanguageField } from '../CompanionNoteLanguageField';
import { useTranslation } from '../../i18n';
import { CompanionKindColumns, CompanionKindHeading } from '../CompanionKindColumns';
import { COMPANION_KIND_STYLES } from '../companionKindStyles';
import {
  COMPANION_KINDS,
  COMPANION_REASONS,
  companionReasonLabelKey,
  companionTargetKey,
  emptyCompanionFormRow,
  findCompanionOptionByName,
  isCompanionInformationText,
  type CompanionFormOption,
  type CompanionFormRow,
  type CompanionFormTarget,
} from '../companions';
import type { CompanionFormRowsState } from '../useCompanionFormRows';
import LoadRetryButton from '../../components/LoadRetryButton';

interface CompanionsSectionProps {
  state: CompanionFormRowsState;
  disabled?: boolean;
  compact?: boolean;
  hideTitle?: boolean;
  onRetry?: () => void;
}

const ADD_LABEL_KEYS: Record<CompanionKind, string> = {
  good: 'companions.form.addGood',
  bad: 'companions.form.addBad',
};

const MOVE_LABEL_KEYS: Record<CompanionKind, string> = {
  good: 'companions.form.moveToBad',
  bad: 'companions.form.moveToGood',
};

const OTHER_KIND: Record<CompanionKind, CompanionKind> = { good: 'bad', bad: 'good' };

/**
 * For buttons below a neighbour field. Leaving the field resolves its typed name,
 * which can add a line that moves the button away before the click lands, so the
 * field is only left once the button was clicked.
 */
const leaveFieldOnClick = (action: () => void) => ({
  onMouseDown: (event: MouseEvent<HTMLButtonElement>) => event.preventDefault(),
  onClick: (event: MouseEvent<HTMLButtonElement>) => {
    event.currentTarget.focus();
    action();
  },
});

/**
 * Shared row controls for the project companion dialog and library proposals.
 * Compact mode expands one editor at a time; library rows remain staged with
 * their entry. Note languages, target resolution and validation are shared.
 */
export function CompanionsSection({ state, disabled = false, compact = false, hideTitle = false, onRetry }: CompanionsSectionProps) {
  const { t } = useTranslation(['crops', 'common']);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const { mode, rows, setRows, options, allowFreeText, errors } = state;
  const activeKey = rows.find(row => errors[row.key])?.key ?? expandedKey;
  if (mode === 'hidden') return null;

  if (mode === 'readOnly') {
    if (state.loaded && !state.failed && rows.length === 0) {
      return (
        <Box data-testid="crop-companions-form-section" sx={{ mt: 1 }}>
          {!hideTitle ? <Typography variant="h6" sx={{ mb: 1 }}>{t('companions.title')}</Typography> : null}
          <Typography variant="body2" color="text.secondary">
            {t('companions.form.varietyReadOnlyEmpty', { name: state.kulturName })}
          </Typography>
        </Box>
      );
    }
    return (
      <Box data-testid="crop-companions-form-section" sx={{ mt: 1 }}>
        {!hideTitle ? <Typography variant="h6" sx={{ mb: 1 }}>{t('companions.title')}</Typography> : null}
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
          {t('companions.form.varietyReadOnly', { name: state.kulturName })}
        </Typography>
        <CompanionKindColumns
          items={rows.map((row) => ({
            key: row.key,
            kind: row.kind,
            label: row.target?.label ?? '',
            detail: [row.reason === 'other' ? '' : t(companionReasonLabelKey(row.reason)), row.note]
              .filter(Boolean).join(': '),
            informational: row.target?.type === 'text' && isCompanionInformationText(row.target.text),
          }))}
        />
      </Box>
    );
  }

  const updateRow = (key: string, patch: Partial<CompanionFormRow>) => {
    setRows((current) => current.map((row) => {
      if (row.key !== key) return row;
      const language = row.noteLanguage ?? state.noteLanguage;
      return {
        ...row, ...patch, ...(patch.note !== undefined && language ? {
          notes: { ...row.notes, [language]: patch.note },
          noteChanges: { ...row.noteChanges, [language]: patch.note },
        } : {}),
      };
    }));
  };
  const removeRow = (key: string) => setRows((current) => current.filter((row) => row.key !== key));
  const addButton = (kind: CompanionKind) => {
    const { Icon, paletteColor } = COMPANION_KIND_STYLES[kind];
    return <Button key={kind} variant="text" size="small" color={paletteColor} startIcon={<Icon aria-hidden />}
      sx={{ whiteSpace: 'nowrap' }} disabled={disabled || !state.loaded}
      {...leaveFieldOnClick(() => {
        const row = { ...emptyCompanionFormRow(kind), noteLanguage: state.noteLanguage };
        setRows((current) => [...current, row]);
        setExpandedKey(row.key);
      })}>{t(ADD_LABEL_KEYS[kind])}</Button>;
  };

  return (
    <Box data-testid="crop-companions-form-section" sx={{ mt: 1 }}>
      {!hideTitle ? <Typography variant="h6">{t('companions.title')}</Typography> : null}
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        {t(allowFreeText ? 'companions.form.description' : 'companions.form.libraryDescription')}
      </Typography>
      {state.setNoteLanguage ? <Box sx={{ mb: 1 }}><CompanionNoteLanguageField
        value={state.noteLanguage ?? 'de'} onChange={state.setNoteLanguage} disabled={disabled}
      /></Box> : null}
      {state.failed ? <Alert severity="error" action={onRetry ? <LoadRetryButton onClick={onRetry} /> : undefined} sx={{ mb: 1 }}>{t('companions.loadError')}</Alert> : null}
      <Stack spacing={1.5}>
        {/* Dedicated-editor groups keep their add action available when empty. */}
        {[...COMPANION_KINDS, null].map((kind) => {
          const kindRows = rows.filter((row) => {
            const information = row.target?.type === 'text' && isCompanionInformationText(row.target.text);
            return kind === null ? information : row.kind === kind && !information;
          });
          if (kindRows.length === 0 && (!compact || kind === null)) return null;
          return (
            <Box key={kind ?? 'information'} data-testid={`companion-form-group-${kind ?? 'information'}`}>
              {kind ? <CompanionKindHeading kind={kind} /> : <Typography variant="body2" color="text.secondary">{t('companions.information')}</Typography>}
              {kindRows.map((row, index) => {
                const targetDisplayLabel = row.target
                  ? (row.target.type === 'species' && row.target.isSpeciesGroup
                    ? t('companions.speciesGroupLabel', { name: row.target.label })
                    : row.target.label)
                  : t('companions.form.neighbor');
                return (
                compact && activeKey !== row.key ? <Box key={row.key} data-testid="companion-compact-row"
                  sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, py: 1, borderBottom: 1, borderColor: 'divider' }}>
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography sx={{ overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>{targetDisplayLabel}</Typography>
                    {row.reason !== 'other' ? <Typography variant="body2" color="text.secondary">{t(companionReasonLabelKey(row.reason))}</Typography> : null}
                    {row.note ? <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{row.note}</Typography> : null}
                  </Box>
                  <IconButton size="small" disabled={disabled} aria-label={t('companions.editNamed', { name: targetDisplayLabel })}
                    {...leaveFieldOnClick(() => setExpandedKey(row.key))}><EditOutlinedIcon fontSize="small" /></IconButton>
                  <IconButton size="small" color="error" disabled={disabled} aria-label={t('companions.delete')}
                    {...leaveFieldOnClick(() => removeRow(row.key))}><DeleteIcon fontSize="small" /></IconButton>
                </Box> : <Box key={row.key}>
                <CompanionFormRowFields
                  row={row}
                  divided={index > 0}
                  options={options}
                  allowFreeText={allowFreeText}
                  error={errors[row.key]}
                  memberNames={row.target?.type === 'species' && row.target.isSpeciesGroup
                    ? state.groupMemberNames(row.target.speciesId) : []}
                  disabled={disabled}
                  autoFocus={compact}
                  onChange={(patch) => updateRow(row.key, patch)}
                  onRemove={() => removeRow(row.key)}
                  resolveRow={state.resolveRow}
                  setTypedName={state.setTypedName}
                />
                {compact ? <Button size="small" disabled={disabled} {...leaveFieldOnClick(() => setExpandedKey(null))}>{t('common:actions.close')}</Button> : null}
                </Box>
              ); })}
              {compact && kind ? addButton(kind) : null}
            </Box>
          );
        })}
        {!compact && state.loaded && !state.failed && rows.length === 0 ? (
          <Typography variant="body2" color="text.secondary" data-testid="companion-form-empty">
            {t('companions.form.empty')}
          </Typography>
        ) : null}
        {!compact ? <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>{COMPANION_KINDS.map(addButton)}</Box> : null}
      </Stack>
    </Box>
  );
}

interface CompanionFormRowFieldsProps {
  row: CompanionFormRow;
  divided: boolean;
  options: CompanionFormOption[];
  allowFreeText: boolean;
  error?: 'required' | 'duplicate';
  /** Crop species a chosen species group covers. */
  memberNames: string[];
  disabled: boolean;
  autoFocus?: boolean;
  onChange: (patch: Partial<CompanionFormRow>) => void;
  onRemove: () => void;
  resolveRow: CompanionFormRowsState['resolveRow'];
  setTypedName: CompanionFormRowsState['setTypedName'];
}

/**
 * One neighbour in a single row (two lines on a phone): neighbour, reason,
 * note, move to the other kind, delete.
 */
function CompanionFormRowFields({
  row,
  divided,
  options,
  allowFreeText,
  error,
  memberNames,
  disabled,
  autoFocus = false,
  onChange,
  onRemove,
  resolveRow,
  setTypedName,
}: CompanionFormRowFieldsProps) {
  const { t } = useTranslation(['crops', 'common']);
  const errorText = error === 'required'
    ? t('companions.form.neighborRequired')
    : error === 'duplicate' ? t('companions.duplicate') : '';
  const sharedPairText = row.target?.type === 'crop' ? t('companions.form.sharedPair', { name: row.target.label }) : '';
  const information = row.target?.type === 'text' && isCompanionInformationText(row.target.text);
  const formatOptionLabel = (option: CompanionFormTarget | string): string => {
    if (typeof option === 'string') return option;
    if (option.type === 'species' && option.isSpeciesGroup) {
      return t('companions.speciesGroupLabel', { name: option.label });
    }
    return option.label;
  };
  const groupLabel = (name: string): string => t('companions.speciesGroupLabel', { name });
  const coversText = memberNames.length > 0 ? t('companions.form.covers', { names: memberNames.join(', ') }) : '';
  // Typed text is only matched once the user is done with the field: matching
  // while typing would replace the text with the option's label.
  const commitTypedText = (): boolean => {
    const resolved = resolveRow(row);
    const matched = resolved !== row && resolved.target !== null;
    if (resolved !== row) onChange({ target: resolved.target });
    // The library holds no free text: a name that matched nothing is dropped.
    if (!allowFreeText) setTypedName(row.key, '');
    return matched;
  };

  return (
    <Box
      data-testid="crop-companion-form-row"
      sx={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'flex-start',
        gap: 1,
        py: 1,
        borderTop: divided ? 1 : 0,
        borderColor: 'divider',
      }}
    >
      {/* The row's value is a plain target; only the options carry their group. */}
      <Autocomplete<CompanionFormTarget & { group?: string }, false, false, boolean>
        freeSolo={allowFreeText}
        size="small"
        sx={{ flex: { xs: '1 1 0', sm: '1 1 200px' }, minWidth: 0, order: 0 }}
        options={options}
        value={row.target}
        disabled={disabled}
        groupBy={(option) => option.group ?? ''}
        getOptionLabel={formatOptionLabel}
        getOptionKey={(option) => (typeof option === 'string' ? option : companionTargetKey(option))}
        isOptionEqualToValue={(option, value) => (
          typeof value !== 'string' && companionTargetKey(option) === companionTargetKey(value)
        )}
        filterOptions={(candidateOptions, state) => {
          const query = state.inputValue.trim().toLocaleLowerCase();
          if (!query) return candidateOptions;
          return candidateOptions.filter((option) => (
            option.label.toLocaleLowerCase().includes(query)
            || formatOptionLabel(option).toLocaleLowerCase().includes(query)
            || (option.type === 'family' && option.familyKey.toLocaleLowerCase().includes(query))
          ));
        }}
        renderOption={({ key, ...optionProps }, option) => (
          <li key={key} {...optionProps}>
            {option.type === 'family'
              ? t('companions.form.wholeFamily', { family: option.label })
              : formatOptionLabel(option)}
          </li>
        )}
        onChange={(_event, value) => {
          setTypedName(row.key, '');
          if (typeof value === 'string') {
            const text = value.trim();
            onChange({ target: findCompanionOptionByName(text, options, groupLabel)
              ?? (text ? { type: 'text', text, label: text, typed: true } : null) });
            return;
          }
          onChange({ target: value });
        }}
        onInputChange={(_event, value, reason) => {
          if (reason !== 'input') return;
          if (!allowFreeText) {
            setTypedName(row.key, value);
            return;
          }
          // The label is the text exactly as typed, so the field never rewrites it.
          onChange({ target: value ? { type: 'text', text: value.trim(), label: value, typed: true } : null });
        }}
        onBlur={commitTypedText}
        // Runs before the Autocomplete's own handling, so a highlighted option still wins.
        // Enter that only resolves the name must not also submit the form.
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          const matched = commitTypedText();
          if (matched && !event.ctrlKey && !event.metaKey) event.preventDefault();
        }}
        renderInput={(params) => (
          <TextField
            {...params}
            autoFocus={autoFocus}
            required
            label={t('companions.form.neighbor')}
            error={Boolean(errorText)}
            // The shared-pair note is a tooltip on the icon; a phone has no
            // hover, so it is spelled out below the field there.
            helperText={errorText || coversText ? (
              <span key="message">{errorText || coversText}</span>
            ) : sharedPairText ? (
              <Box key="shared" component="span" sx={{ display: { xs: 'inline', sm: 'none' } }}>{sharedPairText}</Box>
            ) : undefined}
            slotProps={{
              ...params.slotProps,
              input: {
                ...params.slotProps.input,
                startAdornment: sharedPairText ? (
                  <InputAdornment position="start" sx={{ ml: 0.5, mr: 0 }}>
                    <AppTooltip title={sharedPairText}>
                      <SyncAltIcon
                        fontSize="small"
                        color="action"
                        role="img"
                        aria-hidden={false}
                        aria-label={sharedPairText}
                        data-testid="companion-shared-pair"
                      />
                    </AppTooltip>
                  </InputAdornment>
                ) : params.slotProps.input.startAdornment,
              },
            }}
          />
        )}
      />
      <TextField
        select
        size="small"
        sx={{ flex: { xs: '1 1 0', sm: '0 1 200px' }, minWidth: 0, order: 3 }}
        label={t('companions.form.reason')}
        value={row.reason}
        disabled={disabled}
        onChange={(event) => onChange({ reason: event.target.value as CompanionReason })}
      >
        {COMPANION_REASONS.map((reason) => (
          <MenuItem key={reason} value={reason}>{t(companionReasonLabelKey(reason))}</MenuItem>
        ))}
      </TextField>
      <TextField
        size="small"
        sx={{ flex: { xs: '1 1 0', sm: '1 1 120px' }, minWidth: 0, order: 4 }}
        label={t('companions.form.note')}
        multiline maxRows={4}
        value={row.note}
        disabled={disabled}
        slotProps={{ htmlInput: { maxLength: 500 } }}
        onChange={(event) => onChange({ note: event.target.value })}
      />
      {/* On a phone the actions sit beside the neighbour; reason and note share the second line. */}
      <Box aria-hidden sx={{ display: { xs: 'block', sm: 'none' }, flexBasis: '100%', height: 0, order: 2 }} />
      <Stack direction="row" sx={{ flexShrink: 0, order: { xs: 1, sm: 5 } }}>
        {!information ? <AppTooltip title={t(MOVE_LABEL_KEYS[row.kind])}>
          <IconButton
            size="small"
            disabled={disabled}
            aria-label={t(MOVE_LABEL_KEYS[row.kind])}
            {...leaveFieldOnClick(() => onChange({ kind: OTHER_KIND[row.kind] }))}
          >
            <SwapVertIcon fontSize="small" />
          </IconButton>
        </AppTooltip> : null}
        <AppTooltip title={t('companions.delete')}>
          <IconButton size="small" color="error" disabled={disabled} aria-label={t('companions.delete')} {...leaveFieldOnClick(onRemove)}>
            <DeleteIcon fontSize="small" />
          </IconButton>
        </AppTooltip>
      </Stack>
    </Box>
  );
}
