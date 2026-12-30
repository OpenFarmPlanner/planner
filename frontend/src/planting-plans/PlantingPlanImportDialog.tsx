import { useCallback, useId, useRef, useState, type ReactNode } from 'react';
import { isAxiosError } from 'axios';
import {
  Alert,
  Box,
  Checkbox,
  Chip,
  CircularProgress,
  ClickAwayListener,
  Dialog,
  DialogContent,
  DialogTitle,
  FormControl,
  FormControlLabel,
  FormHelperText,
  InputLabel,
  List,
  ListItem,
  ListItemText,
  MenuItem,
  Select,
  Stack,
  Typography,
} from '@mui/material';
import UploadFileOutlinedIcon from '@mui/icons-material/UploadFileOutlined';
import type { TFunction } from 'i18next';
import { Trans } from 'react-i18next';
import { plantingPlanImportAPI } from '../api/api';
import type {
  PlantingPlanImportApplyResponse,
  PlantingPlanImportIssue,
  PlantingPlanImportPreviewItem,
  PlantingPlanImportPreviewResponse,
  PlantingPlanImportResolutions,
  PlantingPlanImportUnresolvedReference,
} from '../api/types';
import { AppTooltip } from '../components/AppTooltip';
import { cellHintUnderlineSx } from '../components/data-grid/styles';
import { Disclosure } from '../components/Disclosure';
import {
  ForeignImportFileAlert,
  ImportDialogActions,
  ImportPreviewFileRow,
  ImportTemplateDownloads,
} from '../components/ImportDialogLayout';
import { FOREIGN_FILE_CODES } from '../export/foreignImportFile';
import { useTranslation } from '../i18n';
import { useMeasurements } from '../hooks/useMeasurements';
import { useSubmitFieldErrors } from '../hooks/useSubmitFieldErrors';
import { showGlobalSnackbar } from '../utils/globalSnackbar';
import { metricUnit, type Measurements } from '../utils/measurements';
import { formatLocalizedNumber, resolveLocaleFromLanguage } from '../utils/numberLocalization';
import {
  downloadPlantingPlanTemplate,
  getPlantingPlanColumnHeader,
  parsePlantingPlanImportFile,
  PLANTING_PLAN_EXPORT_FORMATS,
  type ParsedPlantingPlanFileResult,
  type PlantingPlanCanonicalField,
  type PlantingPlanClientParseError,
  type PlantingPlanExportFormat,
} from './plantingPlanExchange';
import { formatCalendarDate } from '../utils/dateFormat';

export const MAX_PLANTING_PLAN_IMPORT_COUNT = 5000;

interface PlantingPlanImportDialogProps {
  open: boolean;
  projectId: number | null;
  projectName?: string;
  season?: { id: number; label: string; start_date: string; end_date: string } | null;
  onClose: () => void;
  onImported: (result: PlantingPlanImportApplyResponse) => Promise<void> | void;
}

type Stage = 'select' | 'preparing' | 'preview' | 'applying';

// Resolved in the preview's assignment section, so never repeated in the error list.
const ASSIGNMENT_ISSUE_CODES: ReadonlySet<string> = new Set([
  'unknown_crop', 'ambiguous_crop', 'unknown_bed', 'ambiguous_bed',
]);

function generateRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return '00000000-0000-4000-8000-000000000000';
}

function formatRowPosition(
  t: TFunction,
  sheet: string | null | undefined,
  row: number | null | undefined,
  format: PlantingPlanExportFormat,
): string {
  if (format === 'json' && row) {
    return t('plantingPlans:import.entryPosition', { index: row });
  }
  if (sheet && row) {
    return t('plantingPlans:import.sheetRowPosition', { sheet, row });
  }
  if (row) {
    return t('plantingPlans:import.rowPosition', { row });
  }
  return '';
}

function formatFieldLabel(t: TFunction, field: string | undefined): string {
  if (!field) return '';
  try {
    return getPlantingPlanColumnHeader(t, field as PlantingPlanCanonicalField);
  } catch {
    return field;
  }
}

const MIN_IMPORT_AREA_SQM = 0.01;
const AREA_ISSUE_PARAMS = ['requested_area', 'used_area', 'bed_area'] as const;

/** Bed capacity follows the project units; the smallest area refers to the metric file column. */
function areaIssueParams(issue: PlantingPlanImportIssue, measurements: Measurements, t: TFunction): Record<string, unknown> {
  if (issue.code === 'min_value') {
    return { minimum: formatLocalizedNumber(MIN_IMPORT_AREA_SQM, measurements.locale), unit: metricUnit('area', t) };
  }
  const shown = measurements.system === 'metric' ? [] : AREA_ISSUE_PARAMS.flatMap((name) => {
    const value = issue.params?.[name];
    return typeof value === 'number' ? [[name, measurements.number(value, 'area')]] : [];
  });
  return { unit: measurements.unit('area'), ...Object.fromEntries(shown) };
}

function formatIssueMessage(t: TFunction, issue: PlantingPlanImportIssue, measurements: Measurements): string {
  const fieldLabel = formatFieldLabel(t, issue.field);
  const key = `plantingPlans:import.issueCodes.${issue.code}`;
  const translated = t(key, {
    field: fieldLabel,
    ...(issue.params ?? {}),
    ...areaIssueParams(issue, measurements, t),
    defaultValue: '',
  });
  if (translated) return translated;
  return fieldLabel
    ? `${fieldLabel}: ${t('plantingPlans:import.issueCodes.fallback')}`
    : t('plantingPlans:import.issueCodes.fallback');
}

function formatClientParseError(
  t: TFunction,
  err: PlantingPlanClientParseError,
  format: PlantingPlanExportFormat,
): string {
  const pos = formatRowPosition(t, err.sheet, err.row, format);
  const fieldLabel = formatFieldLabel(t, err.field);
  const msg = t(`plantingPlans:import.parseErrors.${err.code}`, {
    field: fieldLabel,
    value: err.detail ?? '',
    defaultValue: t('plantingPlans:import.parseErrors.fallback'),
  });
  return pos ? `${pos}: ${msg}` : msg;
}

function formatItemTitle(item: PlantingPlanImportPreviewItem, format: PlantingPlanExportFormat, t: TFunction): string {
  const pos = formatRowPosition(t, item.source_sheet, item.source_row, format);
  const parts = [item.season, item.crop, item.bed, item.planting_date].filter(Boolean);
  const desc = parts.join(' · ');
  return pos && desc ? `${pos} — ${desc}` : pos || desc;
}

function ReferenceResolverRow({
  refItem,
  value,
  disabled,
  onChange,
  t,
}: {
  refItem: PlantingPlanImportUnresolvedReference;
  value: string;
  disabled: boolean;
  onChange: (next: string) => void;
  t: TFunction;
}) {
  const labelId = useId();
  const kindLabel = refItem.kind === 'ambiguous'
    ? t('plantingPlans:import.resolution.ambiguous')
    : t('plantingPlans:import.resolution.unknown');
  const entityLabel = refItem.entity_type === 'crop'
    ? t('plantingPlans:import.columns.crop')
    : t('plantingPlans:columns.bed');

  return (
    <Stack
      direction={{ xs: 'column', sm: 'row' }}
      spacing={1}
      sx={{ alignItems: { sm: 'center' }, py: 0.75, borderBottom: '1px solid', borderColor: 'divider' }}
    >
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
          {entityLabel}: {refItem.source_label}
        </Typography>
        <Typography variant="caption" color="text.secondary">
          {kindLabel} · {t('plantingPlans:import.resolution.affectedRows', { count: refItem.row_count })}
        </Typography>
      </Box>
      <FormControl size="small" sx={{ minWidth: { xs: '100%', sm: 240 } }}>
        <InputLabel id={labelId}>{t('plantingPlans:import.resolution.chooseTarget')}</InputLabel>
        <Select
          labelId={labelId}
          label={t('plantingPlans:import.resolution.chooseTarget')}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        >
          <MenuItem value="">
            <em>{t('plantingPlans:import.resolution.unresolvedOption')}</em>
          </MenuItem>
          <MenuItem value="skip">{t('plantingPlans:import.resolution.skipRows')}</MenuItem>
          {refItem.candidates.map(candidate => (
            <MenuItem key={candidate.id} value={String(candidate.id)}>
              {candidate.label}
            </MenuItem>
          ))}
        </Select>
      </FormControl>
    </Stack>
  );
}

function SeasonHistoryTerm({
  children,
  tooltip,
}: {
  children?: ReactNode;
  tooltip: string;
}) {
  const [openKind, setOpenKind] = useState<'hover' | 'focus' | 'click' | null>(null);
  const open = openKind !== null;
  const close = () => setOpenKind(null);
  const dismissed = useRef(false);
  const dismiss = () => {
    dismissed.current = true;
    close();
  };

  return (
    <ClickAwayListener onClickAway={close}>
      <Box component="span" sx={{ display: 'inline' }}>
        <AppTooltip
          title={tooltip}
          open={open}
          onOpen={(event) => {
            if (!dismissed.current) {
              setOpenKind(previous => previous ?? (event.type === 'focus' ? 'focus' : 'hover'));
            }
          }}
          onClose={(event) => {
            if (event.type === 'keydown') dismiss();
            else if (openKind !== 'click') close();
          }}
          describeChild
          disableTouchListener
          slotProps={{
            tooltip: {
              sx: {
                maxWidth: 'min(320px, calc(100vw - 32px))',
              },
            },
          }}
        >
          <Box
            component="button"
            type="button"
            aria-expanded={open}
            onClick={(event) => {
              event.stopPropagation();
              if (openKind === 'click') {
                dismiss();
                return;
              }
              dismissed.current = false;
              setOpenKind('click');
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && open) {
                event.stopPropagation();
                dismiss();
              }
            }}
            onMouseLeave={() => { dismissed.current = false; }}
            onBlur={() => {
              dismissed.current = false;
              close();
            }}
            sx={{
              ...cellHintUnderlineSx,
              display: 'inline',
              p: 0,
              m: 0,
              border: 0,
              background: 'none',
              font: 'inherit',
              color: 'inherit',
              lineHeight: 'inherit',
              cursor: 'help',
              touchAction: 'manipulation',
              borderRadius: 0.5,
              '&:focus-visible': {
                outline: (theme) => `2px solid ${theme.palette.primary.main}`,
                outlineOffset: 2,
              },
            }}
          >
            {children}
          </Box>
        </AppTooltip>
      </Box>
    </ClickAwayListener>
  );
}

type ForeignFile = 'growingAreas' | 'projectExport';

function foreignFileOf(code: string | undefined): ForeignFile | null {
  if (code === FOREIGN_FILE_CODES.growingAreas) return 'growingAreas';
  return code === FOREIGN_FILE_CODES.projectExport ? 'projectExport' : null;
}

export function PlantingPlanImportDialog({
  open,
  projectId,
  projectName,
  season,
  onClose,
  onImported,
}: PlantingPlanImportDialogProps) {
  const { t, i18n } = useTranslation(['plantingPlans', 'crops', 'hierarchy', 'navigation', 'common']);
  const measurements = useMeasurements();
  const maxPlansLabel = formatLocalizedNumber(
    MAX_PLANTING_PLAN_IMPORT_COUNT,
    resolveLocaleFromLanguage(i18n.resolvedLanguage ?? i18n.language),
    { maximumFractionDigits: 0 },
  );
  const titleId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const requestIdRef = useRef<string>(generateRequestId());

  const [stage, setStage] = useState<Stage>('select');
  const [dragOver, setDragOver] = useState(false);
  const [fileName, setFileName] = useState('');
  const [parsed, setParsed] = useState<ParsedPlantingPlanFileResult | null>(null);
  const [preview, setPreview] = useState<PlantingPlanImportPreviewResponse | null>(null);
  const [resolutions, setResolutions] = useState<PlantingPlanImportResolutions>({});
  const [confirmSeasons, setConfirmSeasons] = useState(false);
  const [refreshingPreview, setRefreshingPreview] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [clientErrors, setClientErrors] = useState<string[]>([]);
  const [foreignFile, setForeignFile] = useState<ForeignFile | null>(null);
  const [templateError, setTemplateError] = useState(false);
  const seasonsErrorId = useId();
  const fields = useSubmitFieldErrors({
    confirmSeasons: preview?.missing_seasons.length && !confirmSeasons
      ? t('plantingPlans:import.confirmCreateSeasonsRequired') : '',
  });
  const resetFieldErrors = fields.reset;
  const seasonsError = fields.messageFor('confirmSeasons');

  const reset = useCallback(() => {
    setStage('select');
    setDragOver(false);
    setFileName('');
    setParsed(null);
    setPreview(null);
    setResolutions({});
    setConfirmSeasons(false);
    resetFieldErrors();
    setRefreshingPreview(false);
    setErrorMessage('');
    setClientErrors([]);
    setForeignFile(null);
    setTemplateError(false);
    requestIdRef.current = generateRequestId();
  }, [resetFieldErrors]);

  const handleClose = useCallback(() => {
    if (stage === 'preparing' || stage === 'applying') return;
    reset();
    onClose();
  }, [onClose, reset, stage]);

  const handleTemplateDownload = useCallback((format: PlantingPlanExportFormat) => {
    setTemplateError(false);
    try {
      downloadPlantingPlanTemplate(t, format);
    } catch {
      setTemplateError(true);
    }
  }, [t]);

  const runPreviewRequest = useCallback(async (
    parsedFile: ParsedPlantingPlanFileResult,
    nextResolutions: PlantingPlanImportResolutions,
  ) => {
    if (projectId == null) return null;
    const response = await plantingPlanImportAPI.preview(
      {
        plans: parsedFile.plans,
        expected_project_id: projectId,
        expected_season_id: season?.id ?? null,
        source_project_id: parsedFile.sourceProjectId,
        resolutions: nextResolutions,
      },
      { expectedProjectId: projectId, seasonId: season?.id ?? null },
    );
    return response.data;
  }, [projectId, season?.id]);

  const mapApiError = useCallback((error: unknown, fallbackKey: string): string => {
    if (isAxiosError(error)) {
      const code = (error.response?.data as { code?: string } | undefined)?.code;
      if (code === 'planting_plan_import_project_changed') {
        return t('plantingPlans:import.errors.projectChanged');
      }
      if (code === 'planting_plan_import_season_changed') {
        return t('plantingPlans:import.errors.seasonChanged');
      }
      if (code === 'planting_plan_import_too_large' || error.response?.status === 413) {
        return t('plantingPlans:import.errors.tooLarge', { max: maxPlansLabel });
      }
      if (code === 'planting_plan_import_seasons_unconfirmed') {
        return t('plantingPlans:import.errors.seasonsUnconfirmed');
      }
    }
    return t(fallbackKey);
  }, [maxPlansLabel, t]);

  const handleFileSelected = async (file: File) => {
    if (projectId == null) {
      setErrorMessage(t('plantingPlans:import.errors.noProject'));
      return;
    }
    setStage('preparing');
    setFileName(file.name);
    setErrorMessage('');
    setClientErrors([]);
    setForeignFile(null);
    setPreview(null);
    setResolutions({});
    setConfirmSeasons(false);
    requestIdRef.current = generateRequestId();

    const parsedFile = await parsePlantingPlanImportFile(file);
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

    if (parsedFile.plans.length > MAX_PLANTING_PLAN_IMPORT_COUNT) {
      setErrorMessage(t('plantingPlans:import.errors.tooLarge', { max: maxPlansLabel }));
      setStage('select');
      return;
    }

    try {
      const data = await runPreviewRequest(parsedFile, {});
      if (data) {
        setPreview(data);
        setStage('preview');
      }
    } catch (error) {
      setErrorMessage(mapApiError(error, 'plantingPlans:import.errors.previewFailed'));
      setStage('select');
    }
  };

  const handleResolutionChange = async (
    entityType: 'crop' | 'bed',
    sourceKey: string,
    rawValue: string,
  ) => {
    if (!parsed) return;
    const groupKey = entityType === 'crop' ? 'crops' : 'beds';
    const nextGroup: Record<string, number | 'skip'> = { ...(resolutions[groupKey] ?? {}) };
    if (!rawValue) {
      delete nextGroup[sourceKey];
    } else if (rawValue === 'skip') {
      nextGroup[sourceKey] = 'skip';
    } else {
      const id = Number.parseInt(rawValue, 10);
      if (Number.isInteger(id) && id > 0) nextGroup[sourceKey] = id;
    }
    const nextResolutions: PlantingPlanImportResolutions = {
      ...resolutions,
      [groupKey]: nextGroup,
    };
    setResolutions(nextResolutions);
    setRefreshingPreview(true);
    setErrorMessage('');
    try {
      const data = await runPreviewRequest(parsed, nextResolutions);
      if (data) setPreview(data);
    } catch (error) {
      setErrorMessage(mapApiError(error, 'plantingPlans:import.errors.previewFailed'));
    } finally {
      setRefreshingPreview(false);
    }
  };

  const missingSeasonKeys = preview?.missing_seasons.map(s => s.key) ?? [];
  const needsSeasonConfirmation = missingSeasonKeys.length > 0;
  const canConfirmImport = Boolean(
    preview?.can_apply
    && !refreshingPreview
    && stage === 'preview',
  );

  const handleApply = async () => {
    if (!parsed || !canConfirmImport || projectId == null || !fields.validate()) return;
    setStage('applying');
    setErrorMessage('');
    try {
      const response = await plantingPlanImportAPI.apply(
        {
          plans: parsed.plans,
          expected_project_id: projectId,
          expected_season_id: season?.id ?? null,
          source_project_id: parsed.sourceProjectId,
          resolutions,
          confirm_create_seasons: confirmSeasons ? missingSeasonKeys : [],
          request_id: requestIdRef.current,
        },
        { expectedProjectId: projectId, seasonId: season?.id ?? null },
      );
      await onImported(response.data);
      showGlobalSnackbar({
        message: response.data.season_count > 0
          ? t('plantingPlans:import.successWithSeasons', {
            count: response.data.created_count,
            seasons: response.data.season_count,
          })
          : t('plantingPlans:import.success', { count: response.data.created_count }),
        severity: 'success',
      });
      reset();
      onClose();
    } catch (error) {
      if (isAxiosError(error)) {
        const data = error.response?.data as { code?: string; preview?: PlantingPlanImportPreviewResponse } | undefined;
        if (data?.preview) setPreview(data.preview);
      }
      setErrorMessage(mapApiError(error, 'plantingPlans:import.errors.applyFailed'));
      setStage('preview');
    }
  };

  const unresolvedCrops = preview?.unresolved_references.crops ?? [];
  const unresolvedBeds = preview?.unresolved_references.beds ?? [];
  const allUnresolved = [...unresolvedCrops, ...unresolvedBeds];
  // Rows that only lack an assignment are resolved above, not listed as errors.
  const errorItems = preview?.items.filter(
    item => item.status === 'error' && !item.assignment_open,
  ) ?? [];
  const openCount = preview?.summary.open_assignment_rows ?? 0;
  const errorCount = (preview?.summary.error ?? 0) - openCount;
  const warningItems = preview?.items.filter(item => item.warnings.length > 0 && item.status !== 'error') ?? [];

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      fullWidth
      maxWidth="md"
      aria-labelledby={titleId}
    >
      <DialogTitle id={titleId}>{t('plantingPlans:import.dialogTitle')}</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          {(projectName || season) && (
            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
              {projectName && (
                <Chip
                  size="small"
                  label={t('plantingPlans:import.targetProject', { project: projectName })}
                />
              )}
              {season && (
                <Chip
                  size="small"
                  variant="outlined"
                  label={t('plantingPlans:import.activeSeason', { season: season.label })}
                />
              )}
            </Stack>
          )}

          {errorMessage && <Alert severity="error">{errorMessage}</Alert>}

          {stage === 'select' && (
            <>
              <Alert severity="info">
                <Typography variant="body2" gutterBottom>
                  {t('plantingPlans:import.requirementHint')}
                </Typography>
                <Typography variant="body2">
                  {t('plantingPlans:import.oldestFirstHint')}
                </Typography>
              </Alert>

              <Box
                role="button"
                tabIndex={0}
                aria-label={t('plantingPlans:import.dropzoneAria')}
                onClick={() => fileInputRef.current?.click()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  const file = e.dataTransfer.files?.[0];
                  if (file) void handleFileSelected(file);
                }}
                sx={{
                  border: '2px dashed',
                  borderColor: dragOver ? 'primary.main' : 'divider',
                  borderRadius: 2,
                  p: 3,
                  textAlign: 'center',
                  cursor: 'pointer',
                  bgcolor: dragOver ? 'action.hover' : 'background.default',
                }}
              >
                <UploadFileOutlinedIcon color="primary" sx={{ fontSize: 36, mb: 1 }} />
                <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
                  {t('plantingPlans:import.dropzoneTitle')}
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  {t('plantingPlans:import.dropzoneFormats')}
                </Typography>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".ods,.xlsx,.csv,.json"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) void handleFileSelected(file);
                  }}
                />
              </Box>

              {foreignFile === 'growingAreas' && (
                <ForeignImportFileAlert
                  title={t('plantingPlans:import.growingAreaFile.title')}
                  hint={t('plantingPlans:import.growingAreaFile.hint', { page: t('navigation:fieldsAndBeds') })}
                />
              )}
              {foreignFile === 'projectExport' && (
                <ForeignImportFileAlert
                  title={t('crops:import.projectExport.title')}
                  hint={t('crops:import.projectExport.hint')}
                />
              )}

              {clientErrors.length > 0 && (
                <Alert severity="error">
                  <Typography variant="subtitle2" gutterBottom>
                    {t('plantingPlans:import.parseErrorHeading')}
                  </Typography>
                  <List dense disablePadding>
                    {clientErrors.slice(0, 20).map((msg, idx) => (
                      <ListItem key={idx} disableGutters sx={{ py: 0.25 }}>
                        <ListItemText primary={msg} slotProps={{ primary: { variant: 'body2' } }} />
                      </ListItem>
                    ))}
                  </List>
                </Alert>
              )}

              <Box>
                <ImportTemplateDownloads
                  formats={PLANTING_PLAN_EXPORT_FORMATS}
                  onDownload={handleTemplateDownload}
                />
                {templateError && (
                  <Alert severity="error" sx={{ mt: 1 }}>
                    {t('plantingPlans:import.errors.templateFailed')}
                  </Alert>
                )}
              </Box>
            </>
          )}

          {(stage === 'preparing' || stage === 'applying') && (
            <Stack spacing={1.5} sx={{ alignItems: 'center', py: 4 }}>
              <CircularProgress size={32} />
              <Typography variant="body2" color="text.secondary">
                {stage === 'preparing'
                  ? t('plantingPlans:import.preparing', { file: fileName })
                  : t('plantingPlans:import.applying')}
              </Typography>
            </Stack>
          )}

          {stage === 'preview' && preview && parsed && (
            <>
              <ImportPreviewFileRow
                fileName={fileName}
                actionLabel={t('plantingPlans:import.chooseAnotherFileShort')}
                actionAriaLabel={t('plantingPlans:import.chooseAnotherFile')}
                disabled={refreshingPreview}
                onChooseAnotherFile={reset}
              />

              <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
                <Chip
                  color="success"
                  label={t('plantingPlans:import.summary.create', { count: preview.summary.create })}
                />
                {preview.summary.duplicate > 0 && (
                  <Chip
                    variant="outlined"
                    label={t('plantingPlans:import.summary.duplicate', { count: preview.summary.duplicate })}
                  />
                )}
                {preview.summary.skipped > 0 && (
                  <Chip
                    variant="outlined"
                    label={t('plantingPlans:import.summary.skipped', { count: preview.summary.skipped })}
                  />
                )}
                {openCount > 0 && (
                  <Chip
                    color="warning"
                    variant="outlined"
                    label={t('plantingPlans:import.summary.open', { count: openCount })}
                  />
                )}
                {errorCount > 0 && (
                  <Chip
                    color="error"
                    label={t('plantingPlans:import.summary.error', { count: errorCount })}
                  />
                )}
                {refreshingPreview && <CircularProgress size={18} />}
              </Stack>

              {preview.first_season_assignment && (
                <Alert severity="info">
                  {t('plantingPlans:import.firstSeasonNotice', {
                    count: preview.first_season_assignment.row_count,
                    season: preview.first_season_assignment.season,
                  })}
                  {preview.first_season_assignment.standing_time_expired_count > 0 && (
                    <>
                      {' '}
                      {t('plantingPlans:import.standingTimeExpiredNotice', {
                        count: preview.first_season_assignment.standing_time_expired_count,
                      })}
                    </>
                  )}
                </Alert>
              )}

              {preview.seasons.length > 0 && (
                <Box>
                  <Typography variant="subtitle2" gutterBottom>
                    {t('plantingPlans:import.seasonsHeading')}
                  </Typography>
                  <List dense disablePadding>
                    {preview.seasons.map(entry => (
                      <ListItem
                        key={entry.key}
                        disableGutters
                        sx={{
                          py: 0.5,
                          borderBottom: '1px solid',
                          borderColor: 'divider',
                          display: 'flex',
                          flexWrap: 'wrap',
                          alignItems: 'center',
                          gap: 1,
                        }}
                      >
                        <Typography variant="body2" sx={{ fontWeight: 600 }}>
                          {entry.label}
                        </Typography>
                        <Typography variant="caption" color="text.secondary">
                          ({formatCalendarDate(entry.start_date)} – {formatCalendarDate(entry.end_date)})
                        </Typography>
                        <Chip
                          size="small"
                          color={entry.exists ? 'default' : 'warning'}
                          variant="outlined"
                          label={entry.exists
                            ? t('plantingPlans:import.seasonExists')
                            : t('plantingPlans:import.seasonNew')}
                        />
                        <Typography
                          variant="caption"
                          color="text.secondary"
                          sx={{
                            flexBasis: { xs: '100%', sm: 'auto' },
                            ml: { sm: 'auto' },
                            minWidth: 0,
                          }}
                        >
                          {entry.history_count > 0 ? (
                            <Trans
                              t={t}
                              i18nKey="plantingPlans:import.seasonRowCountsWithHistory"
                              values={{
                                create: entry.create_count,
                                history: entry.history_count,
                                duplicate: entry.duplicate_count,
                                error: entry.error_count - entry.open_assignment_count,
                              }}
                              components={{
                                history: (
                                  <SeasonHistoryTerm tooltip={t('plantingPlans:import.seasonRowHistoryTooltip')} />
                                ),
                              }}
                            />
                          ) : (
                            t('plantingPlans:import.seasonRowCounts', {
                              create: entry.create_count,
                              duplicate: entry.duplicate_count,
                              error: entry.error_count - entry.open_assignment_count,
                            })
                          )}
                          {entry.open_assignment_count > 0 && (
                            <>
                              {' · '}
                              {t('plantingPlans:import.summary.open', { count: entry.open_assignment_count })}
                            </>
                          )}
                        </Typography>
                      </ListItem>
                    ))}
                  </List>
                </Box>
              )}

              {needsSeasonConfirmation && (
                <Alert severity="warning">
                  <Typography variant="subtitle2" gutterBottom>
                    {t('plantingPlans:import.missingSeasonsTitle', {
                      count: preview.missing_seasons.length,
                    })}
                  </Typography>
                  <Typography variant="body2" gutterBottom>
                    {t('plantingPlans:import.missingSeasonsList', {
                      seasons: preview.missing_seasons.map(s => `${s.label} (${formatCalendarDate(s.start_date)} – ${formatCalendarDate(s.end_date)})`).join(', '),
                    })}
                  </Typography>
                  <FormControl error={Boolean(seasonsError)}>
                    <FormControlLabel
                      control={(
                        <Checkbox
                          checked={confirmSeasons}
                          onChange={(e) => setConfirmSeasons(e.target.checked)}
                          slotProps={{ input: {
                            ref: fields.inputRefFor('confirmSeasons'),
                            'aria-invalid': Boolean(seasonsError),
                            'aria-describedby': seasonsError ? seasonsErrorId : undefined,
                          } }}
                        />
                      )}
                      label={t('plantingPlans:import.confirmCreateSeasons')}
                    />
                    {seasonsError && <FormHelperText id={seasonsErrorId}>{seasonsError}</FormHelperText>}
                  </FormControl>
                </Alert>
              )}

              {allUnresolved.length > 0 && (
                <Box>
                  <Typography variant="subtitle2" gutterBottom>
                    {t('plantingPlans:import.resolution.heading')}
                  </Typography>
                  <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                    {t('plantingPlans:import.resolution.subtitle')}
                  </Typography>
                  {allUnresolved.map(refItem => {
                    const group = refItem.entity_type === 'crop' ? resolutions.crops : resolutions.beds;
                    const chosen = group?.[refItem.source_key];
                    const value = chosen === undefined ? '' : String(chosen);
                    return (
                      <ReferenceResolverRow
                        key={refItem.source_key}
                        refItem={refItem}
                        value={value}
                        disabled={refreshingPreview}
                        onChange={(next) => void handleResolutionChange(refItem.entity_type, refItem.source_key, next)}
                        t={t}
                      />
                    );
                  })}
                </Box>
              )}

              {errorItems.length > 0 && (
                <Alert severity={preview.summary.create > 0 ? 'warning' : 'error'}>
                  <Typography variant="body2">
                    {preview.summary.create > 0
                      ? t('plantingPlans:import.partialImportNotice', {
                        valid: t('plantingPlans:import.partialImportValid', { count: preview.summary.create }),
                        skipped: t('plantingPlans:import.partialImportSkipped', { count: errorCount }),
                      })
                      : t('plantingPlans:import.noValidRowsNotice')}
                    {preview.summary.create > 0 && openCount > 0 && (
                      <> {t('plantingPlans:import.partialImportOpen', { count: openCount })}</>
                    )}
                  </Typography>
                  <Disclosure
                    label={t('plantingPlans:import.showErrors', { count: errorItems.length })}
                  >
                    <List dense disablePadding>
                      {errorItems.slice(0, 50).map(item => (
                        <ListItem key={item.index} disableGutters sx={{ py: 0.25 }}>
                          <ListItemText
                            primary={formatItemTitle(item, parsed.format, t)}
                            secondary={item.errors
                              .filter(err => !ASSIGNMENT_ISSUE_CODES.has(err.code))
                              .map(err => formatIssueMessage(t, err, measurements))
                              .join(' · ')}
                            slotProps={{
                              primary: { variant: 'body2', sx: { fontWeight: 500 } },
                              secondary: { variant: 'caption', color: 'error.main' },
                            }}
                          />
                        </ListItem>
                      ))}
                    </List>
                  </Disclosure>
                </Alert>
              )}

              {warningItems.length > 0 && (
                <Disclosure
                  label={t('plantingPlans:import.showWarnings', { count: warningItems.length })}
                >
                  <List dense disablePadding>
                    {warningItems.slice(0, 50).map(item => (
                      <ListItem key={item.index} disableGutters sx={{ py: 0.25 }}>
                        <ListItemText
                          primary={formatItemTitle(item, parsed.format, t)}
                          secondary={item.warnings.map(w => formatIssueMessage(t, w, measurements)).join(' · ')}
                          slotProps={{
                            primary: { variant: 'body2', sx: { fontWeight: 500 } },
                            secondary: { variant: 'caption' },
                          }}
                        />
                      </ListItem>
                    ))}
                  </List>
                </Disclosure>
              )}
            </>
          )}
        </Stack>
      </DialogContent>
      <ImportDialogActions
        cancelLabel={t('common:actions.cancel')}
        cancelDisabled={stage === 'preparing' || stage === 'applying'}
        onCancel={handleClose}
        primaryAction={stage === 'preview' ? {
          label: t('plantingPlans:import.confirmImport', { count: preview?.summary.create ?? 0 }),
          disabled: !canConfirmImport,
          onClick: () => { void handleApply(); },
        } : null}
      />
    </Dialog>
  );
}
