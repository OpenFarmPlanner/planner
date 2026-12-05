import { useId, useState, type ReactNode } from 'react';
import { Box, Button, Collapse, type ButtonProps } from '@mui/material';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';

/** A collapsed-by-default section; its content stays mounted, so drafts and errors survive collapsing. */
export function Disclosure({ label, children, buttonProps, expanded, onExpandedChange }: {
  label: string;
  children: ReactNode;
  buttonProps?: Pick<ButtonProps, 'color' | 'sx'>;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const active = expanded ?? open;
  const contentId = useId();
  return (
    <Box>
      <Button type="button" variant="text" size="small" {...buttonProps} aria-expanded={active} aria-controls={contentId}
        endIcon={active ? <ExpandLessIcon /> : <ExpandMoreIcon />} onClick={() => {
          if (onExpandedChange) onExpandedChange(!active);
          else setOpen(!active);
        }}>
        {label}
      </Button>
      <Collapse in={active} id={contentId}><Box sx={{ pt: 1 }}>{children}</Box></Collapse>
    </Box>
  );
}
