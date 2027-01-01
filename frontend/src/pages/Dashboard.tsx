import { loadRetryAlertSx } from '../components/loadRetryStyles';
import LoadRetryButton from '../components/LoadRetryButton';
import { Alert, Box, Button, Card, CardContent, Divider, Stack, Typography } from '@mui/material';
import { Link as RouterLink, useLocation, useNavigate, useOutletContext } from 'react-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from '../i18n';
import CheckBoxOutlineBlankIcon from '@mui/icons-material/CheckBoxOutlineBlank';
import CheckBoxIcon from '@mui/icons-material/CheckBox';
import SproutOutlinedIcon from '@mui/icons-material/SpaOutlined';
import { bedAPI, cropAPI, fieldAPI, plantingPlanAPI, projectAPI, taskAPI, type Bed, type Crop, type Field, type PlantingPlan, type ProjectMemberPayload } from '../api/api';
import PageContainer from '../components/layout/PageContainer';
import PageSurface from '../components/layout/PageSurface';
import ProjectRequiredState from '../components/project/ProjectRequiredState';
import { useProjectRequirement } from '../hooks/useProjectRequirement';
import { getFirstMissingProjectSetupStep, getTranslatedProjectSetupActions } from './requirementFlow';
import TaskBoard from '../components/tasks/TaskBoard';
import { taskDisplayTitle } from '../components/tasks/taskTitles';
import { taskDependencyFromSearch } from '../components/tasks/taskDependencyRoutes';
import TaskFormDialog from '../components/tasks/TaskFormDialog';
import { ConfirmationDialog } from '../components/feedback/ConfirmationDialog';
import { EMPTY_TASK_FILTERS, type BoardStatus, type TaskFilters } from '../components/tasks/taskBoard';
import type { Task, TaskWritePayload } from '../api/types';
import type { RootLayoutOutletContext } from '../navigation/topbarTypes';
import { clearSeasonSwitchState, peekSeasonSwitchState, registerSeasonSwitchState } from '../seasons/seasonSwitchState';

const SEASON_STEP_SWITCH_KEY = 'dashboardSeasonStep';

export default function Dashboard() {
  const { t } = useTranslation(['dashboard', 'common']);
  const location = useLocation();
  const navigate = useNavigate();
  const taskDependency = useMemo(() => taskDependencyFromSearch(location.search), [location.search]);
  const { shouldShowProjectRequiredState, missingProjectReason, activeProjectId } = useProjectRequirement();
  const [isFetching, setLoading] = useState(true);
  const [fetchError, setError] = useState(false);
  const [retryAttempt, setRetryAttempt] = useState(0);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [members, setMembers] = useState<ProjectMemberPayload[]>([]);
  const [filters, setFilters] = useState<TaskFilters>({ ...EMPTY_TASK_FILTERS });
  const [savingIds, setSavingIds] = useState<number[]>([]);
  const [saveError, setSaveError] = useState(false);
  const [editor, setEditor] = useState<Task | null | undefined>(undefined);
  const [deleting, setDeleting] = useState<Task | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState(false);
  const deleteLock = useRef(false);
  const pendingIds = useRef(new Set<number>());
  const loadGeneration = useRef(0);
  const context = useOutletContext<RootLayoutOutletContext | undefined>();
  const seasonId = taskDependency ? taskDependency.season ?? undefined : context?.activeSeason?.id;
  const waitingForSeason = context?.activeSeasonLoaded === false;
  const [fields, setFields] = useState<Field[]>([]);
  const [beds, setBeds] = useState<Bed[]>([]);
  const [crops, setCrops] = useState<Crop[]>([]);
  const [plans, setPlans] = useState<PlantingPlan[]>([]);
  const [hasAnyPlans, setHasAnyPlans] = useState(false);
  // Creating a season reloads the app; focus then moves to the step that follows it.
  const seasonRequested = useRef(false);
  const focusPlanStep = useRef(activeProjectId !== null
    && peekSeasonSwitchState(activeProjectId, SEASON_STEP_SWITCH_KEY) === true);
  const planStepRef = useRef<HTMLAnchorElement>(null);
  useEffect(() => registerSeasonSwitchState(SEASON_STEP_SWITCH_KEY, () => seasonRequested.current || null), []);
  const newTaskPlanId = (location.state as { newTaskPlantingPlanId?: number } | null)?.newTaskPlantingPlanId;
  const initialTaskPlan = newTaskPlanId && seasonId
    ? plans.find(plan => plan.id === newTaskPlanId && plan.season === seasonId) : undefined;
  const isFocusedTask = (task: Task | null | undefined) => Boolean(taskDependency && task
    && task.id === taskDependency.id && task.season === taskDependency.season && task.project === activeProjectId);

  // Without a project there is nothing to fetch, so the page is neither
  // loading nor in error. Derived rather than pushed into state from the
  // effect below — the fetched collections do not need clearing either,
  // because the project-required branch renders before they are read and
  // `loading` is back to true by the time a project appears.
  const loading = shouldShowProjectRequiredState ? false : isFetching || waitingForSeason;
  const error = shouldShowProjectRequiredState ? null : fetchError;

  useEffect(() => {
    if (shouldShowProjectRequiredState || !activeProjectId || waitingForSeason) {
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    loadGeneration.current += 1;
    const fetchData = async (): Promise<void> => {
      try {
        setLoading(true);
        const linkedTask = taskDependency
          ? (await taskAPI.get(taskDependency.id, taskDependency.season, controller.signal)).data : undefined;
        if (cancelled) return;
        if (taskDependency && (!linkedTask || linkedTask.id !== taskDependency.id
          || linkedTask.project !== activeProjectId || linkedTask.season !== taskDependency.season)) {
          setError(true);
          return;
        }
        const source = taskDependency?.season;
        const [fieldsRes, bedsRes, cropsRes, plansRes, taskRows, membersRes] = await Promise.all([
          fieldAPI.listAll(source), bedAPI.listAll(source), cropAPI.listAll(), plantingPlanAPI.listAll(undefined, source),
          linkedTask ? [linkedTask] : taskAPI.listAll().then(result => result.results),
          projectAPI.listMembers(activeProjectId),
        ]);
        if (cancelled) return;
        setTasks(taskRows);
        setMembers(membersRes.data);
        setFields(fieldsRes.results);
        setBeds(bedsRes.results);
        setCrops(cropsRes.results);
        setPlans(plansRes.results.filter(plan => !plan.carried_over || plan.id === linkedTask?.planting_plan));
        setHasAnyPlans(plansRes.results.length > 0);
        if (linkedTask) setEditor(linkedTask);
        setError(false);
      } catch {
        if (!cancelled) setError(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void fetchData();
    return () => { cancelled = true; controller.abort(); };
  }, [shouldShowProjectRequiredState, activeProjectId, seasonId, waitingForSeason, retryAttempt, taskDependency]);

  const closeTaskEditor = () => {
    setEditor(undefined);
    if (taskDependency) {
      const search = new URLSearchParams(location.search);
      search.delete('taskId');
      search.delete('taskSeason');
      void navigate({ pathname: location.pathname, search: search.toString() }, { replace: true });
    } else if (initialTaskPlan) {
      void navigate(location.pathname + location.search, { replace: true });
    }
  };

  const changeStatus = async (id: number, status: BoardStatus): Promise<boolean> => {
    const task = tasks.find((row) => row.id === id);
    if (!task || task.status === status || pendingIds.current.has(id)) return false;
    const generation = loadGeneration.current;
    pendingIds.current.add(id);
    setSavingIds((previous) => [...previous, id]);
    setSaveError(false);
    setTasks((previous) => previous.map((row) => row.id === id ? { ...row, status } : row));
    try {
      const response = await taskAPI.updateStatus(id, status);
      if (generation === loadGeneration.current) {
        setTasks((previous) => previous.map((row) => row.id === id ? response.data : row));
      }
      return generation === loadGeneration.current;
    } catch {
      if (generation === loadGeneration.current) {
        setTasks((previous) => previous.map((row) => row.id === id ? task : row));
        setSaveError(true);
      }
      return false;
    } finally {
      pendingIds.current.delete(id);
      setSavingIds((previous) => previous.filter((value) => value !== id));
    }
  };

  const saveTask = async (payload: TaskWritePayload): Promise<void> => {
    if (taskDependency && !isFocusedTask(editor)) throw new Error('The task scope changed.');
    const response = editor
      ? await (taskDependency ? taskAPI.update(editor.id, payload, undefined, taskDependency.season)
        : taskAPI.update(editor.id, payload)) : await taskAPI.create(payload);
    setTasks((previous) => editor
      ? previous.map((task) => task.id === editor.id ? response.data : task)
      : [...previous, response.data]);
    if (!editor) setFilters({ ...EMPTY_TASK_FILTERS });
  };

  const deleteTask = async (): Promise<void> => {
    if (!deleting || deleteLock.current || (taskDependency && !isFocusedTask(deleting))) return;
    deleteLock.current = true;
    setDeleteBusy(true);
    setDeleteError(false);
    try {
      if (taskDependency) await taskAPI.delete(deleting.id, taskDependency.season);
      else await taskAPI.delete(deleting.id);
      setTasks((previous) => previous.filter((task) => task.id !== deleting.id));
      setDeleting(null);
      if (taskDependency) closeTaskEditor();
    } catch {
      setDeleteError(true);
    } finally {
      deleteLock.current = false;
      setDeleteBusy(false);
    }
  };

  const firstMissingSetupStep = getFirstMissingProjectSetupStep({
    hasFields: fields.length > 0,
    hasBeds: beds.length > 0,
    hasCrops: crops.length > 0,
    hasPlans: hasAnyPlans,
  });
  const hasSeason = Boolean(context?.hasSeasons);
  // Only asked for ahead of the first plan, so it never brings back a finished checklist.
  const firstMissingChecklistStep = firstMissingSetupStep === 'plans' && !hasSeason && !context?.activeSeasonError
    ? 'season' : firstMissingSetupStep;

  useEffect(() => {
    if (!focusPlanStep.current || loading || firstMissingChecklistStep !== 'plans' || !planStepRef.current) return;
    planStepRef.current.focus();
    focusPlanStep.current = false;
    if (activeProjectId !== null) clearSeasonSwitchState(activeProjectId, SEASON_STEP_SWITCH_KEY);
  }, [loading, firstMissingChecklistStep, activeProjectId]);

  const checklistItems = [
    { key: 'fields', label: t('dashboard:checklist.field'), done: fields.length > 0 },
    { key: 'beds', label: t('dashboard:checklist.bed'), done: beds.length > 0 },
    { key: 'crops', label: t('dashboard:checklist.crop'), done: crops.length > 0 },
    { key: 'season', label: t('dashboard:form.createSeason'), done: hasSeason },
    { key: 'plans', label: t('dashboard:checklist.plan'), done: hasAnyPlans },
  ] as const;

  if (loading) return <PageContainer mobileInset><PageSurface variant="contentFit"><Typography>{t('common:messages.loading')}</Typography></PageSurface></PageContainer>;
  if (shouldShowProjectRequiredState && missingProjectReason) return <PageContainer mobileInset><PageSurface variant="contentFit"><ProjectRequiredState reason={missingProjectReason} /></PageSurface></PageContainer>;

  if (error) {
    return (
      <PageContainer mobileInset>
        <Alert severity="error" sx={loadRetryAlertSx} action={<LoadRetryButton disabled={loading} onClick={() => setRetryAttempt((attempt) => attempt + 1)} />}>
          {t('dashboard:errors.load')}
        </Alert>
        {taskDependency && <Button onClick={closeTaskEditor}>{t('common:actions.close')}</Button>}
      </PageContainer>
    );
  }

  const isSetupComplete = firstMissingChecklistStep === null;
  const nextSetupActions = firstMissingChecklistStep && firstMissingChecklistStep !== 'season'
    ? getTranslatedProjectSetupActions(firstMissingChecklistStep, t) : [];

  return (
    <PageContainer mobileInset>

      {!taskDependency && !isSetupComplete ? (
        <PageSurface variant="contentFit" sx={{ mb: 2, minWidth: { md: 480 } }}>
        <Card variant="outlined" sx={{ width: 'fit-content', maxWidth: '100%' }}>
          <CardContent>
            <Stack direction="row" spacing={1} sx={{ mb: 0.75,
              alignItems: "center", }}  >
              <SproutOutlinedIcon fontSize="small" sx={{ color: 'text.secondary' }} />
              <Typography variant="h6">{t('dashboard:checklist.title')}</Typography>
            </Stack>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1.75, maxWidth: 720, lineHeight: 1.5 }}>
              {t('dashboard:checklist.intro')}
            </Typography>
            <Divider sx={{ mb: 2 }} />
            <Stack spacing={1.6} sx={{ mb: 2.75 }}>
              {checklistItems.map((item) => {
                const isNextStep = firstMissingChecklistStep === item.key;
                return (
                  <Box key={item.key} sx={{ display: 'flex', alignItems: 'flex-start', gap: 1.25 }}>
                    <Box sx={{ mt: 0.1 }}>
                      {item.done ? (
                        <CheckBoxIcon fontSize="small" color="success" />
                      ) : (
                        <CheckBoxOutlineBlankIcon fontSize="small" color={isNextStep ? 'primary' : 'disabled'} />
                      )}
                    </Box>
                    <Typography
                      variant="body2"
                      sx={{
                        fontWeight: isNextStep ? 700 : 500,
                        color: isNextStep ? 'text.primary' : 'text.secondary',
                        lineHeight: 1.45,
                      }}
                    >
                      {item.label}
                    </Typography>
                  </Box>
                );
              })}
            </Stack>
            {firstMissingChecklistStep === 'season' ? (
              <Button variant="contained" sx={{ width: { xs: '100%', sm: 'auto' } }} onClick={() => {
                seasonRequested.current = true;
                context?.requestSeasonCreation();
              }}>
                {t('dashboard:form.createSeason')}
              </Button>
            ) : null}
            {nextSetupActions.length > 0 ? (
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
                {nextSetupActions.map((action, index) => (
                  <Button
                    key={action.to}
                    component={RouterLink}
                    to={action.to}
                    ref={firstMissingChecklistStep === 'plans' ? planStepRef : undefined}
                    variant={index === 0 ? 'contained' : 'outlined'}
                  >
                    {action.label}
                  </Button>
                ))}
              </Stack>
            ) : null}
          </CardContent>
        </Card>
        </PageSurface>
      ) : null}

      {!taskDependency && (seasonId || tasks.length > 0 || isSetupComplete) && <PageSurface variant="fullWorkspace">
        {saveError && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setSaveError(false)}>
          {t('dashboard:board.saveError')}
        </Alert>}
        <TaskBoard exportProjectId={activeProjectId} tasks={tasks} crops={crops} fields={fields} beds={beds} plans={plans}
          members={members} savingIds={savingIds} filters={filters} onFiltersChange={setFilters}
          onStatusChange={changeStatus}
          hasSeason={Boolean(seasonId)} onCreate={() => {
            if (seasonId) setEditor(null);
            else context?.requestSeasonCreation();
          }} onEdit={setEditor} onDelete={(task) => { setDeleteError(false); setDeleting(task); }} />
      </PageSurface>}
      {(taskDependency ? isFocusedTask(editor) : editor !== undefined || initialTaskPlan) && (
        <TaskFormDialog key={editor?.id ?? initialTaskPlan?.id ?? 'new'}
        task={editor ?? null} initialPlan={editor === undefined ? initialTaskPlan : undefined} seasonId={seasonId}
        crops={crops} fields={fields} beds={beds} plans={plans} members={members}
        onSave={saveTask} onClose={closeTaskEditor} onDelete={taskDependency && editor ? () => {
          setDeleteError(false);
          setDeleting(editor);
        } : undefined} />)}
      <ConfirmationDialog open={Boolean(deleting) && (!taskDependency || isFocusedTask(deleting))}
        title={t('dashboard:form.delete')}
        message={<>{t('dashboard:form.deleteConfirm', { title: deleting ? taskDisplayTitle(deleting, t) : '' })}
          {deleteError && <Alert severity="error" sx={{ mt: 2 }}>{t('dashboard:form.deleteError')}</Alert>}</>}
        messageTypographyProps={{ component: 'div' }}
        cancelLabel={t('common:actions.cancel')} confirmLabel={t('common:actions.delete')}
        onCancel={() => { if (!deleteBusy) setDeleting(null); }} onConfirm={() => { void deleteTask(); }}
        cancelButtonProps={{ disabled: deleteBusy }} confirmButtonProps={{ color: 'error', disabled: deleteBusy }} />
    </PageContainer>
  );
}
