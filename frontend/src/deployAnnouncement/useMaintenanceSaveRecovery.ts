import { useState, type ReactNode } from 'react';
import { useTranslation } from '../i18n';
import { useDeployStatus } from './deployStatusStore';

/**
 * Checks whether a displayed error string is the deploy write-lock refusal
 * (`common:errors.maintenanceSave`), either standalone or as the detail line of
 * a `GraphicSaveError` message (`headline\ndetail`).
 */
export function isMaintenanceSaveText(message: ReactNode, refusalText: string): boolean {
  if (typeof message !== 'string' || !refusalText) return false;
  return message === refusalText || message.endsWith(`\n${refusalText}`);
}

/**
 * Tracks a displayed save-refusal message and flips it to the localized
 * "You can save now." message once the backend write lock ends (#3155).
 *
 * Nothing is saved automatically: the input stays untouched and the save
 * button stays enabled as today.
 */
export function useMaintenanceSaveRecovery<T extends ReactNode>(message: T): {
  message: T | string;
  recovered: boolean;
} {
  const { t } = useTranslation('common');
  const refusalText = t('errors.maintenanceSave');
  const isRefusal = isMaintenanceSaveText(message, refusalText);
  const { unlockSeq } = useDeployStatus();

  const [tracked, setTracked] = useState<{ message: ReactNode; capturedUnlockSeq: number } | null>(null);

  if (!isRefusal) {
    if (tracked !== null) setTracked(null);
    return { message, recovered: false };
  }

  if (tracked === null || tracked.message !== message) {
    setTracked({ message, capturedUnlockSeq: unlockSeq });
    return { message, recovered: false };
  }

  if (unlockSeq > tracked.capturedUnlockSeq) {
    return { message: t('errors.maintenanceSaveRecovered'), recovered: true };
  }

  return { message, recovered: false };
}
