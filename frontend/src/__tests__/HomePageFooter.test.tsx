import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import HomePage from '../pages/public/HomePage';

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({ startGuestDemo: vi.fn() }),
}));

describe('HomePage footer', () => {
  it('links to the public API reference served by the backend', () => {
    render(
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>,
    );

    const footer = screen.getByRole('contentinfo');
    const apiLink = within(footer).getByRole('link', { name: 'API für Entwickler' });

    expect(apiLink.getAttribute('href')).toMatch(/\/api\/docs\/$/);
  });

  it('links to the same community from Open source and the shared footer', () => {
    render(<MemoryRouter><HomePage /></MemoryRouter>);

    const section = within(screen.getByRole('region', { name: 'Deine Daten gehören dir.' }));
    expect(section.getByRole('link', { name: 'Quellcode auf GitHub' })).toBeVisible();
    const links = [
      section.getByRole('link', { name: 'Community & Ideen' }),
      within(screen.getByRole('contentinfo')).getByRole('link', { name: 'Community' }),
    ];
    for (const link of links) {
      expect(link).toHaveAttribute('href', 'https://github.com/OpenFarmPlanner/planner/discussions');
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    }
    expect(within(screen.getByRole('banner')).queryByRole('link', { name: /Community/ })).toBeNull();
  });
});
