import { useCallback, useState, useSyncExternalStore } from 'react';
import { detectManualInstallPlatform, readPlatformSignals, type ManualInstallPlatform } from './devicePlatform';
import {
  discardInstallPrompt,
  getInstallPromptState,
  getServerInstallPromptState,
  subscribeInstallPrompt,
} from './installPromptStore';

export type PwaInstallMode = 'native' | ManualInstallPlatform | 'unavailable';

function isRunningStandalone(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  // iOS Safari has no `display-mode` media feature; it exposes this
  // non-standard navigator flag instead once launched from the home screen.
  const iosStandalone = (window.navigator as Navigator & { standalone?: boolean }).standalone;
  const isStandaloneDisplayMode = typeof window.matchMedia === 'function'
    && window.matchMedia('(display-mode: standalone)').matches;
  return isStandaloneDisplayMode || iosStandalone === true;
}

interface UsePwaInstallResult {
  /**
   * `native`: `promptInstall` shows the browser's dialog. `manual-*`: the
   * caller shows platform-specific instructions. `unavailable`: installed
   * already, or nothing to offer.
   */
  mode: PwaInstallMode;
  /** Shows the native install prompt. Resolves to whether the user accepted it; does nothing if none is available. */
  promptInstall: () => Promise<boolean>;
}

/**
 * Tracks installability for a manual "Install app" affordance (the landing
 * page's CTA), on top of the browser's own install UI. The browser's offer is
 * captured by `installPromptStore`, which also limits it to phones and tablets.
 */
export function usePwaInstall(): UsePwaInstallResult {
  const { deferredPrompt, isInstalled: wasInstalled } = useSyncExternalStore(
    subscribeInstallPrompt,
    getInstallPromptState,
    getServerInstallPromptState,
  );
  const [isStandalone] = useState(isRunningStandalone);
  const [manualPlatform] = useState(() => detectManualInstallPlatform(readPlatformSignals()));

  const promptInstall = useCallback(async (): Promise<boolean> => {
    if (!deferredPrompt) {
      return false;
    }

    try {
      await deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      return outcome === 'accepted';
    } finally {
      // Spent either way: a prompt can only be shown once.
      discardInstallPrompt(deferredPrompt);
    }
  }, [deferredPrompt]);

  let mode: PwaInstallMode = 'unavailable';
  if (!isStandalone && !wasInstalled) {
    mode = deferredPrompt ? 'native' : manualPlatform ?? 'unavailable';
  }

  return { mode, promptInstall };
}
