import { toAppRelativePathname } from '../i18n/routeLanguage';
import { findPublicPageVariant } from '../seo/seoConfig';
import { isPhoneOrTablet, readPlatformSignals } from './devicePlatform';

/**
 * Chrome/Edge/Android fire `beforeinstallprompt` and expose this shape; it is
 * not yet part of the DOM lib types.
 */
export interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export interface InstallPromptState {
  deferredPrompt: BeforeInstallPromptEvent | null;
  isInstalled: boolean;
}

const INITIAL_STATE: InstallPromptState = { deferredPrompt: null, isInstalled: false };

let state = INITIAL_STATE;
const listeners = new Set<() => void>();

function setState(next: InstallPromptState): void {
  state = next;
  listeners.forEach((listener) => listener());
}

export function subscribeInstallPrompt(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getInstallPromptState(): InstallPromptState {
  return state;
}

export function getServerInstallPromptState(): InstallPromptState {
  return INITIAL_STATE;
}

/** Drops a used prompt, unless the browser has already offered a new one. */
export function discardInstallPrompt(used: BeforeInstallPromptEvent): void {
  if (state.deferredPrompt === used) {
    setState({ ...state, deferredPrompt: null });
  }
}

// The home page is the only page with our install button.
function isOnPageWithInstallButton(): boolean {
  return findPublicPageVariant(toAppRelativePathname(window.location.pathname))?.page.id === 'home';
}

function handleBeforeInstallPrompt(event: Event): void {
  // Desktop browsers keep their address-bar install icon, untouched.
  if (!isPhoneOrTablet(readPlatformSignals())) {
    return;
  }
  // Elsewhere the browser's own hint stays; the event can still be used later.
  if (isOnPageWithInstallButton()) {
    event.preventDefault();
  }
  setState({ ...state, deferredPrompt: event as BeforeInstallPromptEvent });
}

function handleAppInstalled(): void {
  setState({ deferredPrompt: null, isInstalled: true });
}

/**
 * Listens for the install events. Must run at app start: `beforeinstallprompt`
 * fires once per page load, often before the home page is mounted.
 */
export function startInstallPromptCapture(): () => void {
  window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
  window.addEventListener('appinstalled', handleAppInstalled);
  return () => {
    window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.removeEventListener('appinstalled', handleAppInstalled);
    state = INITIAL_STATE;
  };
}
