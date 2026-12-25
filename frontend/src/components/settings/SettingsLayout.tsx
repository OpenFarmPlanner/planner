import { Box, Link, useMediaQuery } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { useEffect, useRef, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { useTranslation } from '../../i18n';
import {
  SETTINGS_CONTENT_MAX_WIDTH,
  SETTINGS_SIDE_NAV_WIDTH,
  settingsNavLinkBaseSx,
} from './settingsStyles';
import { useActiveSettingsSection } from './useActiveSettingsSection';
import { settingsSectionHeadingId } from './settingsSectionHeading';
import { FOCUS_SETTINGS_SECTION_STATE } from './settingsSearchEntries';

function isFocusRequest(state: unknown): boolean {
  return typeof state === 'object' && state !== null
    && (state as Record<string, unknown>)[FOCUS_SETTINGS_SECTION_STATE] === true;
}

export interface SettingsLayoutSection<Id extends string = string> {
  id: Id;
  label: string;
  tone?: 'danger';
}

export type SettingsNavPlacement = 'side' | 'top';

interface SettingsLayoutProps {
  sections: readonly SettingsLayoutSection[];
  navPlacement: SettingsNavPlacement;
  children: ReactNode;
}

const linkStateSx = (isActive: boolean, isDanger: boolean) => ({
  ...settingsNavLinkBaseSx,
  color: isDanger ? 'error.main' : isActive ? 'navigation.activeText' : 'text.primary',
  fontWeight: isActive ? 600 : 500,
});

const accentColor = (isActive: boolean, isDanger: boolean): string => {
  if (!isActive) return 'transparent';
  return isDanger ? 'error.main' : 'primary.main';
};

const sideLinkSx = (isActive: boolean, isDanger: boolean) => ({
  ...linkStateSx(isActive, isDanger),
  px: 1.5,
  borderRadius: 1,
  borderLeft: 3,
  borderLeftColor: accentColor(isActive, isDanger),
  bgcolor: isActive ? 'navigation.activeBackground' : undefined,
});

const topLinkSx = (isActive: boolean, isDanger: boolean) => ({
  ...linkStateSx(isActive, isDanger),
  px: 2,
  borderBottom: 2,
  borderBottomColor: accentColor(isActive, isDanger),
});

/**
 * Shared shell of the account and project settings pages: an in-page section
 * navigation of real anchor links plus the section cards.
 *
 * `side` puts the navigation in a column left of the content; `top` renders it
 * as a tab bar above. Below `md` both become a horizontally scrolling tab bar,
 * because a side column would leave the cards too narrow on a phone. The
 * navigation is deliberately not sticky: it must not eat the short viewport of
 * a phone in landscape.
 */
export function SettingsLayout({ sections, navPlacement, children }: SettingsLayoutProps) {
  const { t } = useTranslation('common');
  const theme = useTheme();
  const isMdUp = useMediaQuery(theme.breakpoints.up('md'));
  const placement: SettingsNavPlacement = isMdUp ? navPlacement : 'top';
  const { hash, key, state } = useLocation();
  const [activeId, setActiveId] = useActiveSettingsSection(sections.map((section) => section.id));
  const contentRef = useRef<HTMLDivElement | null>(null);
  const hashRef = useRef(hash);
  const sectionIdsKey = sections.map((section) => section.id).join(',');
  // A global search result asks for focus as well; repeating the same result
  // keeps the hash, so its navigation key re-runs the effect.
  const focusRequest = isFocusRequest(state) ? key : null;

  useEffect(() => {
    hashRef.current = hash;
  }, [hash]);

  useEffect(() => {
    const container = contentRef.current;
    if (!container || typeof ResizeObserver === 'undefined') {
      return;
    }
    const heights = new WeakMap<Element, number>();
    let lastViewportWidth = window.innerWidth;
    let lastScrollY = window.scrollY;
    const onScroll = () => {
      lastScrollY = window.scrollY;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    const observer = new ResizeObserver((entries) => {
      if (window.innerWidth !== lastViewportWidth) {
        lastViewportWidth = window.innerWidth;
        lastScrollY = window.scrollY;
        for (const entry of entries) {
          const el = entry.target;
          const nextHeight = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
          heights.set(el, nextHeight);
        }
        return;
      }
      let adjustment = 0;
      const targetId = decodeURIComponent(hashRef.current.replace(/^#/, ''));
      const targetEl = targetId ? document.getElementById(targetId) : null;
      for (const entry of entries) {
        const el = entry.target;
        const nextHeight = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
        const prevHeight = heights.get(el);
        heights.set(el, nextHeight);
        if (prevHeight === undefined || window.scrollY <= 0 || Math.abs(nextHeight - prevHeight) < 1) {
          continue;
        }
        const delta = nextHeight - prevHeight;
        const rect = el.getBoundingClientRect();
        const prevBottom = rect.bottom - delta;
        if (el.contains(document.activeElement) || rect.top >= 0) {
          continue;
        }
        const isBeforeVisibleTarget = targetEl !== null
          && targetEl !== el
          && (el.compareDocumentPosition(targetEl) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
          && targetEl.getBoundingClientRect().top >= 0;
        if (prevBottom <= 88 || isBeforeVisibleTarget) {
          adjustment += delta;
        }
      }
      // If a section shrank while scrolled to the bottom, the browser may have
      // already clamped window.scrollY downward; subtract that so we do not
      // scroll up twice.
      const browserClamp = Math.min(0, window.scrollY - lastScrollY);
      const needed = adjustment < 0 ? Math.min(0, adjustment - browserClamp) : adjustment;
      if (Math.abs(needed) >= 1) {
        window.scrollBy(0, needed);
      }
      lastScrollY = window.scrollY;
    });
    for (const child of Array.from(container.children)) {
      if (child instanceof HTMLElement) {
        observer.observe(child);
      }
    }
    return () => {
      window.removeEventListener('scroll', onScroll);
      observer.disconnect();
    };
  }, [sectionIdsKey]);

  useEffect(() => {
    const targetId = decodeURIComponent(hash.replace(/^#/, ''));
    if (!targetId || !sections.some((section) => section.id === targetId)) {
      return;
    }
    setActiveId(targetId);
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(targetId)?.scrollIntoView?.({ block: 'start' });
      if (focusRequest) {
        document.getElementById(settingsSectionHeadingId(targetId))?.focus({ preventScroll: true });
      }
    });
    return () => window.cancelAnimationFrame(frame);
    // Only a hash change (deep link or anchor click) or a focus request should
    // scroll; a new `sections` array identity on re-render must not yank the
    // page back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hash, focusRequest]);

  const isSide = placement === 'side';

  const nav = (
    <Box
      component="nav"
      aria-label={t('settingsNavigation.label')}
      data-placement={placement}
      sx={isSide
        ? { width: SETTINGS_SIDE_NAV_WIDTH, flexShrink: 0 }
        : {
          width: '100%',
          mb: 3,
          borderBottom: 1,
          borderColor: 'divider',
          overflowX: 'auto',
          overscrollBehaviorX: 'contain',
          scrollbarWidth: 'thin',
        }}
    >
      <Box
        component="ul"
        sx={{
          listStyle: 'none',
          m: 0,
          p: 0,
          display: 'flex',
          flexDirection: isSide ? 'column' : 'row',
          gap: isSide ? 0.5 : 0,
          width: isSide ? undefined : 'max-content',
        }}
      >
        {sections.map((section) => {
          const isActive = section.id === activeId;
          const isDanger = section.tone === 'danger';
          return (
            <li key={section.id}>
              <Link
                href={`#${section.id}`}
                aria-current={isActive ? 'true' : undefined}
                onClick={() => setActiveId(section.id)}
                sx={isSide ? sideLinkSx(isActive, isDanger) : topLinkSx(isActive, isDanger)}
              >
                {section.label}
              </Link>
            </li>
          );
        })}
      </Box>
    </Box>
  );

  return (
    <Box
      sx={{
        display: 'flex',
        flexDirection: isSide ? 'row' : 'column',
        alignItems: 'flex-start',
        gap: isSide ? 4 : 0,
        width: '100%',
        minWidth: 0,
      }}
    >
      {nav}
      <Box ref={contentRef} sx={{ flex: 1, minWidth: 0, width: '100%', maxWidth: SETTINGS_CONTENT_MAX_WIDTH, display: 'flex', flexDirection: 'column', gap: 3 }}>
        {children}
      </Box>
    </Box>
  );
}
