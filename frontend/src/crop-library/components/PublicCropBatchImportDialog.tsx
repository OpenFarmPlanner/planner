import { useEffect, useId, useRef, useState } from 'react';
import {
  Alert, Box, Button, Checkbox, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  FormControlLabel, MenuItem, Select, Stack, Typography,
} from '@mui/material';
import { alpha } from '@mui/material/styles';
import { publicCropAPI } from '../../api/api';
import { extractApiErrorCode } from '../../api/errors';
import type {
  PublicCrop, PublicCropBatchImportRequest, PublicCropBatchImportResult,
  PublicCropSelectionImportResult,
} from '../../api/types';
import { BatchImportCropGroup } from './BatchImportCropGroup';
import { BatchImportEntryRow } from './BatchImportEntryRow';
import { BatchImportUpdateAction } from './BatchImportUpdateAction';
import { BATCH_ACTIONS, batchActionLabelKey } from './batchImportLabels';
import { ExistingCropLinkDialog } from '../../crops/ExistingCropLinkDialog';
import { useTranslation } from '../../i18n';
import { formatLocalizedNumber, resolveLocaleFromLanguage } from '../../utils/numberLocalization';
import {
  BatchImportLimitError, batchImportSection, buildBatchImportPlan, loadBatchImportPreview, MAX_BATCH_ENTRIES,
  MAX_GROUP_VARIETIES, needsOwnReview, toBatchImportComparedFields, withoutValueSelection, withReview, withRowAction,
  withValueSelection,
  type BatchImportAction, type BatchImportChoice, type BatchImportPreview, type BatchImportRow, type BatchImportSection,
} from '../batchImport';
import { getPublicCropTitle } from '../publicCropDisplay';
import { useMeasurements } from '../../hooks/useMeasurements';

const SECTIONS: readonly BatchImportSection[] = ['needsDecision', 'ready', 'alreadyLinked'];
type FocusRequest = { id: number; prefer: 'link' | 'select'; from: HTMLElement | null };

type EntryResult = PublicCropSelectionImportResult['entries'][number]['operation'] | 'skipped' | 'excluded';
type ImportError = 'project' | 'preview' | 'limit' | 'request' | 'receipt' | 'cropLimit';

export function PublicCropBatchImportDialog({ open, projectId, initialParents, onClose, onComplete, onRequestStarted }: {
  open: boolean;
  projectId: number;
  initialParents: PublicCrop[];
  onClose: (state: 'cancelled' | 'finished' | 'pending') => void;
  onComplete: (result: PublicCropBatchImportResult) => Promise<void>;
  onRequestStarted: () => void;
}) {
  const { t, i18n } = useTranslation(['crops', 'common']);
  const language = i18n.resolvedLanguage ?? i18n.language;
  const titleId = useId();
  const [parents, setParents] = useState(initialParents);
  const [includeVarieties, setIncludeVarieties] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [preview, setPreview] = useState<BatchImportPreview | null>(null);
  const [checkingCount, setCheckingCount] = useState(0);
  const [choices, setChoices] = useState<Map<number, BatchImportChoice>>(() => new Map());
  const [defaultAction, setDefaultAction] = useState<BatchImportAction>('link');
  const [comparison, setComparison] = useState<{ row: BatchImportRow; kind: 'review' | 'values' } | null>(null);
  // Which crops show their varieties; absent means collapsed.
  const [expanded, setExpanded] = useState<ReadonlyMap<number, boolean>>(() => new Map());
  const focusRequest = useRef<FocusRequest | null>(null);
  const [error, setError] = useState<ImportError | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const updatedRowId = useRef<number | null>(null);
  const rowRefs = useRef(new Map<number, HTMLElement>());
  const [applying, setApplying] = useState(false);
  const measurements = useMeasurements();
  const [requestStarted, setRequestStarted] = useState(false);
  const [resultOpen, setResultOpen] = useState(false);
  const [results, setResults] = useState<Map<number, EntryResult>>(() => new Map());
  const [failedParents, setFailedParents] = useState<PublicCrop[]>([]);
  // Entries on a merged or replaced crop species fail again on a retry (#2762).
  const [retiredParents, setRetiredParents] = useState<PublicCrop[]>([]);
  const applyInFlight = useRef(false);
  const pendingRequest = useRef<PublicCropBatchImportRequest | null>(null);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const checkProject = () => {
      if (cancelled || Number(localStorage.getItem('activeProjectId')) !== projectId) {
        throw new Error('Batch preview no longer belongs to the active project');
      }
    };
    void loadBatchImportPreview(parents, includeVarieties, checkProject, setCheckingCount, measurements, language)
      .then(data => { if (!cancelled) { setPreview(data); setRefreshing(false); } })
      .catch(failure => {
        if (cancelled) return;
        setRefreshing(false);
        setError(Number(localStorage.getItem('activeProjectId')) !== projectId ? 'project'
          : failure instanceof BatchImportLimitError ? 'limit' : 'preview');
      });
    return () => { cancelled = true; };
  }, [attempt, includeVarieties, language, measurements, parents, projectId]);

  const title = (crop: PublicCrop) => getPublicCropTitle(crop, i18n.resolvedLanguage ?? i18n.language, t('library.translation.missingName'));
  const plan = preview && buildBatchImportPlan(preview, choices, defaultAction);
  const totalVarieties = preview?.groups.reduce((total, group) => total + group.length - 1, 0) ?? 0;
  const appliedCount = [...results.values()].filter(value => value === 'created' || value === 'copied').length;
  const linkedCount = [...results.values()].filter(value => value === 'linked').length;
  const skippedCount = [...results.values()].filter(value => value === 'unchanged' || value === 'skipped').length;
  const excludedCount = [...results.values()].filter(value => value === 'excluded').length;

  const ensureActiveProject = () => {
    if (Number(localStorage.getItem('activeProjectId')) === projectId) return true;
    setError('project');
    return false;
  };

  // Reload the row statuses in place: selection, choices and "Sorten einbeziehen" stay untouched.
  const refreshAfterUpdate = (rowId: number) => {
    updatedRowId.current = rowId;
    setRefreshing(true);
    setAttempt(value => value + 1);
  };

  useEffect(() => {
    if (updatedRowId.current === null || refreshing) return;
    rowRefs.current.get(updatedRowId.current)?.focus();
    updatedRowId.current = null;
  }, [refreshing, preview]);

  // A variety that needs its own decision is never hidden; once opened, the crop stays as the user leaves it.
  const unseen = plan?.rows.filter(group => !expanded.has(group[0].crop.id) && group.slice(1).some(needsOwnReview)) ?? [];
  if (unseen.length) setExpanded(new Map([...expanded, ...unseen.map(group => [group[0].crop.id, true] as const)]));

  // A row that moved to another group, or returns from a dialog, is a new element: focus follows it.
  const attachRow = (id: number) => (element: HTMLDivElement | null) => {
    if (!element) {
      rowRefs.current.delete(id);
      return;
    }
    rowRefs.current.set(id, element);
    const request = focusRequest.current;
    if (request?.id !== id || element === request.from) return;
    focusRequest.current = null;
    const link = element.querySelector<HTMLElement>('[data-row-link]');
    const select = element.querySelector<HTMLElement>('[role="combobox"]');
    ((request.prefer === 'link' ? link ?? select : select ?? link) ?? element).focus();
  };

  useEffect(() => {
    const request = focusRequest.current;
    const row = request?.from && rowRefs.current.get(request.id);
    if (!request || !row || row !== request.from) return;
    focusRequest.current = null;
    // Choosing an action can replace the selection with "Prüfen"; keep the focus in the row.
    if (!row.querySelector('[role="combobox"]')) row.querySelector<HTMLElement>('[data-row-link]')?.focus();
  });

  const resetPreview = () => {
    setPreview(null);
    setError(null);
    setCheckingCount(0);
  };

  const apply = async () => {
    if (applyInFlight.current || !plan || (!plan.ready && !pendingRequest.current)) return;
    if (Number(localStorage.getItem('activeProjectId')) !== projectId) {
      setError('project');
      return;
    }
    const { groups, skipped, rows } = plan;
    applyInFlight.current = true;
    setApplying(true);
    setError(null);
    try {
      let result: PublicCropBatchImportResult = { groups: [] };
      if (groups.length) {
        pendingRequest.current ??= { expected_project_id: projectId, request_id: crypto.randomUUID(), groups };
        setRequestStarted(true);
        onRequestStarted();
        result = (await publicCropAPI.importBatch(pendingRequest.current)).data;
      }
      if (!mounted.current) return;
      pendingRequest.current = null;
      setRequestStarted(false);
      setResults(current => {
        const updated = new Map(current);
        skipped.forEach(id => updated.set(id, 'skipped'));
        for (const row of rows.flat()) {
          if (row.status === 'needsReview') updated.set(row.crop.id, 'excluded');
        }
        for (const group of result.groups) {
          if ('entries' in group) for (const entry of group.entries) updated.set(entry.public_crop_id, entry.operation);
        }
        return updated;
      });
      const failedCodes = new Map(result.groups.flatMap(group => 'error_code' in group ? [[group.parent_id, group.error_code] as const] : []));
      setFailedParents(parents.filter(parent => failedCodes.has(parent.id) && failedCodes.get(parent.id) !== 'crop_species_retired'));
      setRetiredParents(parents.filter(parent => failedCodes.get(parent.id) === 'crop_species_retired'));
      setResultOpen(true);
      if (Number(localStorage.getItem('activeProjectId')) === projectId && result.groups.length) {
        // The server has confirmed the result. Refresh failures cannot repeat the import.
        void onComplete(result).catch(failure => console.error('Error refreshing the crop library:', failure));
      }
    } catch (failure) {
      if (!mounted.current) return;
      const code = extractApiErrorCode(failure);
      setError(code === 'public_crop_import_project_changed' ? 'project'
        : code === 'public_crop_batch_import_limit' ? 'limit'
          : code === 'project_crop_limit_reached' ? 'cropLimit'
            : code === 'crop_import_operation_unavailable' ? 'receipt' : 'request');
    } finally {
      applyInFlight.current = false;
      if (mounted.current) setApplying(false);
    }
  };

  const retryFailed = () => {
    resetPreview();
    setChoices(current => new Map([...current].map(([id, value]) => [id, { ...value, reviewAgain: true }])));
    setParents(failedParents);
    setResultOpen(false);
  };

  const updateChoice = (id: number, update: (choice: BatchImportChoice | undefined) => BatchImportChoice | null) => {
    setChoices(current => {
      const next = new Map(current);
      const choice = update(current.get(id));
      if (choice) next.set(id, choice); else next.delete(id);
      return next;
    });
  };

  const openComparison = (row: BatchImportRow, kind: 'review' | 'values') => {
    focusRequest.current = { id: row.crop.id, prefer: 'link', from: null };
    const group = plan?.rows.find(rows => rows.slice(1).some(item => item.crop.id === row.crop.id));
    if (group) setExpanded(current => new Map(current).set(group[0].crop.id, true));
    setComparison({ row, kind });
  };

  if (comparison && preview) {
    const { row, kind } = comparison;
    const id = row.crop.id;
    const candidateFor = (targetId: number | undefined) => row.candidates.find(candidate => candidate.id === targetId);
    return <ExistingCropLinkDialog key={id} publicCrop={row.crop}
      candidates={row.candidates} allowSharing={false}
      batchReview={kind === 'values' ? {
        decision: row.decision,
        valuesOnly: {
          onApply: ({ changes, target, publicVersion, libraryFields }) => {
            const fields = toBatchImportComparedFields(changes, candidateFor(target.id));
            updateChoice(id, choice => withValueSelection(
              choice, { target, publicVersion, fields, libraryFields }, row.action === 'copy' ? 'copy' : 'link', preview.id,
            ));
            setComparison(null);
          },
          onReset: () => {
            updateChoice(id, choice => (choice ? withoutValueSelection(choice) : null));
            setComparison(null);
          },
        },
      } : {
        decision: row.reviewDecision,
        reviewReason: row.reviewReason,
        onSkip: () => {
          updateChoice(id, choice => withRowAction(choice, row, 'skip', preview.id));
          setComparison(null);
        },
      }}
      onClose={() => setComparison(null)} onLinked={() => undefined}
      onDecision={(decision, _acceptedTerms, changes) => {
        const fields = toBatchImportComparedFields(changes ?? [], candidateFor(decision.target_id));
        updateChoice(id, () => withReview(decision, fields, preview.id));
        setComparison(null);
      }} />;
  }

  const changeAction = (row: BatchImportRow, action: BatchImportAction) => {
    if (!preview) return;
    focusRequest.current = { id: row.crop.id, prefer: 'select', from: rowRefs.current.get(row.crop.id) ?? null };
    updateChoice(row.crop.id, choice => withRowAction(choice, row, action, preview.id));
  };

  const renderRow = (row: BatchImportRow, isVariety: boolean) => {
    const name = title(row.crop);
    return <BatchImportEntryRow row={row} name={name} label={isVariety ? row.crop.variety ?? name : name}
      isVariety={isVariety} disabled={refreshing} rowRef={attachRow(row.crop.id)}
      onActionChange={action => changeAction(row, action)}
      onReview={() => openComparison(row, 'review')} onSelectValues={() => openComparison(row, 'values')}
      updateAction={row.status === 'linkedUpdate' && !row.parentBlocked && row.crop.project_import_status
        ? <BatchImportUpdateAction
          cropId={row.crop.project_import_status.crop_id} cropName={row.crop.project_import_status.crop_name}
          displayName={name} ensureActiveProject={ensureActiveProject} disabled={refreshing}
          onUpdated={() => refreshAfterUpdate(row.crop.id)} />
        : undefined} />;
  };

  const showPlan = Boolean(preview && plan && !applying && !requestStarted);
  const leftOutNote = () => {
    const open = plan?.rows.filter(group => batchImportSection(group) === 'needsDecision') ?? [];
    const crops = open.filter(group => group[0].status === 'needsReview').map(group => group[0]);
    const varieties = open.reduce((total, group) => total + group.slice(1).filter(row => row.status === 'needsReview').length, 0);
    if (!crops.length) return varieties ? t('library.batchImport.leftOut.varieties', { count: varieties }) : '';
    if (crops.length === 1) {
      const name = title(crops[0].crop);
      return varieties
        ? t('library.batchImport.leftOut.nameAndVarieties', { name, count: varieties })
        : t('library.batchImport.leftOut.name', { name });
    }
    return varieties
      ? t('library.batchImport.leftOut.cropsAndVarieties', {
        crops: t('library.batchImport.cropCount', { count: crops.length }),
        varieties: t('hierarchy.varietyCount', { count: varieties }),
      })
      : t('library.batchImport.leftOut.crops', { count: crops.length });
  };
  const note = showPlan && !resultOpen ? leftOutNote() : '';

  const close = () => onClose(requestStarted && error === 'request' ? 'pending'
    : resultOpen || results.size > 0 || requestStarted ? 'finished' : 'cancelled');
  return <Dialog open={open} fullWidth maxWidth="sm" onClose={applying ? undefined : close} aria-labelledby={titleId}>
    <DialogTitle id={titleId}>{t(resultOpen ? 'library.batchImport.results' : 'library.batchImport.confirmTitle', { count: parents.length })}</DialogTitle>
    <DialogContent dividers>
      <Stack spacing={1}>
        {resultOpen ? <>
          <Box role="status">
            <Stack component="ul" spacing={0.5} sx={{ m: 0, pl: 2.5 }}>
              <Typography component="li">{t('library.batchImport.importedCount', { count: appliedCount })}</Typography>
              <Typography component="li">{t('library.batchImport.linkedCount', { count: linkedCount })}</Typography>
              <Typography component="li">{t('library.batchImport.skippedCount', { count: skippedCount })}</Typography>
              {excludedCount > 0 && <Typography component="li">{t('library.batchImport.excludedCount', { count: excludedCount })}</Typography>}
              <Typography component="li">{t('library.batchImport.failedCount', { count: failedParents.length + retiredParents.length })}</Typography>
            </Stack>
          </Box>
          {failedParents.length > 0 && <Alert severity="warning" sx={{ overflowWrap: 'anywhere' }}>
            {t('library.batchImport.failedGroups', { names: failedParents.map(title).join(', ') })}
          </Alert>}
          {retiredParents.map(parent => <Alert key={parent.id} severity="warning" sx={{ overflowWrap: 'anywhere' }}>
            {t('library.importSpeciesRetired', { name: title(parent) })}
          </Alert>)}
        </> : <>
          <Stack direction="row" useFlexGap sx={{
            alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', columnGap: 2, rowGap: 1,
            pb: 1, borderBottom: '1px solid', borderColor: 'divider',
          }}>
            <FormControlLabel
              label={includeVarieties && preview && !requestStarted
                ? t('library.batchImport.includeVarietiesCount', { count: totalVarieties })
                : t('library.batchImport.includeVarieties')}
              control={<Checkbox checked={includeVarieties} disabled={applying || requestStarted} onChange={(_, checked) => {
                resetPreview(); setIncludeVarieties(checked);
              }} />} />
            {showPlan && <Stack direction="row" spacing={1} sx={{ alignItems: 'center', minWidth: 0, maxWidth: '100%' }}>
              <Typography variant="body2">{t('library.batchImport.forAll')}</Typography>
              <Select size="small" value={defaultAction}
                SelectDisplayProps={{ 'aria-label': t('library.batchImport.forAllNamed') }}
                onChange={event => setDefaultAction(event.target.value as BatchImportAction)}
                sx={{ minWidth: 0 }}>
                {BATCH_ACTIONS.map(action => <MenuItem key={action} value={action}>{t(batchActionLabelKey(action))}</MenuItem>)}
              </Select>
            </Stack>}
          </Stack>
          {!preview && !error && <Stack role="status" direction="row" spacing={1} sx={{ alignItems: 'center' }}>
            <CircularProgress size={20} /><Typography>{t('library.batchImport.checking', { count: checkingCount })}</Typography>
          </Stack>}
          {applying && <Stack role="status" direction="row" spacing={1} sx={{ alignItems: 'center' }}>
            <CircularProgress size={20} /><Typography>{t('library.importing')}</Typography>
          </Stack>}
          {showPlan && preview && plan && <>
            {preview.unavailable.length > 0 && <Alert severity="warning">
              {t('library.batchImport.unavailable', { names: preview.unavailable.map(title).join(', ') })}
            </Alert>}
            {SECTIONS.map(section => {
              const groups = plan.rows.filter(group => batchImportSection(group) === section);
              if (!groups.length) return null;
              const count = section === 'ready'
                ? groups.filter(group => group.some(row => row.status === 'ready')).length
                : groups.length;
              return <Box key={section} component="section" aria-labelledby={`${titleId}-${section}`} sx={section === 'needsDecision' ? {
                bgcolor: theme => alpha(theme.palette.warning.main, 0.12), borderRadius: 1, px: 1, pt: 0.5,
              } : undefined}>
                <Typography id={`${titleId}-${section}`} component="h3" variant="subtitle2">
                  {t(`library.batchImport.section.${section}`, { count })}
                </Typography>
                <Box component="ul" role="list" sx={{ m: 0, p: 0, listStyle: 'none' }}>
                  {groups.map(group => {
                    const parentId = group[0].crop.id;
                    const open = expanded.get(parentId) ?? false;
                    return <BatchImportCropGroup key={parentId} rows={group} expanded={open} defaultAction={defaultAction}
                      onToggle={() => setExpanded(current => new Map(current).set(parentId, !open))}
                      renderRow={renderRow} />;
                  })}
                </Box>
              </Box>;
            })}
          </>}
          {error && <Alert severity="error">{t(error === 'project' ? 'library.importProjectChanged'
            : error === 'cropLimit' ? 'common:errors.cropLimitReached' : `library.batchImport.errors.${error}`, error === 'limit' ? {
              max: formatLocalizedNumber(
                MAX_BATCH_ENTRIES,
                resolveLocaleFromLanguage(i18n.resolvedLanguage ?? i18n.language),
                { maximumFractionDigits: 0 },
              ),
              maxVarieties: formatLocalizedNumber(
                MAX_GROUP_VARIETIES,
                resolveLocaleFromLanguage(i18n.resolvedLanguage ?? i18n.language),
                { maximumFractionDigits: 0 },
              ),
            } : undefined)}</Alert>}
        </>}
      </Stack>
    </DialogContent>
    <DialogActions sx={{ flexWrap: 'wrap', rowGap: 1 }}>
      {note && <Typography variant="body2" color="text.secondary" sx={{
        flex: { xs: '1 1 100%', sm: '1 1 auto' }, minWidth: 0, mr: { sm: 1 }, overflowWrap: 'anywhere',
      }}>{note}</Typography>}
      <Button disabled={applying} onClick={close}>{t(resultOpen || requestStarted ? 'common:actions.close' : 'common:actions.cancel')}</Button>
      {resultOpen ? (failedParents.length > 0 && <Button variant="contained" onClick={retryFailed}>{t('library.batchImport.retryFailed')}</Button>)
        : error === 'preview' ? <Button variant="contained" onClick={() => { resetPreview(); setAttempt(value => value + 1); }}>
          {t('common:runtime.retryAction')}
        </Button> : error === 'request' ? <Button variant="contained" onClick={() => void apply()}>{t('common:runtime.retryAction')}</Button>
          : <Button variant="contained" disabled={applying || refreshing || !plan?.ready || Boolean(error)} onClick={() => void apply()}>
            <span>{plan?.ready
              ? t('library.batchImport.importEntries', { count: plan.ready })
              : t('library.batchImport.import')}</span>
          </Button>}
    </DialogActions>
  </Dialog>;
}
