import { Box, Button, Stack, Typography } from '@mui/material';
import RefreshIcon from '@mui/icons-material/Refresh';
import { useTranslation } from '../../i18n';
import { reloadForManualRecovery } from '../../runtime/chunkLoadErrors';

export type RuntimeErrorSurface = 'page' | 'content';

export interface RuntimeErrorSecondaryAction {
  label: string;
  href: string;
}

type RuntimeErrorStateProps =
  | {
      variant: 'applicationUpdated' | 'routeError';
      surface?: RuntimeErrorSurface;
      secondaryAction?: RuntimeErrorSecondaryAction;
    }
  | {
      variant: 'serverUnavailable';
      onRetry: () => void;
      surface?: RuntimeErrorSurface;
    };

function getMessageKey(
  variant: RuntimeErrorStateProps['variant'],
  surface: RuntimeErrorSurface,
): string {
  if (variant === 'applicationUpdated') {
    return 'runtime.applicationUpdatedFallback';
  }
  if (variant === 'serverUnavailable') {
    return 'runtime.serverUnavailable';
  }
  return surface === 'content' ? 'runtime.sectionErrorFallback' : 'runtime.routeErrorFallback';
}

export default function RuntimeErrorState(props: RuntimeErrorStateProps) {
  const { t } = useTranslation('common');
  const surface = props.surface ?? 'page';
  const isRetry = props.variant === 'serverUnavailable';
  const secondaryAction = 'secondaryAction' in props ? props.secondaryAction : undefined;

  return (
    <Box
      sx={
        surface === 'content'
          ? {
              display: 'grid',
              placeItems: 'center',
              flex: 1,
              minHeight: 'min(360px, 55vh)',
              py: { xs: 3, sm: 5 },
              px: 2,
            }
          : {
              minHeight: '100vh',
              display: 'grid',
              placeItems: 'center',
              p: 2,
            }
      }
    >
      <Stack spacing={2} sx={{ maxWidth: 480, alignItems: 'center' }}>
        <Typography variant="body2" color="text.secondary" sx={{ textAlign: 'center' }}>
          {t(getMessageKey(props.variant, surface))}
        </Typography>
        <Stack
          direction={{ xs: 'column', sm: 'row' }}
          spacing={1.5}
          sx={{ alignItems: 'center', justifyContent: 'center' }}
        >
          <Button
            variant="contained"
            startIcon={<RefreshIcon />}
            onClick={isRetry ? props.onRetry : () => reloadForManualRecovery()}
          >
            {t(isRetry ? 'runtime.retryAction' : 'runtime.reloadAction')}
          </Button>
          {secondaryAction && (
            <Button
              component="a"
              href={secondaryAction.href}
              variant="outlined"
            >
              {secondaryAction.label}
            </Button>
          )}
        </Stack>
      </Stack>
    </Box>
  );
}
