import { Box, Divider, Paper, Stack, Typography } from '@mui/material';
import type { PublicCropModeratorNote } from '../../api/types';

export interface ModeratorGeneralNotesBoxProps {
  /** General moderator notes paired with the fields each note applies to (#3361, #3432). */
  notes?: readonly PublicCropModeratorNote[];
  /** Fields currently visible in the list below; notes whose fields are all hidden are omitted. */
  visibleFields?: ReadonlySet<string>;
  /** Total number of marked/not-accepted visible values, to decide whether field labels are needed. */
  markedCount: number;
  /** Short caption heading above the note(s). */
  heading: string;
  /** Formats a backend field name to the label used in the list below. */
  formatFieldLabel: (field: string) => string;
  /** `data-testid` on the outer Paper container. */
  containerTestId: string;
  /** Prefix for per-entry (`${prefix}-${index}`) and field-list (`${prefix}-fields-${index}`) test IDs. */
  entryTestIdPrefix: string;
}

/**
 * Displays general moderator notes from earlier declined contributions once
 * above a list of values, shared between the contributor's sync/update dialogs
 * (#3361) and the moderator's review dialog (#3432).
 */
export function ModeratorGeneralNotesBox({
  notes,
  visibleFields,
  markedCount,
  heading,
  formatFieldLabel,
  containerTestId,
  entryTestIdPrefix,
}: ModeratorGeneralNotesBoxProps) {
  const visibleNotes = (notes ?? [])
    .map((entry) => ({
      note: entry.note.trim(),
      fields: visibleFields ? entry.fields.filter((field) => visibleFields.has(field)) : entry.fields,
    }))
    .filter((entry) => entry.note !== '' && entry.fields.length > 0);

  if (visibleNotes.length === 0) {
    return null;
  }

  const showFields = visibleNotes.length > 1
    || (markedCount > 0 && visibleNotes.some((entry) => entry.fields.length < markedCount));

  return (
    <Paper
      variant="outlined"
      data-testid={containerTestId}
      sx={{ p: 1.5, borderRadius: 1, bgcolor: 'action.hover', minWidth: 0 }}
    >
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>
        {heading}
      </Typography>
      <Stack spacing={1} divider={<Divider flexItem />}>
        {visibleNotes.map((entry, index) => (
          <Box
            key={`${entry.note}-${entry.fields.join(',')}`}
            data-testid={`${entryTestIdPrefix}-${index}`}
            sx={{ minWidth: 0 }}
          >
            {showFields ? (
              <Typography
                variant="caption"
                color="text.secondary"
                data-testid={`${entryTestIdPrefix}-fields-${index}`}
                sx={{ display: 'block', fontWeight: 600, overflowWrap: 'anywhere', mb: 0.25 }}
              >
                {[...new Set(entry.fields.map(formatFieldLabel))].join(', ')}
              </Typography>
            ) : null}
            <Typography
              variant="body2"
              sx={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}
            >
              {entry.note}
            </Typography>
          </Box>
        ))}
      </Stack>
    </Paper>
  );
}
