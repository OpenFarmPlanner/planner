import { useId, useState, type ReactNode } from 'react';
import { Accordion, AccordionDetails, AccordionSummary, Box, Typography } from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';

const accordionSx = {
  border: 1, borderColor: 'divider', borderRadius: 1, minWidth: 0, '&::before': { display: 'none' },
} as const;

const detailsSx = {
  display: 'flex', flexDirection: 'column', gap: 1.5, px: 1.5, pt: 1, minWidth: 0,
} as const;

interface HeaderProps {
  id: string;
  'aria-controls': string;
  title: string;
  action?: ReactNode;
}

/** The toggle inside the heading, with the section's own control beside it. */
function SectionHeader({ id, 'aria-controls': controls, title, action }: HeaderProps) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', minWidth: 0, pr: action ? 1.5 : 0 }}>
      <Box
        component="h6"
        sx={{
          m: 0, minWidth: 0, font: 'inherit',
          // An icon stays beside a long title, which wraps; only a wider control moves below it.
          flex: action ? '1 1 10rem' : '1 1 auto',
          maxWidth: action ? 'max-content' : 'none',
        }}
      >
        <AccordionSummary
          id={id}
          aria-controls={controls}
          data-crop-form-section-toggle
          expandIcon={<ExpandMoreIcon />}
          sx={{ minHeight: 48, pl: 1.5, pr: action ? 0.5 : 1.5, '& .MuiAccordionSummary-content': { my: 1, minWidth: 0 } }}
        >
          <Typography variant="h6" component="span" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
            {title}
          </Typography>
        </AccordionSummary>
      </Box>
      {action}
    </Box>
  );
}

interface CropFormSectionProps {
  title: string;
  /** Whether any field of the section shows a value. */
  hasContent: boolean;
  action?: ReactNode;
  children: ReactNode;
}

/**
 * An optional part of the crop form, closed until the user opens it. It opens
 * by itself when it gets values and never closes by itself. The content stays
 * mounted, so drafts and field errors survive closing it.
 */
export function CropFormSection({ title, hasContent, action, children }: CropFormSectionProps) {
  const id = useId();
  const [expanded, setExpanded] = useState(hasContent);
  const [hadContent, setHadContent] = useState(hasContent);
  if (hasContent !== hadContent) {
    setHadContent(hasContent);
    if (hasContent) setExpanded(true);
  }
  return (
    <Accordion
      data-crop-form-section
      expanded={expanded}
      onChange={(_event, next) => setExpanded(next)}
      disableGutters
      elevation={0}
      slots={{ heading: 'div' }}
      // Opens at once, so a field revealed for a link or an error can be scrolled to.
      slotProps={{ transition: { timeout: 0 } }}
      sx={accordionSx}
    >
      <SectionHeader id={`${id}-header`} aria-controls={`${id}-content`} title={title} action={action} />
      <AccordionDetails sx={detailsSx}>{children}</AccordionDetails>
    </Accordion>
  );
}
