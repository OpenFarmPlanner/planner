import { Alert, Stack, Typography } from '@mui/material';
import { useTranslation } from '../i18n';
import type { ImportUndoIssue } from '../api/types';

const ISSUE_MESSAGE_KEYS: Record<string, string> = {
  later_edit: 'history.import.laterEdit',
  unavailable_state: 'history.import.unavailableState',
  dependent_data: 'history.import.dependentData',
  inherited_values: 'history.import.inheritedValues',
};

// An unknown code keeps its kind: a conflict still reads as blocking, a warning does not.
const FALLBACK_MESSAGE_KEYS = {
  conflict: 'history.import.dependentData',
  warning: 'history.import.otherWarning',
} as const;

interface ImportUndoIssueAlertsProps {
  issues: ImportUndoIssue[];
  kind: keyof typeof FALLBACK_MESSAGE_KEYS;
  /** Name for an issue the server sent without one. */
  resolveName?: (issue: ImportUndoIssue) => string | null | undefined;
}

/** One warning alert per issue code of a selective import undo, naming the records concerned. */
export function ImportUndoIssueAlerts({ issues, kind, resolveName }: ImportUndoIssueAlertsProps) {
  const { t } = useTranslation('crops');
  const codes = [...new Set(issues.map(issue => issue.code))];
  return codes.map(code => {
    const names = [...new Set(issues.filter(issue => issue.code === code)
      .map(issue => issue.object_display_name || resolveName?.(issue))
      .filter((name): name is string => Boolean(name)))];
    return <Alert severity="warning" key={code}>
      <Typography variant="body2">{t(ISSUE_MESSAGE_KEYS[code] ?? FALLBACK_MESSAGE_KEYS[kind])}</Typography>
      {names.length ? <Stack component="ul" spacing={0.5} sx={{ pl: 2, mb: 0 }}>
        {names.map(name => <Typography component="li" variant="body2" key={name} sx={{ overflowWrap: 'anywhere' }}>{name}</Typography>)}
      </Stack> : null}
    </Alert>;
  });
}
