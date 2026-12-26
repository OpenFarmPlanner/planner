import { act, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsLayout, type SettingsLayoutSection, type SettingsNavPlacement } from '../SettingsLayout';
import { SettingsSection } from '../SettingsSection';
import { FOCUS_SETTINGS_SECTION_STATE } from '../settingsSearchEntries';

const sections: SettingsLayoutSection[] = [
  { id: 'profile', label: 'Profil' },
  { id: 'language', label: 'Sprache' },
  { id: 'delete-account', label: 'Konto löschen', tone: 'danger' },
];

/** Reports `matches` for MUI's `up('md')` query, i.e. a desktop or a phone viewport. */
const stubViewport = (isDesktop: boolean) => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: isDesktop,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
};

class IntersectionObserverMock {
  static instances: IntersectionObserverMock[] = [];
  readonly observed: Element[] = [];
  readonly callback: IntersectionObserverCallback;
  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
    IntersectionObserverMock.instances.push(this);
  }
  observe(element: Element) {
    this.observed.push(element);
  }
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
  /** Reports which of the observed sections are inside the reading band. */
  report(visibleIds: string[]) {
    const entries = this.observed.map((target) => ({
      target,
      isIntersecting: visibleIds.includes(target.id),
    })) as unknown as IntersectionObserverEntry[];
    act(() => this.callback(entries, this as unknown as IntersectionObserver));
  }
}

type InitialEntry = string | { pathname: string; hash: string; state: unknown };

const renderLayout = (navPlacement: SettingsNavPlacement = 'side', initialEntry: InitialEntry = '/app/account-settings') =>
  render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <SettingsLayout sections={sections} navPlacement={navPlacement}>
        <SettingsSection id="profile" title="Profil">Profilinhalt</SettingsSection>
        <SettingsSection id="language" title="Sprache">Sprachinhalt</SettingsSection>
        <SettingsSection id="delete-account" title="Konto löschen" tone="danger">Löschen</SettingsSection>
      </SettingsLayout>
    </MemoryRouter>,
  );

const nav = () => screen.getByRole('navigation', { name: 'Abschnitte' });
const navLink = (name: string) => within(nav()).getByRole('link', { name });

beforeEach(() => {
  IntersectionObserverMock.instances = [];
  vi.stubGlobal('IntersectionObserver', IntersectionObserverMock);
  stubViewport(true);
});

describe('SettingsLayout', () => {
  describe('navigation links', () => {
    it('links to each section with a real anchor', () => {
      renderLayout();

      expect(navLink('Profil')).toHaveAttribute('href', '#profile');
      expect(navLink('Sprache')).toHaveAttribute('href', '#language');
      expect(navLink('Konto löschen')).toHaveAttribute('href', '#delete-account');
      expect(document.getElementById('language')).toHaveTextContent('Sprachinhalt');
    });

    it('gives every section an h2 heading that names its region', () => {
      renderLayout();

      expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual([
        'Profil',
        'Sprache',
        'Konto löschen',
      ]);
      expect(screen.getByRole('region', { name: 'Sprache' })).toHaveAttribute('id', 'language');
    });
  });

  describe('the active section', () => {
    it('starts on the first section', () => {
      renderLayout();

      expect(navLink('Profil')).toHaveAttribute('aria-current', 'true');
      expect(navLink('Sprache')).not.toHaveAttribute('aria-current');
    });

    it('follows the section scrolled into view', () => {
      renderLayout();
      const observer = IntersectionObserverMock.instances.at(-1) as IntersectionObserverMock;
      expect(observer.observed.map((element) => element.id)).toEqual(['profile', 'language', 'delete-account']);

      observer.report(['language', 'delete-account']);

      // The topmost visible section wins over one peeking in further down.
      expect(navLink('Sprache')).toHaveAttribute('aria-current', 'true');
      expect(navLink('Profil')).not.toHaveAttribute('aria-current');
    });

    it('keeps the last active section while none is in the reading band', () => {
      renderLayout();
      const observer = IntersectionObserverMock.instances.at(-1) as IntersectionObserverMock;

      observer.report(['delete-account']);
      observer.report([]);

      expect(navLink('Konto löschen')).toHaveAttribute('aria-current', 'true');
    });

    it('marks a clicked section active right away', () => {
      renderLayout();

      act(() => navLink('Sprache').click());

      expect(navLink('Sprache')).toHaveAttribute('aria-current', 'true');
    });

    it('opens on the section a deep link names, and scrolls to it', async () => {
      // jsdom has no scrollIntoView.
      const scrollIntoView = vi.fn();
      Element.prototype.scrollIntoView = scrollIntoView;
      try {
        renderLayout('side', '/app/account-settings#language');

        expect(navLink('Sprache')).toHaveAttribute('aria-current', 'true');
        await vi.waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' }));
        expect(scrollIntoView.mock.contexts[0]).toBe(document.getElementById('language'));
      } finally {
        delete (Element.prototype as Partial<Element>).scrollIntoView;
      }
    });

    it('moves focus to the section heading only when a search result asks for it', async () => {
      Element.prototype.scrollIntoView = vi.fn();
      try {
        const { unmount } = renderLayout('side', {
          pathname: '/app/account-settings',
          hash: '#language',
          state: { [FOCUS_SETTINGS_SECTION_STATE]: true },
        });
        await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Sprache' })).toHaveFocus());
        unmount();

        renderLayout('side', '/app/account-settings#language');
        await vi.waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(2));
        expect(screen.getByRole('heading', { name: 'Sprache' })).not.toHaveFocus();
      } finally {
        delete (Element.prototype as Partial<Element>).scrollIntoView;
      }
    });

    it('ignores a hash that is not a section', () => {
      renderLayout('side', '/app/account-settings#unknown');

      expect(navLink('Profil')).toHaveAttribute('aria-current', 'true');
    });
  });

  describe('placement', () => {
    it('puts the navigation beside the content on desktop when asked for "side"', () => {
      renderLayout('side');

      expect(nav()).toHaveAttribute('data-placement', 'side');
    });

    it('renders "top" as a tab bar on desktop', () => {
      renderLayout('top');

      expect(nav()).toHaveAttribute('data-placement', 'top');
    });

    it('falls back to the tab bar below md even when asked for "side"', () => {
      stubViewport(false);
      renderLayout('side');

      expect(nav()).toHaveAttribute('data-placement', 'top');
      // Same links, only laid out differently.
      expect(within(nav()).getAllByRole('link')).toHaveLength(3);
    });
  });

  it('keeps every link at least 44px tall for touch', () => {
    renderLayout();

    for (const link of within(nav()).getAllByRole('link')) {
      expect(getComputedStyle(link).minHeight).toBe('44px');
    }
  });

  describe('scroll anchoring', () => {
    class ResizeObserverMock {
      static instances: ResizeObserverMock[] = [];
      readonly observed: Element[] = [];
      readonly callback: ResizeObserverCallback;
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
        ResizeObserverMock.instances.push(this);
      }
      observe(element: Element) {
        this.observed.push(element);
      }
      unobserve() {}
      disconnect() {}
      resize(target: Element, height: number) {
        const entry = {
          target,
          borderBoxSize: [{ blockSize: height, inlineSize: 600 }],
          contentRect: { height, width: 600 },
        } as unknown as ResizeObserverEntry;
        act(() => this.callback([entry], this as unknown as ResizeObserver));
      }
    }

    const mockRect = (el: Element, top: number, height: number) => {
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
        top,
        bottom: top + height,
        left: 0,
        right: 600,
        width: 600,
        height,
        x: 0,
        y: top,
        toJSON: () => ({}),
      } as DOMRect);
    };

    it('scrolls by the delta when a section above the viewport or active hash target grows while scrolled', () => {
      ResizeObserverMock.instances = [];
      vi.stubGlobal('ResizeObserver', ResizeObserverMock);
      const scrollBy = vi.fn();
      vi.stubGlobal('scrollBy', scrollBy);
      vi.stubGlobal('scrollY', 500);
      vi.stubGlobal('innerWidth', 1280);
      Element.prototype.scrollIntoView = vi.fn();
      try {
        renderLayout('side', '/app/account-settings#delete-account');
        const observer = ResizeObserverMock.instances.at(-1) as ResizeObserverMock;
        const profile = document.getElementById('profile') as HTMLElement;
        const language = document.getElementById('language') as HTMLElement;
        const target = document.getElementById('delete-account') as HTMLElement;
        mockRect(profile, -600, 300);
        mockRect(language, -300, 420);
        mockRect(target, 120, 200);

        // Initial measurement records baseline without scrolling.
        observer.resize(profile, 300);
        observer.resize(language, 300);
        expect(scrollBy).not.toHaveBeenCalled();

        // Section scrolled completely above the viewport grows by 80px.
        mockRect(profile, -600, 380);
        observer.resize(profile, 380);
        expect(scrollBy).toHaveBeenLastCalledWith(0, 80);

        // Section straddling the top edge but preceding the visible #hash target grows by 120px.
        observer.resize(language, 420);
        expect(scrollBy).toHaveBeenLastCalledWith(0, 120);
      } finally {
        vi.unstubAllGlobals();
        vi.stubGlobal('IntersectionObserver', IntersectionObserverMock);
        stubViewport(true);
        delete (Element.prototype as Partial<Element>).scrollIntoView;
      }
    });

    it('does not scroll at scrollY 0, when focus is inside the section, or on viewport width change', () => {
      ResizeObserverMock.instances = [];
      vi.stubGlobal('ResizeObserver', ResizeObserverMock);
      const scrollBy = vi.fn();
      vi.stubGlobal('scrollBy', scrollBy);
      vi.stubGlobal('scrollY', 0);
      vi.stubGlobal('innerWidth', 1280);
      try {
        renderLayout('side', '/app/account-settings#delete-account');
        const observer = ResizeObserverMock.instances.at(-1) as ResizeObserverMock;
        const profile = document.getElementById('profile') as HTMLElement;
        const target = document.getElementById('delete-account') as HTMLElement;
        mockRect(profile, -400, 300);
        mockRect(target, 120, 200);

        observer.resize(profile, 300);
        observer.resize(profile, 380);
        expect(scrollBy).not.toHaveBeenCalled();

        // Scrolled down, but focus is inside the resizing section.
        vi.stubGlobal('scrollY', 400);
        const heading = within(profile).getByRole('heading', { level: 2 });
        heading.focus();
        observer.resize(profile, 440);
        expect(scrollBy).not.toHaveBeenCalled();
        heading.blur();

        // Viewport width changed (responsive reflow).
        vi.stubGlobal('innerWidth', 800);
        observer.resize(profile, 520);
        expect(scrollBy).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllGlobals();
        vi.stubGlobal('IntersectionObserver', IntersectionObserverMock);
        stubViewport(true);
      }
    });

    it('subtracts browser downward clamp when a section shrinks at the bottom of the page', () => {
      ResizeObserverMock.instances = [];
      vi.stubGlobal('ResizeObserver', ResizeObserverMock);
      const scrollBy = vi.fn();
      vi.stubGlobal('scrollBy', scrollBy);
      vi.stubGlobal('scrollY', 500);
      vi.stubGlobal('innerWidth', 1280);
      try {
        renderLayout('side', '/app/account-settings#delete-account');
        const observer = ResizeObserverMock.instances.at(-1) as ResizeObserverMock;
        const profile = document.getElementById('profile') as HTMLElement;
        const target = document.getElementById('delete-account') as HTMLElement;
        mockRect(profile, -600, 300);
        mockRect(target, 120, 200);

        observer.resize(profile, 300);
        // Simulate browser clamping scrollY from 500 -> 460 when profile shrank by 40px.
        vi.stubGlobal('scrollY', 460);
        mockRect(profile, -600, 260);
        observer.resize(profile, 260);
        expect(scrollBy).not.toHaveBeenCalled();

        // Next resize grows by 50px; scrollY should advance by full 50px.
        mockRect(profile, -600, 310);
        observer.resize(profile, 310);
        expect(scrollBy).toHaveBeenCalledWith(0, 50);
      } finally {
        vi.unstubAllGlobals();
        vi.stubGlobal('IntersectionObserver', IntersectionObserverMock);
        stubViewport(true);
      }
    });
  });
});
