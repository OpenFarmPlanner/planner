import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Alert, Button, Checkbox, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, FormHelperText, Stack, Typography } from '@mui/material';
import { publicCropAPI } from '../../api/api';
import { createNameCollator } from '../../components/hierarchy/utils/hierarchyUtils';
import type { PublicCrop, PublicCropImportDecision, PublicCropSelectionImportResult } from '../../api/types';
import { dataCeilingMessage, extractApiErrorCode } from '../../api/errors';
import { useSubmitFieldErrors } from '../../hooks/useSubmitFieldErrors';
import { useTranslation } from '../../i18n';
import { ExistingCropLinkDialog, type CropLinkCandidate } from '../../crops/ExistingCropLinkDialog';
import { getPublicCropTitle } from '../publicCropDisplay';
import { loadVarietyImportPreviews } from '../importVarietyPreviews';

const MAX_SELECTED_VARIETIES = 500;

type Comparison = { entry: PublicCrop; candidates: CropLinkCandidate[]; remaining: PublicCrop[]; decisions: PublicCropImportDecision[]; consent: boolean; previews: Map<number, CropLinkCandidate[]> };

export function PublicCropVarietyImportDialog({ parent, onClose, onComplete, onWithoutVarieties, termsAlreadyAccepted = false }: {
  parent: PublicCrop;
  onClose: () => void;
  onComplete: (result: PublicCropSelectionImportResult) => Promise<void>;
  onWithoutVarieties: (parent: PublicCrop) => void;
  termsAlreadyAccepted?: boolean;
}) {
  const { t, i18n } = useTranslation(['crops', 'common']);
  const language = i18n.resolvedLanguage ?? i18n.language;
  const [projectId] = useState(() => Number(localStorage.getItem('activeProjectId')));
  const [entries, setEntries] = useState<PublicCrop[] | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [progress, setProgress] = useState(0);
  const inFlight = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const emptyCallback = useRef(onWithoutVarieties);
  useEffect(() => { emptyCallback.current = onWithoutVarieties; }, [onWithoutVarieties]);
  useEffect(() => {
    let cancelled = false;
    if (!parent.crop_species) return;
    publicCropAPI.listAll({ crop_species: parent.crop_species }).then(({ results }) => {
      if (cancelled) return;
      const collator = createNameCollator(language);
      const varieties = results.filter(entry => Boolean(entry.variety?.trim()))
        .sort((a, b) => collator.compare(a.variety ?? '', b.variety ?? ''));
      const currentParent = results.find(entry => entry.id === parent.id) ?? parent;
      if (!varieties.length) {
        emptyCallback.current(currentParent);
        return;
      }
      // Use the fresh parent snapshot as well as every variety, independent of browser filters.
      setEntries([currentParent, ...varieties]);
      setSelected(new Set(varieties.filter(entry => !entry.project_import_status).map(entry => entry.id)));
    }).catch(() => { if (!cancelled) setError(t('library.loadError')); });
    return () => { cancelled = true; };
  }, [language, parent, t]);
  const eligible = entries?.slice(1).filter(entry => !entry.project_import_status) ?? [];
  const parentLinked = Boolean(entries?.[0].project_import_status);
  const overLimit = selected.size > MAX_SELECTED_VARIETIES;
  // Comparisons are looked up ahead of the submit, so the note about them only shows when one follows.
  const [knownPreviews, setKnownPreviews] = useState<Map<number, CropLinkCandidate[]> | null>(null);
  const pendingPreviews = useRef<Promise<Map<number, CropLinkCandidate[]> | null> | null>(null);
  useEffect(() => {
    // Above the import limit nothing is requested before the user narrows the selection and submits.
    if (!entries || entries.filter(entry => !entry.project_import_status).length > MAX_SELECTED_VARIETIES + 1) return;
    pendingPreviews.current = loadVarietyImportPreviews(entries, () => {
      if (!mounted.current || Number(localStorage.getItem('activeProjectId')) !== projectId) {
        throw new Error('Import selection closed');
      }
    }, () => undefined).then(previews => {
      if (mounted.current) setKnownPreviews(previews);
      return previews;
    }).catch(() => null); // The submit loads them again and reports the failure.
  }, [entries, projectId]);
  const comparisonFollows = entries?.some((entry, index) => (index === 0 || selected.has(entry.id))
    && Boolean(knownPreviews?.get(entry.id)?.length)) ?? false;
  // With a linked parent, at least one variety has to be imported.
  const fields = useSubmitFieldErrors({
    selection: overLimit
      ? t('library.varietyImport.selectionLimit', { limit: MAX_SELECTED_VARIETIES })
      : parentLinked && !selected.size ? t('library.varietyImport.selectionRequired') : '',
  });
  const selectionError = fields.messageFor('selection');
  const errorId = useId();
  const describeError = (failure: unknown) => {
    const code = extractApiErrorCode(failure);
    if (code === 'public_crop_variety_import_limit') {
      return t('library.varietyImport.selectionLimit', { limit: MAX_SELECTED_VARIETIES });
    }
    if (code === 'crop_species_retired') {
      return t('library.importSpeciesRetired', {
        name: getPublicCropTitle(parent, i18n.resolvedLanguage ?? i18n.language, t('library.translation.missingName')),
      });
    }
    return dataCeilingMessage(failure, t) ?? t(code === 'public_crop_import_project_changed' ? 'library.importProjectChanged'
      : code === 'crop_name_conflict' ? 'form.cropNameConflict'
        : 'library.varietyImport.failed');
  };
  const checkProject = () => {
    if (!mounted.current) throw new Error('Import selection closed');
    if (Number(localStorage.getItem('activeProjectId')) !== projectId || !Number.isInteger(projectId) || projectId <= 0) {
      throw new Error('Active project changed');
    }
  };
  const advance = async (remaining: PublicCrop[], decisions: PublicCropImportDecision[], consent: boolean,
    previews: Map<number, CropLinkCandidate[]>): Promise<void> => {
    checkProject();
    for (let index = 0; index < remaining.length; index += 1) {
      const entry = remaining[index];
      setProgress(decisions.length + 1);
      const candidates = previews.get(entry.id) ?? [];
      if (candidates.length) {
        setComparison({ entry, candidates, remaining: remaining.slice(index + 1), decisions, consent, previews });
        return;
      }
      decisions = [...decisions, { public_crop_id: entry.id, base_version: entry.version, link_to_library: true }];
    }
    checkProject();
    const result = await publicCropAPI.importSelection(parent.id, {
      expected_project_id: projectId, decisions, accepted_public_library_terms: consent,
    });
    // The commit succeeded. A later refresh failure must not invite another import.
    setComparison(null);
    try { await onComplete(result.data); }
    catch (failure) { console.error('Error refreshing completed variety import:', failure); }
    finally { if (mounted.current) onClose(); }
  };
  const run = async (remaining: PublicCrop[], decisions: PublicCropImportDecision[] = [], consent = false,
    preparedPreviews?: Map<number, CropLinkCandidate[]>) => {
    if (inFlight.current || selected.size > MAX_SELECTED_VARIETIES) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    setProgress(1);
    // Used by one submit only, so a retry after a failure compares with the current project.
    const pending = pendingPreviews.current;
    pendingPreviews.current = null;
    try {
      const previews = preparedPreviews ?? await pending ?? await loadVarietyImportPreviews(remaining, checkProject, setProgress);
      await advance(remaining, decisions, consent, previews);
    }
    catch (failure) {
      if (!mounted.current) return;
      setComparison(null);
      setError(Number(localStorage.getItem('activeProjectId')) !== projectId
        ? t('library.importProjectChanged') : describeError(failure));
    } finally { inFlight.current = false; if (mounted.current) setBusy(false); }
  };
  if (comparison) return <ExistingCropLinkDialog key={comparison.entry.id}
    publicCrop={comparison.entry} candidates={comparison.candidates}
    termsAlreadyAccepted={termsAlreadyAccepted || comparison.consent} onClose={onClose} onLinked={() => undefined}
    decisionProgress={t('library.varietyImport.reviewProgress', { current: comparison.decisions.length + 1, total: 1 + selected.size })}
    onDecision={(decision, consent) => { setComparison(null); void run(comparison.remaining, [...comparison.decisions, decision], comparison.consent || consent, comparison.previews); }} />;
  if (!entries && !error) return null;
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (!entries || inFlight.current || !fields.validate()) return;
    void run(entries.filter((entry, index) => index === 0 || selected.has(entry.id)));
  };
  const formProps = { component: 'form' as const, noValidate: true, onSubmit: submit };
  return <Dialog open fullWidth maxWidth="sm" onClose={busy ? undefined : onClose} aria-labelledby="variety-import-title"
    slotProps={{ paper: formProps }}>
    <DialogTitle id="variety-import-title">{t('library.varietyImport.title')}</DialogTitle>
    <DialogContent dividers>
      <Stack spacing={2}>
        <Typography variant="subtitle2">{getPublicCropTitle(parent, i18n.resolvedLanguage ?? i18n.language, t('library.translation.missingName'))}</Typography>
        <Typography>{t(parentLinked ? 'library.varietyImport.parentLinked' : 'library.varietyImport.parentIncluded')}</Typography>
        {eligible.length > MAX_SELECTED_VARIETIES && !selectionError ? <Alert severity={overLimit ? 'warning' : 'info'}>
          {t('library.varietyImport.selectionLimit', { limit: MAX_SELECTED_VARIETIES })}
        </Alert> : null}
        {entries ? <>
          <FormControlLabel label={t('library.varietyImport.selectAll', { count: eligible.length })}
            control={<Checkbox disabled={busy || !eligible.length} checked={eligible.length > 0 && selected.size === eligible.length}
              indeterminate={selected.size > 0 && selected.size < eligible.length}
              slotProps={{ input: {
                ref: fields.inputRefFor('selection'),
                'aria-invalid': Boolean(selectionError),
                'aria-describedby': selectionError ? errorId : undefined,
              } }}
              onChange={(_, checked) => setSelected(new Set(checked ? eligible.map(entry => entry.id) : []))} />} />
          {selectionError ? <FormHelperText id={errorId} error>{selectionError}</FormHelperText> : null}
          <Stack spacing={0.5}>
            {entries.slice(1).map(entry => <FormControlLabel key={entry.id}
              label={<>{entry.variety}{entry.project_import_status ? ` · ${t('library.linkExisting.alreadyLinked')}` : ''}</>}
              control={<Checkbox disabled={busy || Boolean(entry.project_import_status)} checked={Boolean(entry.project_import_status) || selected.has(entry.id)}
                onChange={(_, checked) => setSelected(current => { const next = new Set(current); if (checked) next.add(entry.id); else next.delete(entry.id); return next; })} />} />)}
          </Stack>
        </> : null}
        {comparisonFollows ? <Typography variant="body2" color="text.secondary">{t('library.varietyImport.comparisonNote')}</Typography> : null}
        {busy ? <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }} role="status"><CircularProgress size={20} /><Typography>{t('library.varietyImport.reviewProgress', { current: progress, total: 1 + selected.size })}</Typography></Stack> : null}
        {error ? <Alert severity="error">{error}</Alert> : null}
      </Stack>
    </DialogContent>
    <DialogActions sx={{ flexWrap: 'wrap', gap: 1 }}>
      <Button disabled={busy} onClick={onClose}>{t('common:actions.cancel')}</Button>
      <Button type="submit" variant="contained" disabled={busy || !entries || (parentLinked && !eligible.length)}>
        {/* The button stays enabled with nothing selected, so it names the action instead of "0". */}
        {t(parentLinked ? (selected.size ? 'library.varietyImport.importVarieties' : 'library.varietyImport.action') : selected.size ? 'library.varietyImport.importWithVarieties' : 'library.varietyImport.importParent', { count: selected.size })}
      </Button>
    </DialogActions>
  </Dialog>;
}
