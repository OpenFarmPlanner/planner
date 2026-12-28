import { memo, useCallback, useEffect, useId, useRef, useState } from 'react';
import { Alert, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, Pagination, Paper, Stack, TextField, Typography } from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import { ConfirmationDialog } from '../../components/feedback/ConfirmationDialog';
import { useTranslation } from '../../i18n';
import { showGlobalSnackbar } from '../../utils/globalSnackbar';
import { resolveLocaleFromLanguage } from '../../utils/numberLocalization';
import { useDecisionFocus } from '../useDecisionFocus';
import { plantHealthAPI } from './api';
import { EntryCard } from './EntryCard';
import { EntryDialog } from './EntryDialog';
import { HostDialog } from './HostDialog';
import type { PlantHealthEntry, PlantHealthHost, PlantHealthRevision, PlantHealthStatus } from './types';

const PAGE_SIZE = 20;
type ReviewTarget = { entry: PlantHealthEntry; action: 'reject' | 'archive' } | { entry: PlantHealthEntry; action: 'archiveHost'; host: PlantHealthHost };
export const PlantHealthCataloguePanel = memo(function PlantHealthCataloguePanel({ onChanged }: {
  /** A save or decision changed what the catalogue counts report. */
  onChanged?: () => void;
}) {
  const { t, i18n } = useTranslation(['crops', 'common']);
  const titleId = useId();
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<PlantHealthStatus | ''>('proposed');
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<PlantHealthEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [writeFailed, setWriteFailed] = useState(false);
  const [editor, setEditor] = useState<{ entry?: PlantHealthEntry; mode: 'create' | 'edit' | 'approve' } | null>(null);
  const [hostEditor, setHostEditor] = useState<{ entry: PlantHealthEntry; host?: PlantHealthHost } | null>(null);
  const [review, setReview] = useState<ReviewTarget | null>(null);
  const [reviewNote, setReviewNote] = useState('');
  const [actionFailed, setActionFailed] = useState(false);
  const [history, setHistory] = useState<PlantHealthRevision[] | null>(null);
  const sequence = useRef(0);
  const lock = useRef(false);
  const loadRef = useRef<(signal?: AbortSignal, background?: boolean) => Promise<void>>(async () => undefined);
  const captureDecisionFocus = useDecisionFocus();
  const restoreEditorFocusRef = useRef<() => void>(() => undefined);
  const language = i18n.resolvedLanguage;
  // A background load keeps the shown rows; only a new query shows the spinner.
  const load = useCallback(async (signal?: AbortSignal, background = false) => {
    const current = ++sequence.current;
    if (!background) setLoading(true);
    setFailed(false);
    try {
      const response = await plantHealthAPI.list({ q: query, status, include_proposed: true, page, page_size: PAGE_SIZE }, signal);
      if (current !== sequence.current || signal?.aborted) return;
      // Decisions can empty the last page: step back instead of showing an empty one.
      if (background && page > 1 && response.data.results.length === 0) { setPage(page - 1); return; }
      setRows(response.data.results); setTotal(response.data.count);
    } catch (error) {
      if (current !== sequence.current || signal?.aborted) return;
      // The server answers 404 for a page the decisions have emptied.
      if (background && page > 1 && (error as { response?: { status?: number } }).response?.status === 404) setPage(page - 1);
      else if (!background) setFailed(true);
      else showGlobalSnackbar({
        message: t('crops:plantHealthCatalogue.loadError'), severity: 'error',
        actionLabel: t('crops:plantHealthCatalogue.retry'), onAction: () => { void loadRef.current(undefined, true); },
      });
    } finally { if (current === sequence.current && !signal?.aborted) setLoading(false); }
  }, [query, status, page, t]);
  useEffect(() => { loadRef.current = load; }, [load]);
  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => { void load(controller.signal); }, 250);
    return () => { window.clearTimeout(timeout); controller.abort(); };
  }, [load, language]);
  /** Shows the saved rows at once, so a decided entry is never offered again, and refreshes behind them. */
  const applyRows = (next: PlantHealthEntry[]) => {
    setRows(next);
    setTotal(previous => previous - (rows.length - next.length));
    if (next.length === 0 && page > 1) { setLoading(true); setPage(page - 1); }
    else void loadRef.current(undefined, true);
  };
  const applyEntry = (entry: PlantHealthEntry) => applyRows(status && entry.status !== status
    ? rows.filter(row => row.id !== entry.id)
    : rows.map(row => row.id === entry.id ? entry : row));
  const showSaved = () => {
    showGlobalSnackbar({ message: t('crops:plantHealthCatalogue.saved'), severity: 'success' });
    onChanged?.();
  };
  const saved = (entry?: PlantHealthEntry) => {
    showSaved();
    if (editor?.mode === 'create' && page !== 1) { setLoading(true); setPage(1); }
    else if (entry) applyEntry(entry);
    else void loadRef.current(undefined, true);
    restoreEditorFocusRef.current();
  };
  const openEditor = (entry: PlantHealthEntry, mode: 'edit' | 'approve') => {
    restoreEditorFocusRef.current = captureDecisionFocus('plant-health', `entry:${entry.id}`);
    setEditor({ entry, mode });
  };
  const startReview = (target: ReviewTarget) => { setReview(target); setReviewNote(''); setActionFailed(false); };
  const applyReview = async () => {
    if (!review || lock.current) return;
    lock.current = true; setBusy(true); setActionFailed(false);
    const restoreFocus = captureDecisionFocus('plant-health', `entry:${review.entry.id}`);
    try {
      if (review.action === 'archiveHost') {
        const hostId = review.host.id;
        await plantHealthAPI.archiveHost(hostId);
        setReview(null); showSaved();
        applyRows(rows.map(row => ({ ...row, hosts: row.hosts.filter(host => host.id !== hostId) })));
      } else {
        const response = await plantHealthAPI.review(review.entry.id, review.action, reviewNote);
        setReview(null); showSaved(); applyEntry(response.data);
      }
    } catch { setActionFailed(true); }
    finally { lock.current = false; setBusy(false); restoreFocus(); }
  };
  const reopen = async (entry: PlantHealthEntry) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setWriteFailed(false);
    const restoreFocus = captureDecisionFocus('plant-health', `entry:${entry.id}`);
    try { const response = await plantHealthAPI.review(entry.id, 'reopen', ''); showSaved(); applyEntry(response.data); }
    catch { setWriteFailed(true); }
    finally { lock.current = false; setBusy(false); restoreFocus(); }
  };
  const showHistory = async (entry: PlantHealthEntry) => {
    if (lock.current) return;
    lock.current = true; setBusy(true);
    try { const response = await plantHealthAPI.history(entry.id); setHistory(response.data); }
    catch { setFailed(true); }
    finally { lock.current = false; setBusy(false); }
  };
  return <Paper component="section" aria-labelledby={titleId} variant="outlined" sx={{ p: { xs: 1.5, sm: 2 }, minWidth: 0 }}
    data-decision-list="plant-health">
    <Stack spacing={2}>
      <Typography component="h2" id={titleId} variant="h5" sx={{ overflowWrap: 'anywhere' }} tabIndex={-1} data-decision-heading>{t('crops:plantHealthCatalogue.title')}</Typography>
      <Typography variant="body2" color="text.secondary">{t('crops:plantHealthCatalogue.intro')}</Typography>
      <Button variant="outlined" startIcon={<AddIcon />} sx={{ alignSelf: 'flex-start' }} disabled={busy}
        onClick={() => { restoreEditorFocusRef.current = () => undefined; setEditor({ mode: 'create' }); }}>{t('crops:plantHealthCatalogue.add')}</Button>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
        <TextField label={t('crops:plantHealthCatalogue.search')} disabled={busy} value={query} size="small" fullWidth
          onChange={event => { setQuery(event.target.value); setPage(1); setLoading(true); }} />
        <TextField select label={t('crops:plantHealthCatalogue.status')} disabled={busy} value={status} size="small" sx={{ minWidth: { sm: 260 }, flexShrink: 0 }}
          onChange={event => { setStatus(event.target.value as PlantHealthStatus | ''); setPage(1); setLoading(true); }}>
          <MenuItem value="">{t('crops:plantHealthCatalogue.allStatuses')}</MenuItem>
          {(['proposed', 'published', 'rejected', 'archived'] as const).map(value => <MenuItem key={value} value={value}>{t(`crops:plantHealthCatalogue.statuses.${value}`)}</MenuItem>)}
        </TextField>
      </Stack>
      {writeFailed ? <Alert severity="error">{t('crops:plantHealthCatalogue.saveError')}</Alert> : null}
      {failed ? <Alert severity="error" action={<Button color="inherit" size="small" onClick={() => { void load(); }}>{t('crops:plantHealthCatalogue.retry')}</Button>}>{t('crops:plantHealthCatalogue.loadError')}</Alert> : null}
      {loading ? <CircularProgress size={24} aria-label={t('common:messages.loading')} /> : failed ? null : rows.length === 0 ?
        <Typography color="text.secondary">{t('crops:plantHealthCatalogue.empty')}</Typography> : rows.map(entry => <EntryCard key={entry.id} entry={entry} disabled={busy}
          onEdit={() => openEditor(entry, 'edit')} onReview={() => openEditor(entry, 'approve')}
          onReject={() => startReview({ entry, action: 'reject' })} onArchive={() => startReview({ entry, action: 'archive' })}
          onReopen={() => { void reopen(entry); }} onHistory={() => { void showHistory(entry); }} onHost={host => setHostEditor({ entry, host })}
          onArchiveHost={host => startReview({ entry, action: 'archiveHost', host })} />)}
      {total > PAGE_SIZE ? <Pagination count={Math.ceil(total / PAGE_SIZE)} page={page} disabled={loading || busy} size="small"
        onChange={(_, value) => { setPage(value); setLoading(true); }} /> : null}
    </Stack>
    {editor ? <EntryDialog {...editor} onClose={() => setEditor(null)} onSaved={saved} /> : null}
    {hostEditor ? <HostDialog {...hostEditor} onClose={() => setHostEditor(null)}
      onSaved={() => { showSaved(); void loadRef.current(undefined, true); }} /> : null}
    <ConfirmationDialog open={Boolean(review)} title={t(`crops:plantHealthCatalogue.${review?.action ?? 'archive'}`)}
      titleSx={{ overflowWrap: 'anywhere' }}
      actionsSx={{ flexWrap: 'wrap', gap: 1, '& > button': { m: 0, maxWidth: '100%', overflowWrap: 'anywhere' } }}
      messageTypographyProps={{ component: 'div' }}
      message={<Stack spacing={1.5}>
        {actionFailed ? <Alert severity="error">{t('crops:plantHealthCatalogue.saveError')}</Alert> : null}
        <Typography component="span" sx={{ overflowWrap: 'anywhere' }}>{t(`crops:plantHealthCatalogue.${review?.action === 'archiveHost' ? 'confirmArchiveHost' : review?.action === 'reject' ? 'confirmReject' : 'confirmArchive'}`, {
          name: review?.entry.display_name ?? '', entry: review?.entry.display_name ?? '',
          host: review?.action === 'archiveHost' ? [review.host.species_name, review.host.variety_name].filter(Boolean).join(' · ') : '',
        })}</Typography>
        {review?.action !== 'archiveHost' ? <TextField label={t('crops:plantHealthCatalogue.reviewNote')} value={reviewNote} multiline minRows={2} fullWidth disabled={busy}
          onChange={event => setReviewNote(event.target.value)} slotProps={{ htmlInput: { maxLength: 2000 } }} /> : null}
      </Stack>} cancelLabel={t('common:actions.cancel')} confirmLabel={t(`crops:plantHealthCatalogue.${review?.action ?? 'archive'}`)}
      onCancel={() => { if (!busy) setReview(null); }} onConfirm={() => { void applyReview(); }}
      confirmButtonProps={{ disabled: busy }} cancelButtonProps={{ disabled: busy }} />
    <Dialog open={history !== null} fullWidth maxWidth="sm" onClose={() => setHistory(null)}>
      <DialogTitle>{t('crops:plantHealthCatalogue.history')}</DialogTitle>
      <DialogContent dividers><Stack spacing={2}>{history?.map(row => <Stack key={row.id} spacing={0.5}>
        <Typography sx={{ fontWeight: 'bold', overflowWrap: 'anywhere' }}>{row.snapshot.name}</Typography>
        <Typography variant="body2">{t(`crops:plantHealthCatalogue.historyActions.${row.action}`, { defaultValue: t('crops:plantHealthCatalogue.historyActions.update') })}</Typography>
        <Typography variant="caption" sx={{ overflowWrap: 'anywhere' }}>{row.actor_label || (row.actor_anonymous_number !== null
          ? t('crops:library.anonymousAuthorNumbered', { number: row.actor_anonymous_number })
          : t('crops:history.unknownUser'))}</Typography>
        <Typography variant="caption">{new Intl.DateTimeFormat(resolveLocaleFromLanguage(language), { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(row.created_at))}</Typography>
        {row.snapshot.review_note ? <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{row.snapshot.review_note}</Typography> : null}
      </Stack>)}</Stack></DialogContent>
      <DialogActions><Button onClick={() => setHistory(null)}>{t('common:actions.close')}</Button></DialogActions>
    </Dialog>
  </Paper>;
});
