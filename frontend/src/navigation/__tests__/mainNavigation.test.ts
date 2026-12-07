import { describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import {
  KEYBOARD_NAV_ROUTES, MAIN_NAV_GROUPS, MAIN_NAV_ITEMS, getKeyboardNavigationRouteFromPathname, groupNavigationItems,
  isNavItemActive, shouldDisableNavItem, type MainNavigationGroup,
} from '../mainNavigation';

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
  });

  it('lists the leaves under their four sections in the approved order (#2337)', () => {
    expect(groupNavigationItems(MAIN_NAV_ITEMS).map(section => [section.group, section.items.map(item => item.labelKey)]))
      .toEqual([
        ['masterData', ['fieldsAndBeds', 'crops', 'cropLibrary']],
        ['planning', ['plantingPlans', 'ganttChart', 'graphicPlanning']],
        ['harvest', ['yieldOverview', 'harvests']],
        ['procurement', ['seedDemand', 'youngPlantDemand', 'suppliers']],
      ]);
    expect(groupNavigationItems(MAIN_NAV_ITEMS).map(section => section.group)).toEqual([...MAIN_NAV_GROUPS]);
  });

  it('keeps standalone entries apart from the sections', () => {
    const overview: { to: string; group?: MainNavigationGroup } = { to: '/app/dashboard' };
    expect(groupNavigationItems([overview, ...MAIN_NAV_ITEMS.slice(0, 1)]))
      .toEqual([{ group: null, items: [overview] }, { group: 'masterData', items: [MAIN_NAV_ITEMS[0]] }]);
  });

  it('marks only the Graphic as Beta (#2341)', () => {
    expect(MAIN_NAV_ITEMS.filter(item => item.stage).map(item => [item.to, item.stage]))
      .toEqual([['/app/graphic-planning', 'beta']]);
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

  it.each(['de', 'en', 'fr', 'es', 'it', 'nl', 'pt'])('names every section in %s', (language) => {
    const t = i18n.getFixedT(language, 'navigation');
    const labels = MAIN_NAV_GROUPS.map(group => t(`groups.${group}`));
    for (const group of MAIN_NAV_GROUPS) expect(i18n.exists(`navigation:groups.${group}`, { lng: language })).toBe(true);
    expect(new Set(labels).size).toBe(MAIN_NAV_GROUPS.length);
  });

  it.each(['de', 'en', 'fr', 'es', 'it', 'nl', 'pt'])('names the Beta stage with one word in %s', (language) => {
    const t = i18n.getFixedT(language, 'navigation');
    expect(t('stage.beta')).toMatch(/^\p{L}+$/u);
    expect(t('stage.betaName', { name: 'Grafik' }).toLowerCase()).toBe(`grafik (${t('stage.beta').toLowerCase()})`);
  });

  it.each(['de', 'en', 'fr', 'es', 'it', 'nl', 'pt'])('explains the Beta stage in one short sentence in %s (#2365)', (language) => {
    expect(i18n.exists('navigation:stage.betaHelp', { lng: language })).toBe(true);
    const help = i18n.getFixedT(language, 'navigation')('stage.betaHelp');
    expect(help).toMatch(/^[^.]+\.$/u);
    expect(help.length).toBeLessThanOrEqual(60);
  });

  it('keeps the full term as page title where the menu label is shortened', () => {
    const t = i18n.getFixedT('fr', 'navigation');
    expect(t('short.ganttChart')).toBe('Calendrier');
    expect(t('ganttChart')).toBe('Calendrier de culture');
  });
});
