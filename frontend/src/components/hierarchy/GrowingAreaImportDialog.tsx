import { useCallback, useId, useRef, useState } from 'react';
import { isAxiosError } from 'axios';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Dialog,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  List,
  ListItem,
  ListItemText,
  Stack,
  Typography,
} from '@mui/material';
import UploadFileOutlinedIcon from '@mui/icons-material/UploadFileOutlined';
import type { TFunction } from 'i18next';
import { growingAreaImportAPI } from '../../api/api';
import type {
  GrowingAreaImportApplyResponse,
  GrowingAreaImportAreaInput,
  GrowingAreaImportIssue,
  GrowingAreaImportPreviewItem,
  GrowingAreaImportPreviewResponse,
} from '../../api/types';
import { Disclosure } from '../Disclosure';
import {
  ForeignImportFileAlert,
  ImportDialogActions,
  ImportPreviewFileRow,
  ImportTemplateDownloads,
} from '../ImportDialogLayout';
import { FOREIGN_FILE_CODES } from '../../export/foreignImportFile';
import { useTranslation } from '../../i18n';
import { showGlobalSnackbar } from '../../utils/globalSnackbar';
import { formatLocalizedNumber, resolveLocaleFromLanguage } from '../../utils/numberLocalization';
import {
  downloadGrowingAreaTemplate,
  getGrowingAreaColumnHeader,
  GROWING_AREA_EXPORT_FORMATS,
  parseGrowingAreaImportFile,
  type GrowingAreaCanonicalField,
  type GrowingAreaClientParseError,
  type GrowingAreaExportFormat,
  type ParsedGrowingAreaFileResult,
} from './growingAreaExchange';

export const MAX_GROWING_AREA_IMPORT_COUNT = 5000;

interface GrowingAreaImportDialogProps {
  open: boolean;
  projectId: number | null;
  projectName?: string;
  season?: { id: number; label: string; start_date: string; end_date: string } | null;
  onClose: () => void;
  onImported: (result: GrowingAreaImportApplyResponse) => Promise<void> | void;
}

type Stage = 'select' | 'preparing' | 'preview' | 'applying';

function generateRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return '00000000-0000-4000-8000-000000000000';
}

function formatLocationLabel(
  t: TFunction,
  sheet: string | null | undefined,
  row: number | null | undefined,
  format: GrowingAreaExportFormat,
): string {
  if (format === 'json' && row) {
    return t('hierarchy:import.entryPosition', { index: row });
  }
  if (sheet && row) {
    return t('hierarchy:import.sheetRowPosition', { sheet, row });
  }
  if (row) {
    return t('hierarchy:import.rowPosition', { row });
  }
  return '';
}

function formatFieldLabel(t: TFunction, field: string | undefined): string {
  if (!field) return '';
  if (field === 'layout') return t('hierarchy:import.columns.layout');
  if (field === 'name') return t('hierarchy:columns.name');
  try {
    return getGrowingAreaColumnHeader(t, field as GrowingAreaCanonicalField);
  } catch {
    return field;
  }
}

function formatIssueMessage(t: TFunction, issue: GrowingAreaImportIssue): string {
  const fieldLabel = formatFieldLabel(t, issue.field);
  const key = `hierarchy:import.issueCodes.${issue.code}`;
  const translated = t(key, {
    field: fieldLabel,
    defaultValue: '',
  });
  if (translated) return translated;
  return fieldLabel
    ? `${fieldLabel}: ${t('hierarchy:import.issueCodes.fallback')}`
    : t('hierarchy:import.issueCodes.fallback');
}

function formatClientParseError(
  t: TFunction,
  err: GrowingAreaClientParseError,
  format: GrowingAreaExportFormat,
): string {
  const pos = formatLocationLabel(t, err.sheet, err.row, format);
  const fieldLabel = formatFieldLabel(t, err.field);
  const msg = t(`hierarchy:import.parseErrors.${err.code}`, {
    field: fieldLabel,
    value: err.detail ?? '',
    defaultValue: t('hierarchy:import.parseErrors.fallback'),
  });
  return pos ? `${pos}: ${msg}` : msg;
}

function formatAreaPath(item: GrowingAreaImportPreviewItem, t: TFunction): string {
  const parts = [item.location, item.field, item.bed].filter((part): part is string => Boolean(part));
  const path = parts.length > 0 ? parts.join(' › ') : item.name;
  const typeLabel = item.type ? t(`hierarchy:details.entityType.${item.type}`) : '';
  return typeLabel ? `${typeLabel}: ${path}` : path;
}

type ForeignFile = 'plantingPlans' | 'projectExport';

function foreignFileOf(code: string | undefined): ForeignFile | null {
  if (code === FOREIGN_FILE_CODES.plantingPlans) return 'plantingPlans';
  return code === FOREIGN_FILE_CODES.projectExport ? 'projectExport' : null;
}

export function GrowingAreaImportDialog({
  open,
  projectId,
  projectName,
  season,
  onClose,
  onImported,
}: GrowingAreaImportDialogProps) {
  const { t, i18n } = useTranslation(['hierarchy', 'locations', 'plantingPlans', 'crops', 'navigation', 'common']);
  const maxAreasLabel = formatLocalizedNumber(
    MAX_GROWING_AREA_IMPORT_COUNT,
    resolveLocaleFromLanguage(i18n.resolvedLanguage ?? i18n.language),
    { maximumFractionDigits: 0 },
  );
  const titleId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const requestIdRef = useRef<string>(generateRequestId());

  const [stage, setStage] = useState<Stage>('select');
  const [dragOver, setDragOver] = useState(false);
  const [fileName, setFileName] = useState('');
  const [parsed, setParsed] = useState<ParsedGrowingAreaFileResult | null>(null);
  const [preview, setPreview] = useState<GrowingAreaImportPreviewResponse | null>(null);
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [clientErrors, setClientErrors] = useState<string[]>([]);
  const [foreignFile, setForeignFile] = useState<ForeignFile | null>(null);
  const [templateError, setTemplateError] = useState(false);
  const [replaceDefaultLocation, setReplaceDefaultLocation] = useState(true);

  const reset = useCallback(() => {
    setStage('select');
    setDragOver(false);
    setFileName('');
    setParsed(null);
    setPreview(null);
    setErrorMessage('');
    setClientErrors([]);
    setForeignFile(null);
    setTemplateError(false);
    setReplaceDefaultLocation(true);
    requestIdRef.current = generateRequestId();
  }, []);

  const handleClose = useCallback(() => {
    if (stage === 'preparing' || stage === 'applying') return;
    reset();
    onClose();
  }, [onClose, reset, stage]);

  const handleTemplateDownload = useCallback((format: GrowingAreaExportFormat) => {
    setTemplateError(false);
    try {
      downloadGrowingAreaTemplate(t, format);
    } catch {
      setTemplateError(true);
    }
  }, [t]);

  const handleFileSelected = async (file: File) => {
    if (projectId == null) {
      setErrorMessage(t('hierarchy:import.errors.noProject'));
      return;
    }
    setStage('preparing');
    setFileName(file.name);
    setErrorMessage('');
    setClientErrors([]);
    setForeignFile(null);
    setPreview(null);
    requestIdRef.current = generateRequestId();

    const parsedFile = await parseGrowingAreaImportFile(file);
    setParsed(parsedFile);

    const foreign = foreignFileOf(parsedFile.parseErrors[0]?.code);
    if (foreign) {
      setForeignFile(foreign);
      setStage('select');
      return;
    }

    if (parsedFile.parseErrors.length > 0) {
      setClientErrors(parsedFile.parseErrors.map(err => formatClientParseError(t, err, parsedFile.format)));
      setStage('select');
      return;
    }

    if (parsedFile.areas.length > MAX_GROWING_AREA_IMPORT_COUNT) {
      setErrorMessage(t('hierarchy:import.errors.tooLarge', { max: maxAreasLabel }));
      setStage('select');
      return;
    }

    try {
      const response = await growingAreaImportAPI.preview(
        {
          areas: parsedFile.areas,
          expected_project_id: projectId,
          expected_season_id: season?.id ?? null,
          source_project_id: parsedFile.sourceProjectId,
        },
        { expectedProjectId: projectId, seasonId: season?.id ?? null },
      );
      setPreview(response.data);
      setReplaceDefaultLocation(true);
      setStage('preview');
    } catch (error) {
      if (isAxiosError(error)) {
        const code = (error.response?.data as { code?: string } | undefined)?.code;
        if (code === 'growing_area_import_project_changed') {
          setErrorMessage(t('hierarchy:import.errors.projectChanged'));
        } else if (code === 'growing_area_import_season_changed') {
          setErrorMessage(t('hierarchy:import.errors.seasonChanged'));
        } else if (code === 'growing_area_import_too_large' || error.response?.status === 413) {
          setErrorMessage(t('hierarchy:import.errors.tooLarge', { max: maxAreasLabel }));
        } else {
          setErrorMessage(t('hierarchy:import.errors.previewFailed'));
        }
      } else {
        setErrorMessage(t('hierarchy:import.errors.previewFailed'));
      }
      setStage('select');
    }
  };

  const handleApply = async () => {
    if (!parsed || !preview?.can_apply || projectId == null || stage === 'applying') return;
    setStage('applying');
    setErrorMessage('');
    try {
      const response = await growingAreaImportAPI.apply(
        {
          areas: parsed.areas as GrowingAreaImportAreaInput[],
          expected_project_id: projectId,
          expected_season_id: season?.id ?? null,
          source_project_id: parsed.sourceProjectId,
          request_id: requestIdRef.current,
          replace_default_location_id: replaceDefaultLocation
            ? preview.replaceable_default_location?.id ?? null
            : null,
        },
        { expectedProjectId: projectId, seasonId: season?.id ?? null },
      );
      await onImported(response.data);
      showGlobalSnackbar({
        message: response.data.skipped_count > 0
          ? t('hierarchy:import.successWithSkipped', {
            created: response.data.created_count,
            skipped: response.data.skipped_count,
          })
          : t('hierarchy:import.success', { count: response.data.created_count }),
        severity: 'success',
      });
      reset();
      onClose();
    } catch (error) {
      if (isAxiosError(error)) {
        const data = error.response?.data as { code?: string; preview?: GrowingAreaImportPreviewResponse } | undefined;
        if (data?.code === 'growing_area_import_blocked' && data.preview) {
          setPreview(data.preview);
          setErrorMessage(t('hierarchy:import.errors.blocked'));
          setStage('preview');
          return;
        }
        if (data?.code === 'growing_area_import_project_changed') {
          setErrorMessage(t('hierarchy:import.errors.projectChanged'));
          setStage('preview');
          return;
        }
        if (data?.code === 'growing_area_import_season_changed') {
          setErrorMessage(t('hierarchy:import.errors.seasonChanged'));
          setStage('preview');
          return;
        }
        if (data?.code === 'growing_area_import_too_large' || error.response?.status === 413) {
          setErrorMessage(t('hierarchy:import.errors.tooLarge', { max: maxAreasLabel }));
          setStage('preview');
          return;
        }
      }
      setErrorMessage(t('hierarchy:import.errors.applyFailed'));
      setStage('preview');
    }
  };

  const busy = stage === 'preparing' || stage === 'applying';
  const targetProjectLabel = preview?.project.name ?? projectName ?? '';
  const targetSeasonLabel = preview?.season?.label ?? season?.label ?? null;

  const createItems = preview?.items.filter(item => item.status === 'create') ?? [];
  const skipItems = preview?.items.filter(item => item.status === 'skip') ?? [];
  const conflictItems = preview?.items.filter(item => item.status === 'conflict') ?? [];
  const errorItems = preview?.items.filter(item => item.status === 'error') ?? [];

  return (
    <Dialog open={open} onClose={handleClose} maxWidth="md" fullWidth aria-labelledby={titleId}>
      <DialogTitle id={titleId}>{t('hierarchy:import.title')}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ mt: 0.5 }}>
          <Alert severity="info" variant="outlined">
            <Typography variant="body2">
              {targetSeasonLabel
                ? t('hierarchy:import.targetContextWithSeason', {
                  project: targetProjectLabel,
                  season: targetSeasonLabel,
                })
                : t('hierarchy:import.targetContextNoSeason', { project: targetProjectLabel })}
            </Typography>
          </Alert>

          {errorMessage ? <Alert severity="error">{errorMessage}</Alert> : null}

          {foreignFile === 'plantingPlans' ? (
            <ForeignImportFileAlert
              title={t('hierarchy:import.plantingPlanFile.title')}
              hint={t('hierarchy:import.plantingPlanFile.hint', { page: t('navigation:plantingPlans') })}
            />
          ) : null}
          {foreignFile === 'projectExport' ? (
            <ForeignImportFileAlert
              title={t('crops:import.projectExport.title')}
              hint={t('crops:import.projectExport.hint')}
            />
          ) : null}

          {clientErrors.length > 0 ? (
            <Alert severity="error">
              <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
                {t('hierarchy:import.parseErrorHeading', { file: fileName })}
              </Typography>
              <List dense disablePadding>
                {clientErrors.slice(0, 20).map((msg, idx) => (
                  <ListItem key={`${idx}-${msg}`} disableGutters sx={{ py: 0.25 }}>
                    <ListItemText primary={msg} slotProps={{ primary: { variant: 'body2' } }} />
                  </ListItem>
                ))}
              </List>
            </Alert>
          ) : null}

          {stage === 'select' || stage === 'preparing' ? (
            <>
              <Box
                aria-busy={stage === 'preparing'}
                onDragOver={event => { event.preventDefault(); if (!busy) setDragOver(true); }}
                onDragLeave={() => setDragOver(false)}
                onDrop={event => {
                  event.preventDefault();
                  setDragOver(false);
                  const file = event.dataTransfer.files[0];
                  if (file && !busy) void handleFileSelected(file);
                }}
                onClick={() => { if (!busy) fileInputRef.current?.click(); }}
                sx={{
                  position: 'relative',
                  border: '2px dashed',
                  borderColor: dragOver ? 'primary.main' : 'divider',
                  borderRadius: 1,
                  p: 3,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 1.5,
                  bgcolor: dragOver ? 'action.hover' : 'transparent',
                  cursor: busy ? 'progress' : 'pointer',
                }}
              >
                {stage === 'preparing' ? (
                  <Box role="status" sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1.5 }}>
                    <CircularProgress size={32} />
                    <Typography variant="body2">{t('hierarchy:import.preparing')}</Typography>
                  </Box>
                ) : (
                  <>
                    <UploadFileOutlinedIcon sx={{ fontSize: 40, color: 'text.secondary' }} />
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".ods,.xlsx,.csv,.json"
                      style={{ display: 'none' }}
                      onChange={event => {
                        const file = event.target.files?.[0];
                        event.target.value = '';
                        if (file && !busy) void handleFileSelected(file);
                      }}
                    />
                    <Button
                      variant="contained"
                      component="span"
                      onClick={event => {
                        event.stopPropagation();
                        if (!busy) fileInputRef.current?.click();
                      }}
                    >
                      {t('hierarchy:import.selectFileButton')}
                    </Button>
                    <Typography variant="body2" color="text.secondary" sx={{ textAlign: 'center' }}>
                      {t('hierarchy:import.supportedFormats')}
                    </Typography>
                  </>
                )}
              </Box>

              <Box>
                <ImportTemplateDownloads
                  formats={GROWING_AREA_EXPORT_FORMATS}
                  disabled={busy}
                  onDownload={handleTemplateDownload}
                />
                {templateError ? (
                  <Alert severity="error" sx={{ mt: 1 }}>{t('hierarchy:import.templateError')}</Alert>
                ) : null}
              </Box>

              <Disclosure label={t('hierarchy:import.formatHelpToggle')}>
                <Typography variant="body2" color="text.secondary">
                  {t('hierarchy:import.formatHelpBody')}
                </Typography>
              </Disclosure>
            </>
          ) : null}

          {(stage === 'preview' || stage === 'applying') && preview ? (
            <>
              <ImportPreviewFileRow
                fileName={fileName}
                actionLabel={t('hierarchy:import.chooseAnotherFileShort')}
                actionAriaLabel={t('hierarchy:import.chooseAnotherFile')}
                disabled={busy}
                onChooseAnotherFile={reset}
              />

              <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
                <Chip
                  color="success"
                  variant="outlined"
                  label={t('hierarchy:import.summary.new', { count: preview.summary.create })}
                />
                <Chip
                  variant="outlined"
                  label={t('hierarchy:import.summary.skipped', { count: preview.summary.skip })}
                />
                {preview.summary.conflict > 0 ? (
                  <Chip
                    color="warning"
                    label={t('hierarchy:import.summary.conflicts', { count: preview.summary.conflict })}
                  />
                ) : null}
                {preview.summary.error > 0 ? (
                  <Chip
                    color="error"
                    label={t('hierarchy:import.summary.errors', { count: preview.summary.error })}
                  />
                ) : null}
              </Stack>

              {preview.summary.create > 0 ? (
                <Typography variant="body2" color="text.secondary">
                  {t('hierarchy:import.summary.breakdown', {
                    locations: preview.summary.locations_to_create,
                    fields: preview.summary.fields_to_create,
                    beds: preview.summary.beds_to_create,
                  })}
                </Typography>
              ) : null}

              {preview.can_apply && preview.replaceable_default_location ? (
                <FormControlLabel
                  sx={{ m: 0, alignItems: 'flex-start' }}
                  control={(
                    <Checkbox
                      checked={replaceDefaultLocation}
                      disabled={busy}
                      onChange={(_, checked) => setReplaceDefaultLocation(checked)}
                      sx={{ pt: 0 }}
                    />
                  )}
                  label={(
                    <Typography variant="body2">
                      {t('hierarchy:import.replaceDefaultLocation', {
                        name: preview.replaceable_default_location.name,
                      })}
                    </Typography>
                  )}
                />
              ) : null}

              {parsed && parsed.recognizedColumns.length > 0 ? (
                <Disclosure label={t('hierarchy:import.recognizedColumns', { count: parsed.recognizedColumns.length })}>
                  <Stack direction="row" spacing={0.5} useFlexGap sx={{ flexWrap: 'wrap', mt: 0.5 }}>
                    {parsed.recognizedColumns.map(col => (
                      <Chip key={col.field} size="small" variant="outlined" label={col.header} />
                    ))}
                  </Stack>
                  {parsed.skippedReadOnlyRows > 0 ? (
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
                      {t('hierarchy:import.skippedReadOnlyRows', { count: parsed.skippedReadOnlyRows })}
                    </Typography>
                  ) : null}
                </Disclosure>
              ) : null}

              {preview.summary.create === 0 && preview.summary.conflict === 0 && preview.summary.error === 0 ? (
                <Alert severity="info">{t('hierarchy:import.nothingToCreate')}</Alert>
              ) : null}

              {errorItems.length > 0 ? (
                <Box>
                  <Typography variant="subtitle2" color="error.main">
                    {t('hierarchy:import.sections.errors')} ({errorItems.length})
                  </Typography>
                  <List dense>
                    {errorItems.map(item => {
                      const pos = formatLocationLabel(t, item.source_sheet, item.source_row, parsed?.format ?? 'ods');
                      return (
                        <ListItem key={`err-${item.index}`} disableGutters>
                          <ListItemText
                            primary={pos ? `${pos} · ${formatAreaPath(item, t)}` : formatAreaPath(item, t)}
                            secondary={item.errors.map(issue => formatIssueMessage(t, issue)).join(' · ')}
                          />
                        </ListItem>
                      );
                    })}
                  </List>
                </Box>
              ) : null}

              {conflictItems.length > 0 ? (
                <Box>
                  <Typography variant="subtitle2" color="warning.main">
                    {t('hierarchy:import.sections.conflicts')} ({conflictItems.length})
                  </Typography>
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>
                    {t('hierarchy:import.conflictsHint')}
                  </Typography>
                  <List dense>
                    {conflictItems.map(item => {
                      const pos = formatLocationLabel(t, item.source_sheet, item.source_row, parsed?.format ?? 'ods');
                      return (
                        <ListItem key={`conf-${item.index}`} disableGutters>
                          <ListItemText
                            primary={pos ? `${pos} · ${formatAreaPath(item, t)}` : formatAreaPath(item, t)}
                            secondary={item.conflicts.map(issue => formatIssueMessage(t, issue)).join(' · ')}
                          />
                        </ListItem>
                      );
                    })}
                  </List>
                </Box>
              ) : null}

              {createItems.length > 0 ? (
                <Box>
                  <Typography variant="subtitle2" color="success.main">
                    {t('hierarchy:import.sections.new')} ({createItems.length})
                  </Typography>
                  <List dense>
                    {createItems.slice(0, 100).map(item => (
                      <ListItem key={`new-${item.index}`} disableGutters sx={{ py: 0.25 }}>
                        <ListItemText primary={formatAreaPath(item, t)} />
                      </ListItem>
                    ))}
                  </List>
                </Box>
              ) : null}

              {skipItems.length > 0 ? (
                <Disclosure label={`${t('hierarchy:import.sections.skipped')} (${skipItems.length})`}>
                  <List dense>
                    {skipItems.slice(0, 100).map(item => (
                      <ListItem key={`skip-${item.index}`} disableGutters sx={{ py: 0.25 }}>
                        <ListItemText primary={formatAreaPath(item, t)} />
                      </ListItem>
                    ))}
                  </List>
                </Disclosure>
              ) : null}

              {stage === 'applying' ? (
                <Stack direction="row" spacing={1} role="status" sx={{ alignItems: 'center' }}>
                  <CircularProgress size={20} />
                  <Typography variant="body2">{t('hierarchy:import.applying')}</Typography>
                </Stack>
              ) : null}
            </>
          ) : null}
        </Stack>
      </DialogContent>
      <ImportDialogActions
        cancelLabel={t('common:actions.cancel')}
        cancelDisabled={busy}
        onCancel={handleClose}
        primaryAction={stage === 'preview' || stage === 'applying' ? {
          label: t('hierarchy:import.submit'),
          disabled: !preview?.can_apply || busy,
          onClick: () => { void handleApply(); },
        } : null}
      />
    </Dialog>
  );
}
