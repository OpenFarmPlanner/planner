import { renderHook, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { detectManualInstallPlatform, isPhoneOrTablet } from '../devicePlatform';
import { startInstallPromptCapture } from '../installPromptStore';
import { usePwaInstall } from '../usePwaInstall';

const PHONE_USER_AGENT = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/130.0.0.0 Mobile Safari/537.36';

function setMatchMedia({ standalone = false, coarsePointer = true } = {}): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('display-mode: standalone') ? standalone : coarsePointer,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function setIosUserAgent(isIos: boolean): void {
  Object.defineProperty(window.navigator, 'userAgent', {
    configurable: true,
    value: isIos ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' : PHONE_USER_AGENT,
  });
}

function setDevice(userAgent: string, maxTouchPoints: number, coarsePointer: boolean): void {
  Object.defineProperty(window.navigator, 'userAgent', { configurable: true, value: userAgent });
  Object.defineProperty(window.navigator, 'maxTouchPoints', { configurable: true, value: maxTouchPoints });
  setMatchMedia({ coarsePointer });
}

function setStandalone(value: boolean): void {
  setMatchMedia({ standalone: value });
}

function createBeforeInstallPromptEvent(outcome: 'accepted' | 'dismissed' = 'accepted') {
  const event = new Event('beforeinstallprompt', { cancelable: true }) as Event & {
    prompt: () => Promise<void>;
    userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  };
  event.prompt = vi.fn().mockResolvedValue(undefined);
  event.userChoice = Promise.resolve({ outcome, platform: 'web' });
  return event;
}

let stopCapture = (): void => {};

beforeEach(() => {
  setStandalone(false);
  setIosUserAgent(false);
  Object.defineProperty(window.navigator, 'maxTouchPoints', { configurable: true, value: 5 });
  window.history.replaceState(null, '', '/');
  stopCapture = startInstallPromptCapture();
});

afterEach(() => {
  stopCapture();
  vi.restoreAllMocks();
});

describe('usePwaInstall', () => {
  it('reports not installable until beforeinstallprompt fires', () => {
    const { result } = renderHook(() => usePwaInstall());

    expect(result.current.mode).toBe('unavailable');
  });

  it('captures beforeinstallprompt, suppressing the browser-native mini-infobar', () => {
    const { result } = renderHook(() => usePwaInstall());
    const event = createBeforeInstallPromptEvent();
    const preventDefault = vi.spyOn(event, 'preventDefault');

    act(() => {
      window.dispatchEvent(event);
    });

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(result.current.mode).toBe('native');
  });

  it('shows the captured prompt and reports acceptance', async () => {
    const { result } = renderHook(() => usePwaInstall());
    const event = createBeforeInstallPromptEvent('accepted');

    act(() => {
      window.dispatchEvent(event);
    });

    let accepted: boolean | undefined;
    await act(async () => {
      accepted = await result.current.promptInstall();
    });

    expect(event.prompt).toHaveBeenCalledTimes(1);
    expect(accepted).toBe(true);
    // Spent: the browser will not re-fire the event for the same prompt.
    expect(result.current.mode).toBe('unavailable');
  });

  it('reports dismissal without leaving the prompt available for a retry', async () => {
    const { result } = renderHook(() => usePwaInstall());
    const event = createBeforeInstallPromptEvent('dismissed');

    act(() => {
      window.dispatchEvent(event);
    });

    let accepted: boolean | undefined;
    await act(async () => {
      accepted = await result.current.promptInstall();
    });

    expect(accepted).toBe(false);
    expect(result.current.mode).toBe('unavailable');
  });

  it('does nothing when asked to prompt with no captured event', async () => {
    const { result } = renderHook(() => usePwaInstall());

    const accepted = await result.current.promptInstall();

    expect(accepted).toBe(false);
  });

  it('marks the app installed once appinstalled fires, clearing any pending prompt', () => {
    const { result } = renderHook(() => usePwaInstall());

    act(() => {
      window.dispatchEvent(createBeforeInstallPromptEvent());
    });
    expect(result.current.mode).toBe('native');

    act(() => {
      window.dispatchEvent(new Event('appinstalled'));
    });

    expect(result.current.mode).toBe('unavailable');
  });

  it('reports already installed when launched standalone', () => {
    setStandalone(true);

    const { result } = renderHook(() => usePwaInstall());

    expect(result.current.mode).toBe('unavailable');
  });

  it('falls back to manual iOS instructions, as iOS never fires beforeinstallprompt', () => {
    setIosUserAgent(true);

    const { result } = renderHook(() => usePwaInstall());

    expect(result.current.mode).toBe('manual-ios');
  });

  it('reports unavailable on iOS once launched standalone', () => {
    setIosUserAgent(true);
    setStandalone(true);

    const { result } = renderHook(() => usePwaInstall());

    expect(result.current.mode).toBe('unavailable');
  });

  it('keeps an event that arrived before any page used the hook', () => {
    window.history.replaceState(null, '', '/manual');
    const event = createBeforeInstallPromptEvent();
    const preventDefault = vi.spyOn(event, 'preventDefault');
    window.dispatchEvent(event);

    const { result } = renderHook(() => usePwaInstall());

    expect(result.current.mode).toBe('native');
    // No button on that page, so the browser's own hint stays.
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it.each(['/', '/en', '/fr/'])('suppresses the browser hint on the home page %s', (path) => {
    window.history.replaceState(null, '', path);
    const event = createBeforeInstallPromptEvent();
    const preventDefault = vi.spyOn(event, 'preventDefault');

    window.dispatchEvent(event);

    expect(preventDefault).toHaveBeenCalledTimes(1);
  });

  it('keeps the prompt when the button is left and shown again', () => {
    const first = renderHook(() => usePwaInstall());
    act(() => {
      window.dispatchEvent(createBeforeInstallPromptEvent());
    });
    first.unmount();

    const { result } = renderHook(() => usePwaInstall());

    expect(result.current.mode).toBe('native');
  });

  it('keeps a new offer that the browser makes while the used one is still open', async () => {
    const { result } = renderHook(() => usePwaInstall());
    const used = createBeforeInstallPromptEvent('dismissed');
    used.prompt = vi.fn().mockImplementation(async () => {
      window.dispatchEvent(createBeforeInstallPromptEvent());
    });
    act(() => {
      window.dispatchEvent(used);
    });

    await act(async () => {
      await result.current.promptInstall();
    });

    expect(result.current.mode).toBe('native');
  });

  it.each([
    ['desktop Chrome', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0 Safari/537.36', 0, false],
    ['a touchscreen laptop', 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0.0.0 Safari/537.36', 10, false],
  ])('leaves %s untouched', (_label, userAgent, maxTouchPoints, coarsePointer) => {
    setDevice(userAgent, maxTouchPoints, coarsePointer);
    const event = createBeforeInstallPromptEvent();
    const preventDefault = vi.spyOn(event, 'preventDefault');

    window.dispatchEvent(event);
    const { result } = renderHook(() => usePwaInstall());

    expect(preventDefault).not.toHaveBeenCalled();
    expect(result.current.mode).toBe('unavailable');
  });
});

const USER_AGENTS = {
  iphoneSafari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.6723.90 Mobile/15E148 Safari/604.1',
  iphoneFirefox: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/132.0 Mobile/15E148 Safari/605.1.15',
  ipadLegacy: 'Mozilla/5.0 (iPad; CPU OS 12_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/12.1.2 Mobile/15E148 Safari/604.1',
  macSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
  androidFirefox: 'Mozilla/5.0 (Android 14; Mobile; rv:132.0) Gecko/132.0 Firefox/132.0',
  androidChrome: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
  androidSamsung: 'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
  desktopFirefox: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0',
  linuxFirefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0',
  desktopChrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
};

describe('detectManualInstallPlatform', () => {
  it.each([
    ['iPhone Safari', USER_AGENTS.iphoneSafari, 0],
    ['iPhone Chrome', USER_AGENTS.iphoneChrome, 5],
    ['iPhone Firefox', USER_AGENTS.iphoneFirefox, 5],
    ['legacy iPad user agent', USER_AGENTS.ipadLegacy, 5],
    ['iPadOS reporting a Mac user agent with touch', USER_AGENTS.macSafari, 5],
  ])('detects iOS/iPadOS: %s', (_label, userAgent, maxTouchPoints) => {
    expect(detectManualInstallPlatform({ userAgent, maxTouchPoints, hasCoarsePointer: false })).toBe('manual-ios');
  });

  it('detects Firefox on Android', () => {
    expect(detectManualInstallPlatform({ userAgent: USER_AGENTS.androidFirefox, maxTouchPoints: 5, hasCoarsePointer: true }))
      .toBe('manual-firefox-android');
  });

  it.each([
    ['Chrome on Android (native prompt)', USER_AGENTS.androidChrome, 5],
    ['Samsung Internet (native prompt)', USER_AGENTS.androidSamsung, 5],
    ['desktop Safari on a Mac without touch', USER_AGENTS.macSafari, 0],
    ['desktop Firefox on Windows', USER_AGENTS.desktopFirefox, 0],
    ['desktop Firefox on Linux with a touchscreen', USER_AGENTS.linuxFirefox, 10],
    ['desktop Chrome', USER_AGENTS.desktopChrome, 0],
  ])('offers no manual fallback for %s', (_label, userAgent, maxTouchPoints) => {
    expect(detectManualInstallPlatform({ userAgent, maxTouchPoints, hasCoarsePointer: false })).toBeNull();
  });
});

describe('isPhoneOrTablet', () => {
  const linuxChrome = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
  const windowsChrome = USER_AGENTS.desktopChrome;

  it.each([
    ['an iPhone', USER_AGENTS.iphoneSafari, 5, true],
    ['an Android phone', USER_AGENTS.androidChrome, 5, true],
    ['an Android tablet in landscape', 'Mozilla/5.0 (Linux; Android 14; SM-X710) Chrome/130.0.0.0 Safari/537.36', 5, true],
    ['an Android tablet with a desktop user agent', linuxChrome, 5, true],
    ['an iPad with a Mac user agent', USER_AGENTS.macSafari, 5, true],
  ])('counts %s', (_label, userAgent, maxTouchPoints, hasCoarsePointer) => {
    expect(isPhoneOrTablet({ userAgent, maxTouchPoints, hasCoarsePointer })).toBe(true);
  });

  it.each([
    ['a Linux touchscreen laptop', linuxChrome, 10, false],
    ['a Windows touchscreen laptop', windowsChrome, 10, false],
    ['a Windows touch device without keyboard', windowsChrome, 10, true],
    // The rule never looks at the window width.
    ['a narrow desktop window', windowsChrome, 0, false],
    ['a Mac', USER_AGENTS.macSafari, 0, false],
  ])('does not count %s', (_label, userAgent, maxTouchPoints, hasCoarsePointer) => {
    expect(isPhoneOrTablet({ userAgent, maxTouchPoints, hasCoarsePointer })).toBe(false);
  });
});
