import { List } from '@mui/material';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import '../../i18n';
import { MAIN_NAV_ITEMS } from '../mainNavigation';
import { NavigationSections } from '../NavigationSections';

const items = [{ to: '/app/dashboard' }, ...MAIN_NAV_ITEMS];

function renderSections(collapsed = false) {
  return render(
    <List>
      <NavigationSections
        items={items}
        collapsed={collapsed}
        renderItem={(item) => <li key={item.to}><a href={item.to}>{item.to}</a></li>}
      />
    </List>,
  );
}

describe('NavigationSections', () => {
  it('names each section list by its heading and keeps the standalone entry outside', () => {
    renderSections();
    const sections = screen.getAllByRole('list').slice(1);
    expect(sections.map(list => list.getAttribute('aria-labelledby') && document.getElementById(list.getAttribute('aria-labelledby')!)?.textContent))
      .toEqual(['Stammdaten', 'Anbauplanung', 'Ernte & Ertrag', 'Beschaffung']);
    expect(within(screen.getByRole('list', { name: 'Beschaffung' })).getAllByRole('link').map(link => link.getAttribute('href')))
      .toEqual(['/app/seed-demand', '/app/young-plant-demand', '/app/suppliers']);
    expect(screen.getByRole('link', { name: '/app/dashboard' }).closest('ul[aria-labelledby]')).toBeNull();
  });

  it('keeps headings as plain text, never a focus stop', () => {
    renderSections();
    const heading = screen.getByText('Anbauplanung');
    expect(heading).not.toHaveAttribute('tabindex');
    expect(heading.closest('a, button, [role="button"]')).toBeNull();
  });

  it('keeps the section names for assistive technology in the collapsed sidebar', () => {
    renderSections(true);
    expect(screen.getByRole('list', { name: 'Ernte & Ertrag' })).toBeInTheDocument();
    expect(getComputedStyle(screen.getByText('Ernte & Ertrag')).position).toBe('absolute');
  });
});
