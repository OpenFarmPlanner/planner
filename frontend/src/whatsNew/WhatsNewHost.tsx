import { useEffect, useRef, useState, type RefObject } from 'react';
import { useLocation } from 'react-router';
import type { WhatsNewOverviewSummary, WhatsNewSummary } from './types';
import { hasOpenAppLayer, isSafeAppOpeningPoint } from './safeOpeningPoint';
import { useWhatsNew } from './whatsNewContext';
import { WhatsNewHistoryDialog } from './WhatsNewHistoryDialog';
import { WhatsNewOverviewDialog } from './WhatsNewOverviewDialog';

/** Let the opened page settle (redirects, first data) before deciding. */
export const OPENING_SETTLE_MS = 1500;
/** An opening that never reaches the workspace (e.g. onboarding) is not caught up later in the session. */
export const OPENING_WINDOW_MS = 20000;

interface WhatsNewHostProps {
  /** The workspace is open with a project and no onboarding or setup prompt is pending. */
  autoOpenAllowed: boolean;
  /** Visible shell control used when there is no previous focus to return to. */
  fallbackFocusRef?: RefObject<HTMLElement | null>;
}

function focusIfVisible(element: HTMLElement | null | undefined): boolean {
  if (!element?.isConnected || element === document.body || element === document.documentElement
    || element.matches(':disabled, [aria-disabled="true"]') || element.closest('[inert], [hidden], [aria-hidden="true"]')
    || element.checkVisibility?.({ opacityProperty: true }) === false) return false;
  const { top, bottom, left, right, width, height } = element.getBoundingClientRect();
  if (!width || !height || bottom <= 0 || top >= window.innerHeight || right <= 0 || left >= window.innerWidth
    || getComputedStyle(element).visibility !== 'visible') return false;
  element.focus({ preventScroll: true });
  return document.activeElement === element;
}

/**
 * Hosts the What's New dialogs and decides, once per app opening, whether
 * the compact overview may appear. A check that is not safe at that moment
 * defers to the next opening instead of interrupting later.
 */
export function WhatsNewHost({ autoOpenAllowed, fallbackFocusRef }: WhatsNewHostProps) {
  const whatsNew = useWhatsNew();
  const latest = useRef(whatsNew);
  const { pathname } = useLocation();
  const currentPathname = useRef(pathname);
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [historyFromOverview, setHistoryFromOverview] = useState(false);
  // Kept while the dialog closes, so its content does not collapse during the transition.
  const [overview, setOverview] = useState<Pick<WhatsNewSummary, 'entries' | 'legal' | 'releases'> & {
    summaries: WhatsNewOverviewSummary[];
    additionalUnread: number;
  }>({ entries: [], legal: [], releases: [], summaries: [], additionalUnread: 0 });
  const openingStartedAt = useRef<{ account: number; at: number } | null>(null);
  const account = whatsNew?.account ?? null;
  const openingStatus = whatsNew?.openingStatus ?? null;
  const previousFocus = useRef<{
    element: HTMLElement | null;
    elementId: string | null;
    routerPathname: string;
    pathname: string;
    account: number;
  } | null>(null);
  const restoreFrame = useRef(0);

  const mounted = useRef(true);
  useEffect(() => {
    latest.current = whatsNew;
    currentPathname.current = pathname;
  });
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      cancelAnimationFrame(restoreFrame.current);
    };
  }, []);

  function restoreFocus() {
    const previous = previousFocus.current;
    previousFocus.current = null;
    const owner = previous?.account ?? account;
    if (owner === null) return;

    // Let MUI finish unmounting the portal and release its focus scope.
    restoreFrame.current = requestAnimationFrame(() => {
      const active = document.activeElement;
      if (!mounted.current || latest.current?.account !== owner || hasOpenAppLayer()
        || (active && active !== document.body && active !== document.documentElement)) return;
      // Check window.location.pathname too: React Router transitions can update history before committing useLocation().
      if (previous?.routerPathname === currentPathname.current && previous.pathname === window.location.pathname) {
        const target = previous.element?.isConnected
          ? previous.element
          : (previous.elementId ? document.getElementById(previous.elementId) : null);
        if (focusIfVisible(target)) return;
      }
      focusIfVisible(fallbackFocusRef?.current);
    });
  }

  useEffect(() => {
    if (account === null || !openingStatus) return;
    if (openingStartedAt.current?.account !== account) openingStartedAt.current = { account, at: Date.now() };
    if (!openingStatus.summary_due) {
      latest.current?.takeOpeningCheck();
      return;
    }
    const remaining = OPENING_WINDOW_MS - (Date.now() - openingStartedAt.current.at);
    if (!autoOpenAllowed || remaining <= 0) {
      const expiry = window.setTimeout(() => latest.current?.takeOpeningCheck(), Math.max(0, remaining));
      return () => window.clearTimeout(expiry);
    }
    const timer = window.setTimeout(() => {
      const context = latest.current;
      if (!context || context.account !== account || !context.takeOpeningCheck() || !isSafeAppOpeningPoint()) return;
      context.claimSummary().then(summary => {
        // Already recorded as presented, so a later effect run must not drop it.
        const { legal } = summary;
        const summaries = summary.summaries ?? [];
        if (!mounted.current || !summary.shown
          || (summary.entries.length === 0 && summaries.length === 0 && legal.length === 0)) return;
        const active = document.activeElement;
        previousFocus.current = {
          element: active instanceof HTMLElement ? active : null,
          elementId: active instanceof HTMLElement && active.id ? active.id : null,
          routerPathname: currentPathname.current,
          pathname: window.location.pathname,
          account,
        };
        setOverview({
          entries: summary.entries,
          legal,
          releases: summary.releases,
          summaries,
          // Legal notices stay unread until the history opens but are already on screen: not "more".
          additionalUnread: Math.max(0, summary.status.unread - legal.filter(entry => entry.unread).length),
        });
        setOverviewOpen(true);
      }, () => undefined);
    }, OPENING_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [account, autoOpenAllowed, openingStatus]);

  if (!whatsNew) return null;
  return (
    <>
      <WhatsNewOverviewDialog
        open={overviewOpen}
        entries={overview.entries}
        summaries={overview.summaries}
        legal={overview.legal}
        releases={overview.releases}
        additionalUnread={overview.additionalUnread}
        onClose={() => setOverviewOpen(false)}
        onExited={() => {
          if (!historyFromOverview) restoreFocus();
        }}
        onReadMore={() => {
          setHistoryFromOverview(true);
          setOverviewOpen(false);
          whatsNew.openHistory();
        }}
      />
      <WhatsNewHistoryDialog open={whatsNew.historyOpen} onClose={whatsNew.closeHistory}
        onFollowLink={() => {
          previousFocus.current = null;
          whatsNew.closeHistory();
        }}
        disableRestoreFocus={historyFromOverview}
        onExited={() => {
          setHistoryFromOverview(false);
          restoreFocus();
        }}
      />
    </>
  );
}
