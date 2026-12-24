import { Stack, Table, TableBody, TableCell, TableHead, TableRow, Typography } from '@mui/material';
import type { PublicCropSpeciesCorrectionReview } from '../../api/types';
import { useTranslation } from '../../i18n';

const PREFIX = 'library.moderation.contributions.speciesCorrection';

/**
 * Old and new crop species of a prepared species correction and the entry
 * name it results in (#2931), as the single and the package review show it.
 */
export default function SpeciesCorrectionSummary({
  correction,
}: {
  correction: PublicCropSpeciesCorrectionReview;
}) {
  const { t } = useTranslation('crops');
  const rows: Array<[string, string, string]> = [
    [
      t(`${PREFIX}.species`),
      correction.from_species?.name ?? t(`${PREFIX}.none`),
      correction.to_species?.name ?? t(`${PREFIX}.none`),
    ],
  ];
  if (correction.variety_changed) {
    rows.push([
      t(`${PREFIX}.variety`),
      correction.variety_from || t(`${PREFIX}.none`),
      correction.variety_to || t(`${PREFIX}.none`),
    ]);
  }
  rows.push([t(`${PREFIX}.entryName`), correction.name_from, correction.resulting_name]);
  return (
    <Stack spacing={1} data-testid="species-correction-summary">
      <Table size="small" aria-label={t(`${PREFIX}.title`)}>
        <TableHead>
          <TableRow>
            <TableCell />
            <TableCell>{t(`${PREFIX}.before`)}</TableCell>
            <TableCell>{t(`${PREFIX}.after`)}</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map(([label, before, after]) => (
            <TableRow key={label}>
              <TableCell component="th" scope="row">{label}</TableCell>
              <TableCell sx={{ overflowWrap: 'anywhere' }}>{before}</TableCell>
              <TableCell sx={{ overflowWrap: 'anywhere' }}>{after}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {correction.note ? (
        <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          {t(`${PREFIX}.note`, { note: correction.note })}
        </Typography>
      ) : null}
    </Stack>
  );
}
