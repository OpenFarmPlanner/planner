import CloseIcon from '@mui/icons-material/Close';
import {
  Box,
  Dialog,
  DialogContent,
  Divider,
  IconButton,
  Popover,
  Stack,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import { useTranslation } from '../i18n';

interface ProjectRolePermissionsOverviewProps {
  open: boolean;
  anchorEl: HTMLElement | null;
  id: string;
  onClose: () => void;
}

/**
 * Compact on-demand comparison of Member and Admin permissions for a project.
 * Renders as a Popover on desktop and a full-screen Dialog on narrow phones or
 * short phone landscape viewports.
 */
export function ProjectRolePermissionsOverview({
  open,
  anchorEl,
  id,
  onClose,
}: ProjectRolePermissionsOverviewProps) {
  const { t } = useTranslation(['projectInvitations', 'common']);
  const theme = useTheme();
  const isNarrow = useMediaQuery(theme.breakpoints.down('sm'));
  const isShortLandscape = useMediaQuery('(max-width: 900px) and (max-height: 500px)');
  const fullScreen = isNarrow || isShortLandscape;
  const titleId = `${id}-title`;

  const memberItems = [
    t('roles.memberPermissions.data'),
    t('roles.memberPermissions.workspace'),
  ];
  const adminItems = [
    t('roles.adminPermissions.settings'),
    t('roles.adminPermissions.members'),
    t('roles.adminPermissions.history'),
    t('roles.adminPermissions.projectLifecycle'),
  ];

  const header = (
    <Stack
      direction="row"
      spacing={1}
      sx={{ alignItems: 'center', justifyContent: 'space-between', px: 2, py: 1 }}
    >
      <Typography id={titleId} component="h2" variant="subtitle1">
        {t('roles.overviewTitle')}
      </Typography>
      <IconButton
        autoFocus
        onClick={onClose}
        aria-label={t('common:actions.close')}
        sx={{ minWidth: 44, minHeight: 44 }}
      >
        <CloseIcon fontSize="small" />
      </IconButton>
    </Stack>
  );

  const body = (
    <Stack spacing={2}>
      <Box component="section">
        <Typography component="h3" variant="subtitle2" sx={{ mb: 0.75 }}>
          {t('roleMember')}
        </Typography>
        <Stack component="ul" spacing={0.75} sx={{ m: 0, pl: 2.5 }}>
          {memberItems.map((item) => (
            <Typography component="li" variant="body2" key={item}>
              {item}
            </Typography>
          ))}
        </Stack>
      </Box>

      <Box component="section">
        <Typography component="h3" variant="subtitle2" sx={{ mb: 0.5 }}>
          {t('roleAdmin')}
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 0.75 }}>
          {t('roles.adminIncludesMember')}
        </Typography>
        <Stack component="ul" spacing={0.75} sx={{ m: 0, pl: 2.5 }}>
          {adminItems.map((item) => (
            <Typography component="li" variant="body2" key={item}>
              {item}
            </Typography>
          ))}
        </Stack>
      </Box>

      <Divider />

      <Typography component="p" variant="caption" color="text.secondary" sx={{ m: 0 }}>
        {t('roles.scopeNote')}
      </Typography>
    </Stack>
  );

  if (fullScreen) {
    return (
      <Dialog
        fullScreen
        open={open}
        onClose={onClose}
        aria-labelledby={titleId}
        slotProps={{ paper: { id } }}
      >
        {header}
        <DialogContent dividers sx={{ px: 2, py: 2, overflowWrap: 'anywhere' }}>
          {body}
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Popover
      open={open && Boolean(anchorEl)}
      anchorEl={anchorEl}
      onClose={onClose}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
      transformOrigin={{ vertical: 'top', horizontal: 'left' }}
      slotProps={{
        paper: {
          id,
          role: 'dialog',
          'aria-modal': true,
          'aria-labelledby': titleId,
          sx: (currentTheme) => ({
            width: currentTheme.spacing(58),
            maxWidth: `calc(100vw - ${currentTheme.spacing(4)})`,
            maxHeight: `calc(100vh - ${currentTheme.spacing(4)})`,
            overflowY: 'auto',
            overflowWrap: 'anywhere',
          }),
        },
      }}
    >
      {header}
      <Divider />
      <Box sx={{ px: 2, py: 2 }}>{body}</Box>
    </Popover>
  );
}
