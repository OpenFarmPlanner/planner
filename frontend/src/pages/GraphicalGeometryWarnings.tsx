import { useId, useState } from 'react';
import { Badge, Box, Button, IconButton, Popover, Stack, Typography } from '@mui/material';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutlineOutlined';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import { visuallyHidden } from '@mui/utils';
import type { TFunction } from 'i18next';
import { AppTooltip } from '../components/AppTooltip';
import type { GeometryIssue } from '../components/hierarchy/utils/growingAreaGeometry';
import { useMeasurements } from '../hooks/useMeasurements';
import type { Measurements } from '../utils/measurements';
import { getGraphicalPortalContainer } from './useGraphicalStageSize';
import { getBedWorldRect, type analyzeGraphicalGeometry, type GraphicalParcel } from './graphicalAreaGeometry';
import type { Rect } from './graphicalLayoutUtils';

interface Subject {
  name: string;
  rect: Rect;
}

/**
 * Overlaps and areas outside their boundary are problems; short gaps and missing path space are
 * warnings (#1993).
 */
type Severity = 'problem' | 'warning';

interface Warning {
  key: string;
  text: string;
  subjects: Subject[];
  severity: Severity;
}

const severityOf = (issue: GeometryIssue): Severity =>
  issue.kind === 'overlap' || issue.kind === 'outside' ? 'problem' : 'warning';

const severityIcon = (severity: Severity) => severity === 'problem'
  ? <ErrorOutlineIcon fontSize="small" color="error" />
  : <WarningAmberIcon fontSize="small" color="warning" />;

function describeIssues(
  issues: readonly GeometryIssue[],
  subjects: ReadonlyMap<number, Subject>,
  parent: Subject | null,
  t: TFunction<['fields', 'common']>,
  measurements: Measurements,
): Warning[] {
  return issues.flatMap((issue): Warning[] => {
    if (issue.kind === 'noPathSpace') {
      return parent ? [{ key: 'noPathSpace', text: t('fields:graphical.geometry.noPathSpace', { name: parent.name }),
        subjects: [parent], severity: 'warning' }] : [];
    }
    if (issue.kind === 'outside') {
      const subject = subjects.get(issue.id);
      if (!subject) return [];
      const text = parent
        ? t('fields:graphical.geometry.bedOutside', { name: subject.name, parent: parent.name })
        : t('fields:graphical.geometry.parcelOutside', { name: subject.name });
      return [{ key: `outside-${issue.id}`, text, subjects: [subject], severity: 'problem' }];
    }
    const first = subjects.get(issue.ids[0]);
    const second = subjects.get(issue.ids[1]);
    if (!first || !second) return [];
    const names = { first: first.name, second: second.name };
    if (issue.kind === 'overlap') {
      return [{ key: `overlap-${issue.ids.join('-')}`, text: t('fields:graphical.geometry.overlap', names),
        subjects: [first, second], severity: 'problem' }];
    }
    const centimeters = (distance: number) => measurements.number(distance * 100, 'smallLength', { maximumFractionDigits: 2 });
    return [{ key: `gap-${issue.ids.join('-')}`, text: t('fields:graphical.geometry.shortGap', {
      ...names, actual: centimeters(issue.gapM), recommended: centimeters(issue.recommendedM),
      unit: measurements.unit('smallLength'),
    }), subjects: [first, second], severity: 'warning' }];
  });
}

interface GraphicalGeometryWarningsProps {
  t: TFunction<['fields', 'common']>;
  parcels: readonly GraphicalParcel[];
  analysis: ReturnType<typeof analyzeGraphicalGeometry>;
  outsideParcels: ReadonlySet<number>;
  focusArea: (rect: Rect) => void;
}

function describeGraphicalWarnings(
  parcels: GraphicalGeometryWarningsProps['parcels'],
  analysis: GraphicalGeometryWarningsProps['analysis'],
  outsideParcels: GraphicalGeometryWarningsProps['outsideParcels'],
  t: GraphicalGeometryWarningsProps['t'],
  measurements: Measurements,
) {
  const parcelSubjects = new Map(parcels.map(({ field, rect }) => [rect.id, { name: field.name, rect }]));
  const locationIssues = analysis.locationReport.issues.filter(issue => issue.kind !== 'outside');
  const outsideIssues: GeometryIssue[] = Array.from(outsideParcels, id => ({ kind: 'outside', id }));
  const warnings = describeIssues([...outsideIssues, ...locationIssues], parcelSubjects, null, t, measurements);
  // Missing location measurements are no layout issue (#1993), so they add no note either.
  const uncertainty: string[] = [];
  const listFormat = new Intl.ListFormat(measurements.locale);
  const names = (ids: readonly number[], subjects: ReadonlyMap<number, Subject>) =>
    listFormat.format(ids.map(id => subjects.get(id)?.name ?? '').filter(Boolean));
  if (analysis.locationReport.uncertainIds.length > 0) {
    uncertainty.push(t('fields:graphical.geometry.unknownParcels', {
      names: names(analysis.locationReport.uncertainIds, parcelSubjects),
    }));
  }
  for (const parcel of parcels) {
    const { field, rect, layout } = parcel;
    const report = analysis.parcelReports.get(rect.id);
    if (!report) continue;
    const beds = new Map(layout.bedRects.map(bed => [bed.id, { name: bed.name, rect: getBedWorldRect(parcel, bed) }]));
    const parent = { name: field.name, rect };
    warnings.push(...describeIssues(report.issues, beds, parent, t, measurements).map(warning => ({
      ...warning, key: `${rect.id}-${warning.key}`,
    })));
    if (report.uncertainIds.length > 0) {
      uncertainty.push(t('fields:graphical.geometry.unknownBeds', {
        name: field.name, names: names(report.uncertainIds, beds),
      }));
    }
  }

  return { warnings, uncertainty };
}

export function GraphicalGeometryWarnings({ t, parcels, analysis, outsideParcels, focusArea }: GraphicalGeometryWarningsProps) {
  const measurements = useMeasurements();
  const id = useId();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const locationReport = analysis.locationReport;
  const parcelReports = [...analysis.parcelReports.values()];
  const issues = [
    ...locationReport.issues.filter(issue => issue.kind === 'overlap' || issue.kind === 'shortGap'),
    ...parcelReports.flatMap(report => report.issues),
  ];
  const count = outsideParcels.size + issues.length;
  const severity: Severity = outsideParcels.size > 0 || issues.some(issue => severityOf(issue) === 'problem')
    ? 'problem' : 'warning';
  // Only real issues show the indicator: missing measurements alone are no layout problem.
  const available = count > 0;
  const label = t(severity === 'problem' ? 'fields:graphical.geometry.problems' : 'fields:graphical.geometry.warnings',
    { count });
  const { warnings, uncertainty } = anchor ? describeGraphicalWarnings(parcels, analysis, outsideParcels, t, measurements)
    : { warnings: [], uncertainty: [] };
  return (
    <>
      <Box role="status" sx={visuallyHidden}>{available ? label : ''}</Box>
      {available || anchor ? (
        <AppTooltip title={label} placement="left" disableInteractive
          slotProps={{ popper: { container: getGraphicalPortalContainer } }}>
          <IconButton
            size="small"
            aria-label={label}
            aria-haspopup="dialog"
            aria-expanded={Boolean(anchor)}
            aria-controls={anchor ? id : undefined}
            onClick={event => setAnchor(event.currentTarget)}
            data-testid="graphical-geometry-warnings"
            data-severity={severity}
            sx={{ borderRadius: 0, width: 44, height: 44 }}
          >
            <Badge color={severity === 'problem' ? 'error' : 'warning'} badgeContent={count}>
              {severityIcon(severity)}
            </Badge>
          </IconButton>
        </AppTooltip>
      ) : null}
      <Popover
        open={Boolean(anchor)}
        anchorEl={anchor}
        container={getGraphicalPortalContainer()}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        slotProps={{ paper: {
          id, role: 'dialog', 'aria-modal': true, 'aria-labelledby': `${id}-title`,
          sx: { width: 410, maxWidth: 'calc(100% - 32px)', maxHeight: '65vh' },
        } }}
      >
        <Stack spacing={1} sx={{ p: 2 }}>
          <Typography id={`${id}-title`} component="h2" variant="subtitle1" sx={{ fontWeight: 600 }}>
            {t('fields:graphical.geometry.title')}
          </Typography>
          {warnings.length > 0 ? (
            <Stack component="ul" spacing={0.75} sx={{ m: 0, p: 0 }}>
              {warnings.map(warning => (
                <Box component="li" key={warning.key} data-severity={warning.severity}
                  sx={{ listStyle: 'none', display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', columnGap: 1 }}>
                  <Box sx={{ display: 'flex', pt: 0.25 }}>{severityIcon(warning.severity)}</Box>
                  <Typography variant="body2">
                    <Box component="span" sx={visuallyHidden}>
                      {t(warning.severity === 'problem' ? 'fields:graphical.geometry.problem' : 'fields:graphical.geometry.warning')}:{' '}
                    </Box>
                    {warning.text}
                  </Typography>
                  <Stack direction="row" sx={{ flexWrap: 'wrap', gridColumn: 2 }}>
                    {warning.subjects.map((subject, index) => (
                      <Button key={index} size="small" sx={{ minHeight: 44 }} onClick={() => {
                        focusArea(subject.rect);
                        setAnchor(null);
                      }} aria-label={t('fields:graphical.geometry.focus', { name: subject.name })}>
                        {subject.name}
                      </Button>
                    ))}
                  </Stack>
                </Box>
              ))}
            </Stack>
          ) : null}
          {uncertainty.map(text => <Typography key={text} variant="body2" color="text.secondary">{text}</Typography>)}
          <Button onClick={() => setAnchor(null)} sx={{ alignSelf: 'flex-end', minHeight: 44 }}>{t('common:actions.close')}</Button>
        </Stack>
      </Popover>
    </>
  );
}
