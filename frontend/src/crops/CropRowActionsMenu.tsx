import { useId, useState } from 'react';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import { IconButton, Menu, MenuItem } from '@mui/material';
import { useTranslation } from '../i18n';

export interface CropRowAction {
  label: string;
  run: () => void;
}

export function CropRowActionsMenu({ name, actions }: {
  name: string;
  actions: CropRowAction[];
}) {
  const { t } = useTranslation('common');
  const triggerId = useId();
  const menuId = useId();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);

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
      <Menu
        anchorEl={anchor}
        open={Boolean(anchor)}
        onClose={() => setAnchor(null)}
        onKeyDown={(event) => event.stopPropagation()}
        slotProps={{ list: { id: menuId, 'aria-labelledby': triggerId } }}
      >
        {actions.map((action) => (
          <MenuItem key={action.label} onClick={() => {
            setAnchor(null);
            action.run();
          }}>
            {action.label}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}
