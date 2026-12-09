import { IconButton } from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import { MORE_MENU_BUTTON_SX } from './topbarMenuStyles';

interface GlobalSearchButtonProps {
  label: string;
  size: number;
  onOpen: () => void;
}

/**
 * Opens the global search from the topbar. Deliberately without a tooltip
 * (owner decision in #2369): the shortcuts are listed inside the search and
 * in the shortcut overview, and exposed to assistive technology here.
 */
export function GlobalSearchButton({ label, size, onOpen }: GlobalSearchButtonProps) {
  return (
    <IconButton
      aria-label={label}
      aria-haspopup="dialog"
      aria-keyshortcuts="Control+K Alt+K"
      data-testid="global-search-button"
      onClick={onOpen}
      size="small"
      sx={{ ...MORE_MENU_BUTTON_SX, width: size, height: size, flexShrink: 0 }}
    >
      <SearchIcon />
    </IconButton>
  );
}
