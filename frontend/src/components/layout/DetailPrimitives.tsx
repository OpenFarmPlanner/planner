import type { ReactNode } from 'react';
import { Box, Divider, Stack, Typography } from '@mui/material';
import { varietySpecificValueHighlightSx } from '../../crops/varietyValueAccent';
import { FieldInfoIcon } from '../../crops/FieldInfoIcon';

export interface DetailRowProps {
  label: string;
  value: ReactNode;
  source?: 'fromCrop' | 'ownValue' | null;
  /** Secondary line under the value, e.g. inherited origin. */
  caption?: ReactNode;
  /** Compact trailing control directly next to the label (e.g. provenance icon for multi-line blocks). */
  labelEndAdornment?: ReactNode;
  /** Compact trailing control directly next to the value (e.g. field provenance status icon). */
  valueEndAdornment?: ReactNode;
  /** Short explanation of the label, shown in an info tooltip next to it. */
  info?: string;
  testId?: string;
}

/** Label/value pair of a detail section (crop library, growing-area details). */
export function DetailRow({
  label,
  value,
  source = null,
  caption = null,
  labelEndAdornment = null,
  valueEndAdornment = null,
  info,
  testId,
}: DetailRowProps) {
  const ownValueSx = source === 'ownValue' ? varietySpecificValueHighlightSx : undefined;
  const labelElement = (
    <Typography variant="body2" color="text.secondary" sx={{ display: 'block' }}>
      {label}
      {info ? <>{' '}<FieldInfoIcon title={info} /></> : null}
    </Typography>
  );
  const valueElement = (
    <Typography variant="body1" sx={[{ overflowWrap: 'anywhere' }, ...(ownValueSx ? [ownValueSx] : [])]}>
      {value}
    </Typography>
  );

  return (
    <Box data-testid={testId}>
      {labelEndAdornment ? (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap' }}>
          {labelElement}
          {labelEndAdornment}
        </Box>
      ) : (
        labelElement
      )}
      {valueEndAdornment ? (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
          {valueElement}
          {valueEndAdornment}
        </Box>
      ) : (
        valueElement
      )}
      {caption ? (
        typeof caption === 'string' ? (
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
            {caption}
          </Typography>
        ) : (
          <Box sx={{ mt: 0.25 }}>{caption}</Box>
        )
      ) : null}
    </Box>
  );
}

export interface DetailSectionProps {
  title: string;
  /** Compact trailing control rendered next to the section heading (e.g. section provenance icon). */
  titleEndAdornment?: ReactNode;
  children: ReactNode;
  outlined?: boolean;
  showHeaderDivider?: boolean;
}

export function DetailSection({
  title,
  titleEndAdornment = null,
  children,
  outlined = false,
  showHeaderDivider = false,
}: DetailSectionProps) {
  const titleElement = titleEndAdornment ? (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap', mb: showHeaderDivider ? 0 : 0.75 }}>
      <Typography variant="h6">
        {title}
      </Typography>
      {titleEndAdornment}
    </Box>
  ) : (
    <Typography variant="h6" gutterBottom={!showHeaderDivider}>
      {title}
    </Typography>
  );

  return (
    <Box sx={outlined ? { p: { xs: 1.25, sm: 2 }, border: '1px solid', borderColor: 'divider', borderRadius: 2 } : undefined}>
      {showHeaderDivider ? (
        <Stack spacing={2}>
          <Box>
            {titleElement}
            <Divider />
          </Box>
          <Box>{children}</Box>
        </Stack>
      ) : (
        <>
          {titleElement}
          {children}
        </>
      )}
    </Box>
  );
}

export function DetailGrid({ children, mobileColumns = 1 }: { children: ReactNode; mobileColumns?: 1 | 2 }) {
  return (
    <Box sx={{ display: 'grid',
      gridTemplateColumns: { xs: mobileColumns === 2 ? 'repeat(2, minmax(0, 1fr))' : '1fr', sm: 'repeat(3, minmax(0, 1fr))' },
      gap: 2 }}>
      {children}
    </Box>
  );
}
