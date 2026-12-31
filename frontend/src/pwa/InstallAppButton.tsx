import { useState } from 'react';
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography,
  type SxProps,
  type Theme,
} from '@mui/material';
import InstallMobileIcon from '@mui/icons-material/InstallMobile';
import { useTranslation } from '../i18n';
import type { ManualInstallPlatform } from './devicePlatform';
import { usePwaInstall } from './usePwaInstall';

interface InstallAppButtonProps {
  sx?: SxProps<Theme>;
}

const MANUAL_INSTRUCTION_KEYS: Record<ManualInstallPlatform, 'firefoxAndroid' | 'ios'> = {
  'manual-firefox-android': 'firefoxAndroid',
  'manual-ios': 'ios',
};

/**
 * The landing page's install CTA, on top of the browser's own (easy to miss)
 * install UI. Offered on phones and tablets only, whatever the window width;
 * renders nothing once the app is installed or without a way to install it.
 */
export function InstallAppButton({ sx }: InstallAppButtonProps) {
  const { t } = useTranslation('home');
  const { mode, promptInstall } = usePwaInstall();
  const [showInstructions, setShowInstructions] = useState(false);

  if (mode === 'unavailable') {
    return null;
  }

  const handleClick = (): void => {
    if (mode === 'native') {
      void promptInstall();
      return;
    }

    setShowInstructions(true);
  };

  return (
    <>
      <Button
        variant="outlined"
        size="large"
        startIcon={<InstallMobileIcon />}
        onClick={handleClick}
        sx={sx}
      >
        {t('landing.actions.installApp')}
      </Button>
      {mode !== 'native' && (
        <Dialog open={showInstructions} onClose={() => setShowInstructions(false)} maxWidth="xs" fullWidth>
          <DialogTitle>{t('landing.installManual.title')}</DialogTitle>
          <DialogContent>
            <Typography variant="body2">{t(`landing.installManual.${MANUAL_INSTRUCTION_KEYS[mode]}`)}</Typography>
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setShowInstructions(false)}>{t('landing.installManual.dismiss')}</Button>
          </DialogActions>
        </Dialog>
      )}
    </>
  );
}
