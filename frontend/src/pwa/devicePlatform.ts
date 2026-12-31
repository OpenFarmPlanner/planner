export type ManualInstallPlatform = 'manual-firefox-android' | 'manual-ios';

export interface PlatformSignals {
  userAgent: string;
  maxTouchPoints: number;
  /** Whether the primary pointer is a finger, as opposed to a mouse or trackpad. */
  hasCoarsePointer: boolean;
}

export function readPlatformSignals(): PlatformSignals {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') {
    return { userAgent: '', maxTouchPoints: 0, hasCoarsePointer: false };
  }
  return {
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
    hasCoarsePointer: typeof window.matchMedia === 'function'
      && window.matchMedia('(pointer: coarse)').matches,
  };
}

// iPadOS 13+ reports a desktop Mac user agent; only touch support tells it apart.
function isIpad({ userAgent, maxTouchPoints }: PlatformSignals): boolean {
  return /ipad/i.test(userAgent) || (/macintosh/i.test(userAgent) && maxTouchPoints > 1);
}

/**
 * Phones and tablets, whatever the window width. Large Android tablets ask for
 * the desktop site with a Linux user agent; a touchscreen laptop sends the same
 * one, but its primary pointer is the mouse or trackpad.
 */
export function isPhoneOrTablet(signals: PlatformSignals): boolean {
  const { userAgent, maxTouchPoints, hasCoarsePointer } = signals;
  if (/android|iphone|ipod/i.test(userAgent) || isIpad(signals)) {
    return true;
  }
  return /x11; linux/i.test(userAgent) && maxTouchPoints > 1 && hasCoarsePointer;
}

/**
 * Platforms that never fire `beforeinstallprompt` but still allow a manual
 * install. Chromium never lands here, so the native branch cannot flicker into
 * the fallback before its event arrives.
 */
export function detectManualInstallPlatform(signals: PlatformSignals): ManualInstallPlatform | null {
  if (/iphone|ipod/i.test(signals.userAgent) || isIpad(signals)) {
    return 'manual-ios';
  }
  if (/android/i.test(signals.userAgent) && /firefox\//i.test(signals.userAgent)) {
    return 'manual-firefox-android';
  }
  return null;
}
