import { useId, useState } from 'react';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import { IconButton, Menu, MenuItem } from '@mui/material';
import { useTranslation } from '../i18n';

export function CropRowActionsMenu({ name, onSelect, expanded, onToggle, libraryLabel, onLibraryAction }: {
  name: string;
  onSelect?: () => void;
  expanded?: boolean;
  onToggle?: () => void;
  libraryLabel?: string;
  onLibraryAction?: () => void;
}) {
  const { t } = useTranslation(['common', 'crops']);
  const triggerId = useId();
  const menuId = useId();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);

  const run = (action: () => void) => {
    setAnchor(null);
    action();
  };
  if (!onSelect && !onToggle && !onLibraryAction) return null;

  return (
    <>
      <IconButton
        id={triggerId}
        aria-label={`${t('actions.moreActions')} — ${name}`}
        aria-haspopup="menu"
        aria-expanded={Boolean(anchor)}
        aria-controls={anchor ? menuId : undefined}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          setAnchor(event.currentTarget);
        }}
        sx={{ width: { xs: 44, md: 36 }, height: { xs: 44, md: 36 }, flexShrink: 0 }}
      >
        <MoreVertIcon fontSize="small" />
      </IconButton>
      {anchor && (
        <Menu
          anchorEl={anchor}
          open
          variant="menu"
          onClose={() => setAnchor(null)}
          onKeyDown={(event) => event.stopPropagation()}
          slotProps={{ list: { id: menuId, 'aria-labelledby': triggerId } }}
        >
          {onSelect && <MenuItem onClick={() => run(onSelect)}>{t('crops:selectCrop')}</MenuItem>}
          {onToggle && (
            <MenuItem onClick={() => run(onToggle)}>
              {t(expanded ? 'crops:hierarchy.collapseCrop' : 'crops:hierarchy.expandCrop')}
            </MenuItem>
          )}
          {onLibraryAction && <MenuItem onClick={() => run(onLibraryAction)}>{libraryLabel}</MenuItem>}
        </Menu>
      )}
    </>
  );
}
