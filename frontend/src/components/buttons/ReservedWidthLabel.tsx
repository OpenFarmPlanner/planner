import Box from '@mui/material/Box';

interface ReservedWidthLabelProps {
  label: string;
  /** Texts the control can read instead; their widths are kept free. */
  reserve: readonly string[];
}

/** A label as wide as the widest of its variants, so that switching moves nothing. */
export function ReservedWidthLabel({ label, reserve }: ReservedWidthLabelProps) {
  return (
    <Box component="span" sx={{ display: 'grid', justifyItems: 'center', '& > span': { gridArea: '1 / 1' } }}>
      {reserve.map((text, index) => (
        <Box key={index} component="span" aria-hidden="true" sx={{ visibility: 'hidden' }}>{text}</Box>
      ))}
      <span>{label}</span>
    </Box>
  );
}
