import { describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import { KEYBOARD_NAV_ROUTES, getKeyboardNavigationRouteFromPathname, MAIN_NAV_ITEMS, isNavItemActive, shouldDisableNavItem } from '../mainNavigation';

describe('shouldDisableNavItem', () => {
  it('disables project-dependent items when there is no active project', () => {
    expect(shouldDisableNavItem({ requiresProject: true }, false)).toBe(true);
  });

  it('keeps project-dependent items enabled once a project is active', () => {
    expect(shouldDisableNavItem({ requiresProject: true }, true)).toBe(false);
  });

  it('never disables items that do not require a project', () => {
    expect(shouldDisableNavItem({ requiresProject: false }, false)).toBe(false);
    expect(shouldDisableNavItem({ requiresProject: false }, true)).toBe(false);
  });
});

describe('isNavItemActive', () => {
  // RootLayout resolves the topbar title and the browser tab title from the
  // first active item, so exactly one item has to match each page route.
  const activeItems = (pathname: string): string[] => MAIN_NAV_ITEMS
    .filter((item) => isNavItemActive({ ...item, activeAliases: item.activeAliases ?? [] }, pathname))
    .map((item) => item.labelKey);

  it.each([
    '/app/planting-plans',
    '/app/anbauplaene',
    '/app/planting-plans/42',
    '/app/anbauplaene/42',
  ])('keeps Planting plans as the only active item on %s', (pathname) => {
    expect(activeItems(pathname)).toEqual(['plantingPlans']);
    expect(getKeyboardNavigationRouteFromPathname(pathname)).toBe('/app/planting-plans');
  });

  it('keeps Growing Areas active on its detail routes', () => {
    expect(activeItems('/app/fields-beds/beds/7')).toEqual(['fieldsAndBeds']);
  });

  it.each([
    '/app/planting-plans-archive/42',
    '/app/anbauplaene42',
    '/app/gantt-chart',
    '/app/dashboard',
  ])('does not mark Planting plans active on %s', (pathname) => {
    expect(activeItems(pathname)).not.toContain('plantingPlans');
  });
});

describe('MAIN_NAV_ITEMS', () => {
  it('cycles in displayed leaf order through the planning group', () => {
    expect(KEYBOARD_NAV_ROUTES).toEqual(['dashboard', 'fields-beds', 'crops', 'crop-library', 'planting-plans',
      'gantt-chart', 'graphic-planning', 'yield-overview', 'harvests', 'seed-demand', 'young-plant-demand', 'suppliers']
      .map(route => `/app/${route}`));
    expect(MAIN_NAV_ITEMS.filter(item => item.planningLeaf).map(item => item.labelKey))
      .toEqual(['plantingPlans', 'ganttChart', 'graphicPlanning']);
  });

  it('marks every current main navigation destination as project-dependent', () => {
    // All of fields-beds/crops/planting-plans/gantt-chart/yield-overview/
    // seed-demand/suppliers only render real content with an active project
    // (each page falls back to ProjectRequiredState otherwise). If a future
    // route works without a project, flip its `requiresProject` explicitly
    // rather than changing this assertion.
    for (const item of MAIN_NAV_ITEMS) {
      expect(item.requiresProject).toBe(true);
    }
  });
});

describe('navigation menu labels', () => {
  const labelKeys = ['dashboard', ...MAIN_NAV_ITEMS.map((item) => item.labelKey)];

  it.each(['de', 'en', 'fr', 'es', 'it', 'nl', 'pt'])('gives every menu entry its own short label in %s', (language) => {
    const t = i18n.getFixedT(language, 'navigation');
    for (const key of labelKeys) {
      expect(i18n.exists(`navigation:short.${key}`, { lng: language })).toBe(true);
      expect(t(`short.${key}`).length).toBeLessThanOrEqual(t(key).length);
    }
  });

  it('keeps the full term as page title where the menu label is shortened', () => {
    const t = i18n.getFixedT('fr', 'navigation');
    expect(t('short.ganttChart')).toBe('Calendrier');
    expect(t('ganttChart')).toBe('Calendrier de culture');
  });
});
