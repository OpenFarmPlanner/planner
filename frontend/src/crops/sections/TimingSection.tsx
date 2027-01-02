/**
 * TimingSection: cultivation type, propagation duration, and single-cycle /
 * perennial planning tabs (#2797).
 */
import { useId, useState, type ReactNode } from 'react';
import {
  Box,
  Button,
  Checkbox,
  FormControl,
  FormHelperText,
  InputLabel,
  ListItemText,
  MenuItem,
  Tab,
  Tabs,
  TextField,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import { formGridFieldSx, formGridSx } from './styles.tsx';
import type { Crop, CultivationType } from '../../api/types';
import type { TFunction } from 'i18next';
import { TypeaheadSelect as Select } from '../../components/inputs/TypeaheadSelect';
import { YearlessDateField } from '../../components/inputs/YearlessDateField';
import { resolveLocaleFromLanguage } from '../../utils/numberLocalization';
import { INVALID_HARVEST_DATE_DRAFT, splitAnnualHarvestWindow } from '../annualHarvestWindow';
import {
  mergeVarietyFieldSx,
  varietySpecificValueHighlightSx,
  type GetVarietyFieldHighlightSx,
} from '../varietyValueAccent';
import { libraryPinSelectSx } from '../libraryFieldPin';
import type { GetLibraryFieldPinProps } from '../libraryFieldPinProps';
import { FieldInfoButton } from '../FieldInfoButton';
import { buildFieldEndAdornment } from '../fieldEndAdornment';
import { growthDurationInputs } from '../growthDurations';
import { shouldShowPlanningTypeTabs, type InheritedLifecycleValues } from '../planningTypeTabs';
import { PLANNING_TYPES, isPlanningType, type PlanningType } from '../siteHealth';

/**
 * How the planning-type default behaves (#2395, #2797):
 * - `default`: a project Kultur or free-text Sorte; blank means single-cycle.
 * - `inherit`: a species-linked Sorte; blank inherits the Kultur's default.
 * - `recommendation`: the crop library; blank means no recommendation (or
 *   inherits the general entry's recommendation on a library variety).
 */
export type PlanningTypeFieldMode = 'default' | 'inherit' | 'recommendation';

export interface TimingSectionProps {
  formData: Partial<Crop>;
  errors: Record<string, string>;
  onChange: <K extends keyof Crop>(name: K, value: Crop[K]) => void;
  t: TFunction;
  language?: string;
  isPerennial?: boolean;
  planningTypeMode?: PlanningTypeFieldMode;
  /** Effective default from the Kultur, or recommendation from the general library entry. */
  inheritedPlanningType?: PlanningType | null;
  inheritedStandingTime?: Crop['standing_time_years'];
  /** Inherited life cycle and perennial values used to decide tab visibility for varieties. */
  inheritedLifecycle?: InheritedLifecycleValues;
  /** Explicit override for tab visibility; when omitted, derived from effective life cycle and perennial values. */
  showPlanningTypeTabs?: boolean;
  /** Controlled active tab; falls back to internal state when rendered standalone. */
  activePlanningTab?: PlanningType;
  onActivePlanningTabChange?: (tab: PlanningType) => void;
  /** Seasonal harvest windows editor (project form only) inside the single-cycle tab; without tabs it sits with the other windows. */
  harvestWindowsSection?: ReactNode;
  getFieldHighlightSx?: GetVarietyFieldHighlightSx;
  getFieldPinProps?: GetLibraryFieldPinProps;
  /** A Sorte with a general crop: an emptied selection stays empty instead of defaulting. */
  inheritsCultivationTypes?: boolean;
  /** Offered while the Sorte holds cultivation types of its own. */
  onResetCultivationTypes?: () => void;
}

export function TimingSection({
  formData,
  errors,
  onChange,
  t,
  language,
  isPerennial,
  planningTypeMode = 'default',
  inheritedPlanningType = null,
  inheritedStandingTime,
  inheritedLifecycle,
  showPlanningTypeTabs,
  activePlanningTab,
  onActivePlanningTabChange,
  harvestWindowsSection,
  getFieldHighlightSx,
  getFieldPinProps,
  inheritsCultivationTypes = false,
  onResetCultivationTypes,
}: TimingSectionProps) {
  const theme = useTheme();
  const isCompact = useMediaQuery(theme.breakpoints.down('sm'));
  const tabsIdPrefix = useId();
  const annualWindowHeadingId = useId();
  const isRecommendation = planningTypeMode === 'recommendation';
  const ownPlanningType: PlanningType | '' = isPlanningType(formData.planning_type) ? formData.planning_type : '';
  const effectiveMarkedTab: PlanningType | null = isRecommendation
    ? (ownPlanningType || inheritedPlanningType || null)
    : (ownPlanningType || inheritedPlanningType || 'single_cycle');
  const effectivePerennial = isPerennial ?? effectiveMarkedTab === 'perennial';
  const resolvedShowPlanningTypeTabs = showPlanningTypeTabs ?? shouldShowPlanningTypeTabs(
    formData,
    errors,
    effectivePerennial,
    inheritedLifecycle,
    inheritedStandingTime,
  );
  const resolvedInheritedStandingTime = inheritedStandingTime ?? inheritedLifecycle?.standingTime;
  const [uncontrolledTab, setUncontrolledTab] = useState<PlanningType>(
    effectivePerennial ? 'perennial' : 'single_cycle',
  );
  const [invalidDateText, setInvalidDateText] = useState<{ start: string; end: string }>({ start: '', end: '' });
  const resolvedActiveTab = activePlanningTab ?? uncontrolledTab;
  const setActiveTab = onActivePlanningTabChange ?? setUncontrolledTab;

  const selectedCultivationTypes = formData.cultivation_types?.length
    ? formData.cultivation_types
    : (formData.cultivation_type ? [formData.cultivation_type as CultivationType] : []);
  const cultivationTypeFallback = inheritsCultivationTypes ? '' : 'pre_cultivation';
  const isDirectSowingOnly = selectedCultivationTypes.length === 1 && selectedCultivationTypes[0] === 'direct_sowing';
  const growthDurations = growthDurationInputs(formData, errors);
  // Only transplants are propagated, so their duration is the one to compare.
  const plantingGrowthDuration = formData.growth_duration_pre_cultivation_days;
  const propagationTooLong = !effectivePerennial && !isDirectSowingOnly
    && formData.propagation_duration_days != null && plantingGrowthDuration != null
    && formData.propagation_duration_days > plantingGrowthDuration;
  const cultivationTypePin = getFieldPinProps?.('cultivation_types');
  const harvestDurationPin = getFieldPinProps?.('harvest_duration_days');
  const propagationDurationPin = getFieldPinProps?.('propagation_duration_days');
  const standingTimePin = getFieldPinProps?.('standing_time_years');
  const annualWindowPin = getFieldPinProps?.('annual_harvest_window');
  const delayPin = getFieldPinProps?.('first_harvest_delay_years');
  const [start, end] = splitAnnualHarvestWindow(formData.annual_harvest_window ?? '');
  const updateAnnualWindow = (nextStart: string, nextEnd: string) => {
    onChange('annual_harvest_window', nextStart || nextEnd ? `${nextStart}/${nextEnd}` : '');
  };
  const windowSx = mergeVarietyFieldSx(
    formGridFieldSx, getFieldHighlightSx?.('annual_harvest_window'), annualWindowPin?.fieldSx,
  );
  const infoButton = (labelKey: string, helpKey: string) => (
    <FieldInfoButton title={t(helpKey)} ariaLabel={t('form.fieldInfoAriaLabel', { field: t(labelKey) })} />
  );
  const yearlessDateProps = {
    sx: windowSx,
    locale: resolveLocaleFromLanguage(language),
    monthLabel: t('annualHarvest.pickerMonth'),
    daysLabel: t('annualHarvest.pickerDays'),
  };

  const singleCycleFields = (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      <Box sx={formGridSx}>
        {growthDurations.map(({ field, labelKey, helpKey }) => {
          const pin = getFieldPinProps?.(field);
          return (
            <TextField
              key={field}
              sx={mergeVarietyFieldSx(formGridFieldSx, getFieldHighlightSx?.(field), pin?.fieldSx)}
              type="number"
              label={t(labelKey)}
              placeholder={t('form.growthDurationDaysPlaceholder')}
              value={formData[field] ?? ''}
              onChange={e => onChange(field, e.target.value === '' ? null : parseInt(e.target.value, 10))}
              error={Boolean(errors[field])}
              helperText={errors[field]}
              slotProps={{
                inputLabel: { shrink: true },
                htmlInput: { min: 1, step: 1, inputMode: 'numeric' },
                input: { endAdornment: buildFieldEndAdornment(infoButton(labelKey, helpKey), pin) },
              }}
            />
          );
        })}
        <TextField
          sx={mergeVarietyFieldSx(formGridFieldSx, getFieldHighlightSx?.('harvest_duration_days'), harvestDurationPin?.fieldSx)}
          type="number"
          label={t('form.harvestDurationDays')}
          placeholder={t('form.harvestDurationDaysPlaceholder')}
          value={formData.harvest_duration_days ?? ''}
          onChange={e => onChange('harvest_duration_days', e.target.value === '' ? null : parseInt(e.target.value, 10))}
          error={Boolean(errors.harvest_duration_days)}
          helperText={errors.harvest_duration_days}
          slotProps={{
            inputLabel: { shrink: true },
            htmlInput: { min: 0, step: 1, inputMode: 'numeric' },
            input: {
              endAdornment: buildFieldEndAdornment(
                infoButton('form.harvestDurationDays', 'form.harvestDurationDaysHelp'),
                harvestDurationPin,
              ),
            },
          }}
        />
      </Box>
      {harvestWindowsSection}
    </Box>
  );

  const perennialFields = (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      <Box sx={formGridSx}>
        <TextField
          sx={mergeVarietyFieldSx(formGridFieldSx, getFieldHighlightSx?.('standing_time_years'), standingTimePin?.fieldSx)}
          label={t('siteHealth.fields.standing_time_years')}
          type="number"
          value={formData.standing_time_years ?? ''}
          placeholder={resolvedInheritedStandingTime == null ? undefined : String(resolvedInheritedStandingTime)}
          error={Boolean(errors.standing_time_years)}
          helperText={errors.standing_time_years}
          onChange={event => onChange('standing_time_years', event.target.value === '' ? null : Number(event.target.value))}
          slotProps={{
            htmlInput: { min: 1, step: 1, inputMode: 'numeric' },
            inputLabel: { shrink: true },
            input: {
              endAdornment: buildFieldEndAdornment(
                infoButton('siteHealth.fields.standing_time_years', 'siteHealth.standingTimeHelp'),
                standingTimePin,
              ),
            },
          }}
        />
        <TextField
          sx={mergeVarietyFieldSx(formGridFieldSx, getFieldHighlightSx?.('first_harvest_delay_years'), delayPin?.fieldSx)}
          type="number"
          label={t('annualHarvest.delay')}
          value={formData.first_harvest_delay_years ?? ''}
          onChange={event => onChange('first_harvest_delay_years', event.target.value === '' ? null : Number(event.target.value))}
          error={Boolean(errors.first_harvest_delay_years)}
          helperText={errors.first_harvest_delay_years}
          slotProps={{
            inputLabel: { shrink: true },
            htmlInput: { min: 0, step: 1, inputMode: 'numeric' },
            input: { endAdornment: delayPin?.endAdornment },
          }}
        />
      </Box>
      <Box
        role="group"
        aria-labelledby={annualWindowHeadingId}
        sx={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}
      >
        <Typography id={annualWindowHeadingId} variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>
          {t('annualHarvest.window')}
        </Typography>
        <Box sx={formGridSx}>
          <YearlessDateField
            {...yearlessDateProps}
            label={t('annualHarvest.start')}
            pickerLabel={t('annualHarvest.openStartPicker')}
            value={start === INVALID_HARVEST_DATE_DRAFT ? null : start}
            invalidText={start === INVALID_HARVEST_DATE_DRAFT ? invalidDateText.start : undefined}
            onChange={(value, rawText) => {
              setInvalidDateText((prev) => ({ ...prev, start: value === null ? (rawText ?? '') : '' }));
              updateAnnualWindow(value ?? INVALID_HARVEST_DATE_DRAFT, end);
            }}
            error={errors['annual_harvest_window.start'] || errors.annual_harvest_window}
            actions={annualWindowPin?.button}
          />
          <YearlessDateField
            {...yearlessDateProps}
            label={t('annualHarvest.end')}
            pickerLabel={t('annualHarvest.openEndPicker')}
            value={end === INVALID_HARVEST_DATE_DRAFT ? null : end}
            invalidText={end === INVALID_HARVEST_DATE_DRAFT ? invalidDateText.end : undefined}
            onChange={(value, rawText) => {
              setInvalidDateText((prev) => ({ ...prev, end: value === null ? (rawText ?? '') : '' }));
              updateAnnualWindow(start, value ?? INVALID_HARVEST_DATE_DRAFT);
            }}
            error={errors['annual_harvest_window.end']}
          />
        </Box>
      </Box>
    </Box>
  );

  const badgeLabel = t(isRecommendation ? 'timingTabs.recommendedBadge' : 'timingTabs.defaultBadge');
  const tablistLabel = t(isRecommendation ? 'siteHealth.fields.recommended_planning_type' : 'siteHealth.fields.planning_type');
  const hasOwnPlanningTypeHighlight = Boolean(getFieldHighlightSx?.('planning_type'));
  const tabId = (tab: PlanningType) => `${tabsIdPrefix}-tab-${tab}`;
  const panelId = (tab: PlanningType) => `${tabsIdPrefix}-panel-${tab}`;

  const renderTabDefaultControls = (tab: PlanningType) => {
    const isMarked = effectiveMarkedTab === tab;
    const isInherited = !ownPlanningType && Boolean(inheritedPlanningType);

    if (isMarked) {
      const statusText = isRecommendation
        ? t(isInherited ? 'timingTabs.recommendedInherited' : 'timingTabs.recommendedForNewPlans')
        : t(isInherited ? 'timingTabs.defaultInherited' : 'timingTabs.defaultForNewPlans');
      const showReturnToInherited = Boolean(ownPlanningType) && Boolean(inheritedPlanningType);
      const showRemoveRecommendation = isRecommendation && Boolean(ownPlanningType) && !inheritedPlanningType;
      return (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, rowGap: 0.5 }}>
          <Typography
            variant="body2"
            sx={[
              { fontWeight: 500, overflowWrap: 'anywhere' },
              !isInherited && hasOwnPlanningTypeHighlight && varietySpecificValueHighlightSx,
            ]}
          >
            {statusText}
          </Typography>
          {showReturnToInherited ? (
            <Button
              type="button"
              size="small"
              onClick={() => onChange('planning_type', '')}
            >
              {t(isRecommendation ? 'timingTabs.useInheritedRecommendation' : 'timingTabs.useInheritedDefault')}
            </Button>
          ) : null}
          {showRemoveRecommendation ? (
            <Button
              type="button"
              size="small"
              onClick={() => onChange('planning_type', '')}
            >
              {t('timingTabs.removeRecommendation')}
            </Button>
          ) : null}
        </Box>
      );
    }

    return (
      <Button
        type="button"
        size="small"
        variant="outlined"
        onClick={() => onChange('planning_type', tab)}
      >
        {t(isRecommendation ? 'timingTabs.useAsRecommendation' : 'timingTabs.useAsDefault')}
      </Button>
    );
  };

  return (
    <>
      <Typography variant="h6" sx={{ mt: 1 }}>{t('form.sectionTiming')}</Typography>
      <Box sx={formGridSx}>
        <FormControl
          data-demand-field="cultivation_types"
          error={Boolean(errors.cultivation_types)}
          sx={mergeVarietyFieldSx(
            formGridFieldSx,
            getFieldHighlightSx?.(['cultivation_types', 'cultivation_type']),
            cultivationTypePin?.fieldSx,
          )}
        >
          <InputLabel id="cultivation-type-label">{t('form.cultivationType')}</InputLabel>
          <Select
            fullWidth
            labelId="cultivation-type-label"
            multiple
            value={selectedCultivationTypes}
            label={t('form.cultivationType')}
            endAdornment={cultivationTypePin?.endAdornment}
            sx={cultivationTypePin ? libraryPinSelectSx : undefined}
            onChange={e => {
              const values = (e.target.value as CultivationType[]).filter(Boolean);
              onChange('cultivation_types', values);
              onChange('cultivation_type', values[0] || cultivationTypeFallback);
            }}
            renderValue={(selected) => {
              const values = selected as CultivationType[];
              return values
                .map((item) => item === 'pre_cultivation'
                  ? t('form.cultivationTypePreCultivation')
                  : t('form.cultivationTypeDirectSowing'))
                .join(', ');
            }}
          >
            <MenuItem value="pre_cultivation">
              <Checkbox checked={selectedCultivationTypes.includes('pre_cultivation')} />
              <ListItemText primary={t('form.cultivationTypePreCultivation')} />
            </MenuItem>
            <MenuItem value="direct_sowing">
              <Checkbox checked={selectedCultivationTypes.includes('direct_sowing')} />
              <ListItemText primary={t('form.cultivationTypeDirectSowing')} />
            </MenuItem>
          </Select>
          {errors.cultivation_types ? <FormHelperText>{errors.cultivation_types}</FormHelperText> : null}
          {onResetCultivationTypes ? (
            <Button
              type="button"
              size="small"
              sx={{ alignSelf: 'flex-start' }}
              aria-describedby="cultivation-type-label"
              onClick={(event) => {
                // The button goes away with the own value; keep the keyboard on the field.
                event.currentTarget.parentElement?.querySelector<HTMLElement>('[role="combobox"]')?.focus();
                onResetCultivationTypes();
              }}
            >
              {t('hierarchy.useCropValue')}
            </Button>
          ) : null}
        </FormControl>
        <TextField
          data-demand-field="propagation_duration_days"
          sx={mergeVarietyFieldSx(formGridFieldSx, getFieldHighlightSx?.('propagation_duration_days'), propagationDurationPin?.fieldSx)}
          type="number"
          label={t('form.propagationDurationDays')}
          value={formData.propagation_duration_days ?? ''}
          onChange={e => onChange('propagation_duration_days', e.target.value === '' ? null : parseInt(e.target.value, 10))}
          disabled={isDirectSowingOnly}
          error={Boolean(errors.propagation_duration_days) || propagationTooLong}
          helperText={errors.propagation_duration_days || (propagationTooLong ? t('form.propagationDurationDaysTooLong') : undefined)}
          slotProps={{
            inputLabel: { shrink: true },
            htmlInput: { min: 0, step: 1, inputMode: 'numeric' },
            input: {
              endAdornment: buildFieldEndAdornment(
                infoButton(
                  'form.propagationDurationDays',
                  isDirectSowingOnly ? 'form.directSowingPropagationDisabledHelp' : 'form.propagationDurationDaysHelp',
                ),
                isDirectSowingOnly ? undefined : propagationDurationPin,
              ),
            },
          }}
        />
      </Box>
      {resolvedShowPlanningTypeTabs ? (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
          <Box sx={{ borderBottom: 1, borderColor: 'divider', minWidth: 0 }}>
            <Tabs
              value={resolvedActiveTab}
              onChange={(_event, next: PlanningType) => setActiveTab(next)}
              selectionFollowsFocus
              variant={isCompact ? 'fullWidth' : 'standard'}
              aria-label={tablistLabel}
              sx={{
                minHeight: 0,
                '& .MuiTab-root': {
                  minWidth: 0,
                  minHeight: 44,
                  textTransform: 'none',
                  whiteSpace: 'normal',
                  px: { xs: 1, sm: 2 },
                  py: 1,
                },
              }}
            >
              {PLANNING_TYPES.map((tab) => {
                const isMarked = effectiveMarkedTab === tab;
                const tabTitle = t(`siteHealth.values.planning_type.${tab}`);
                return (
                  <Tab
                    key={tab}
                    value={tab}
                    id={tabId(tab)}
                    aria-controls={panelId(tab)}
                    label={
                      <Box
                        sx={{
                          display: 'flex',
                          flexDirection: { xs: 'column', sm: 'row' },
                          alignItems: 'center',
                          justifyContent: 'center',
                          columnGap: 0.75,
                          rowGap: 0.25,
                          maxWidth: '100%',
                          minWidth: 0,
                        }}
                      >
                        <Box component="span" sx={{ overflowWrap: 'anywhere', textAlign: 'center' }}>
                          {tabTitle}
                        </Box>
                        {isMarked ? (
                          <>
                            {' '}
                            <Box
                              component="span"
                              sx={{
                                fontSize: '0.75rem',
                                lineHeight: 1.25,
                                fontWeight: 600,
                                px: 0.75,
                                py: 0.125,
                                borderRadius: 1,
                                bgcolor: 'primary.main',
                                color: 'primary.contrastText',
                                maxWidth: '100%',
                                overflowWrap: 'anywhere',
                              }}
                            >
                              {badgeLabel}
                            </Box>
                          </>
                        ) : null}
                      </Box>
                    }
                  />
                );
              })}
            </Tabs>
          </Box>
          {errors.planning_type ? (
            <FormHelperText error>{errors.planning_type}</FormHelperText>
          ) : null}
          {PLANNING_TYPES.map((tab) => {
            const isSelected = resolvedActiveTab === tab;
            return (
              <Box
                key={tab}
                role="tabpanel"
                id={panelId(tab)}
                aria-labelledby={tabId(tab)}
                hidden={!isSelected}
              >
                {isSelected ? (
                  <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
                    <Box
                      sx={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        columnGap: 1.5,
                        rowGap: 0.75,
                      }}
                    >
                      <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                        {t(tab === 'single_cycle' ? 'timingTabs.singleCycleHint' : 'timingTabs.perennialHint')}
                      </Typography>
                      {renderTabDefaultControls(tab)}
                    </Box>
                    {tab === 'single_cycle' ? singleCycleFields : perennialFields}
                  </Box>
                ) : null}
              </Box>
            );
          })}
        </Box>
      ) : singleCycleFields}
    </>
  );
}
