import { useId, useState, type ReactNode } from 'react';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlineOutlined';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import { Box, IconButton, ListItemIcon, ListItemText, Menu, MenuItem, Typography } from '@mui/material';
import { AppTooltip } from '../components/AppTooltip';
import { useTranslation } from '../i18n';
import { wideCropDetailList as wideList } from './cropDetailListStyles';

export function CropDetailList({ children }: { children: ReactNode }) {
  return <Box component="ul" role="list" sx={{
    m: 0, p: 0, listStyle: 'none', containerType: 'inline-size',
    '& > li + li': { borderTop: '1px solid', borderColor: 'divider' },
  }}>
    {children}
  </Box>;
}

export interface CropDetailRowAction {
  key: string;
  label: string;
  /** Names the row too, since several rows offer the same action. */
  ariaLabel: string;
  icon: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  destructive?: boolean;
}

/** The "more actions" menu of one entry in a crop detail list. */
export function CropDetailRowMenu({ name, actions, disabled }: {
  name: string; actions: CropDetailRowAction[]; disabled?: boolean;
}) {
  const { t } = useTranslation('common');
  const menuId = useId();
  const buttonId = useId();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const label = t('actions.moreActions');
  return <>
    <AppTooltip title={label}>
      <span>
        <IconButton
          id={buttonId}
          aria-label={`${label} — ${name}`}
          aria-haspopup="menu"
          aria-expanded={Boolean(anchor)}
          aria-controls={anchor ? menuId : undefined}
          disabled={disabled}
          onClick={event => {
            event.currentTarget.focus({ preventScroll: true });
            setAnchor(event.currentTarget);
          }}
          sx={{ width: 44, height: 44 }}
        >
          <MoreVertIcon fontSize="small" />
        </IconButton>
      </span>
    </AppTooltip>
    <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}
      slotProps={{ list: { id: menuId, 'aria-labelledby': buttonId } }}>
      {actions.map(action => (
        <MenuItem key={action.key} aria-label={action.ariaLabel} disabled={action.disabled}
          onClick={() => { setAnchor(null); action.onClick(); }}
          sx={action.destructive ? { color: 'error.main' } : undefined}>
          <ListItemIcon sx={action.destructive ? { color: 'inherit' } : undefined}>{action.icon}</ListItemIcon>
          <ListItemText>{action.label}</ListItemText>
        </MenuItem>
      ))}
    </Menu>
  </>;
}

interface CropDetailListRowProps {
  name: string;
  metadata: ReactNode;
  description?: string;
  editLabel: string;
  deleteLabel: string;
  onEdit: () => void;
  onDelete: () => void;
  disabled?: boolean;
}

export function CropDetailListRow({
  name, metadata, description, editLabel, deleteLabel, onEdit, onDelete, disabled,
}: CropDetailListRowProps) {
  const { t } = useTranslation('common');
  const showDescription = Boolean(description?.trim());
  return (
    <Box component="li" sx={{
      display: 'grid',
      gridTemplateColumns: 'minmax(0, 1fr) auto',
      gridTemplateAreas: showDescription ? '"name actions" "description description" "metadata metadata"' : '"name actions" "metadata metadata"',
      alignItems: 'start',
      columnGap: 1,
      rowGap: 0.25,
      minWidth: 0,
      py: 0.75,
      overflowWrap: 'anywhere',
      [wideList]: {
        gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 2fr) auto',
        gridTemplateAreas: showDescription ? '"name metadata actions" "description description ."' : '"name metadata actions"',
        columnGap: 2,
      },
    }}>
      <Typography variant="subtitle2" sx={{ gridArea: 'name', minWidth: 0, pt: 0.75 }}>
        {name}
      </Typography>
      {showDescription && <Typography variant="body2" sx={{ gridArea: 'description', minWidth: 0, whiteSpace: 'pre-wrap', pb: 0.25 }}>
        {description}
      </Typography>}
      <Box sx={{
        gridArea: 'metadata', minWidth: 0, display: 'grid', gap: 0.5, pb: 0.5,
        [wideList]: { gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 8em), 1fr))', columnGap: 1.5, pt: 0.75 },
      }}>
        {metadata}
      </Box>
      <Box sx={{ gridArea: 'actions' }}>
        <CropDetailRowMenu name={name} disabled={disabled} actions={[
          { key: 'edit', label: t('actions.edit'), ariaLabel: editLabel, icon: <EditOutlinedIcon fontSize="small" />, onClick: onEdit },
          { key: 'delete', label: t('actions.delete'), ariaLabel: deleteLabel, icon: <DeleteOutlineIcon fontSize="small" />, onClick: onDelete, destructive: true },
        ]} />
      </Box>
    </Box>
  );
}
