import { Box } from '@mui/material';
import type { Crop } from '../../api/types';
import type { TFunction } from 'i18next';
import { LazyRichTextEditor } from '../../components/data-grid/LazyRichTextEditor';
import type { GetLibraryFieldPinProps } from '../libraryFieldPinProps';

interface NotesSectionProps {
  formData: Partial<Crop>;
  errors: Record<string, string>;
  onChange: <K extends keyof Crop>(name: K, value: Crop[K]) => void;
  t: TFunction;
  label?: string;
  getFieldPinProps?: GetLibraryFieldPinProps;
}

export function NotesSection({ formData, onChange, t, label, getFieldPinProps }: NotesSectionProps) {
  const editorLabel = label ?? t('form.notes');
  // The rich-text editor has no adornment slot: the caller puts the pin button beside the heading.
  const notesPin = getFieldPinProps?.('notes');

  return (
    <Box sx={{ minWidth: 0 }}>
      <Box
        sx={notesPin?.pinned ? {
          border: 2,
          borderColor: 'libraryLocal.main',
          borderRadius: 1,
        } : undefined}
      >
        <LazyRichTextEditor
          value={formData.notes ?? ''}
          onChange={(markdown) => onChange('notes', markdown)}
          autoFocus={false}
          ariaLabel={editorLabel}
        />
      </Box>
    </Box>
  );
}
