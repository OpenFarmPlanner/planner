import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import AboutPage from '../pages/public/AboutPage';

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({ startGuestDemo: vi.fn() }),
}));

function renderAboutPage() {
  render(
    <MemoryRouter initialEntries={['/ueber']}>
      <AboutPage />
    </MemoryRouter>,
  );
}

describe('AboutPage', () => {
  // jsdom's viewport is 1024px wide, below the `lg` breakpoint, so the topbar
  // links are reached through its menu.
  async function openTopbarMenu() {
    await userEvent.setup().click(within(screen.getByRole('banner')).getByLabelText('Menü öffnen'));
    return within(screen.getByRole('menu', { name: 'Hauptnavigation' }));
  }

  it('renders the page heading, shares the topbar and footer, and marks the about nav item active', async () => {
    renderAboutPage();

    expect(screen.getByRole('heading', { level: 1, name: 'Wie OpenFarmPlanner entstanden ist' })).toBeInTheDocument();
    expect(screen.getByRole('contentinfo')).toBeInTheDocument();

    const menu = await openTopbarMenu();
    expect(menu.getByRole('menuitem', { name: 'Über das Projekt' })).toHaveAttribute('aria-current', 'page');
    expect(menu.getByRole('menuitem', { name: 'Handbuch' })).not.toHaveAttribute('aria-current');
  });

  it('links the home-section anchors back to the landing page', async () => {
    renderAboutPage();

    const menu = await openTopbarMenu();
    expect(menu.getByRole('menuitem', { name: 'Funktionen' })).toHaveAttribute('href', '/#funktionen');
    expect(menu.getByRole('menuitem', { name: 'Kulturbibliothek' })).toHaveAttribute('href', '/#kulturbibliothek');
    expect(menu.getByRole('menuitem', { name: 'Open Source' })).toHaveAttribute('href', '/#open-source');
  });

  it('ends the text with a signature, then the photo as a figure/figcaption', () => {
    renderAboutPage();

    expect(screen.getByText('Martin Stipsitz, Villach')).toBeInTheDocument();

    const figure = screen.getByRole('figure');
    const image = within(figure).getByRole('img', { name: 'Martin liegt lachend auf einem Acker und sät Bohnen' });
    expect(image).toHaveAttribute('src', expect.stringContaining('about-martin.webp'));
    expect(image).toHaveAttribute('loading', 'lazy');
    expect(within(figure).getByText('Der Entwickler sät entspannt Bohnen bei der GeLaWi Zwiebelzopf.')).toBeInTheDocument();

    const mailLink = screen.getByRole('link', { name: 'info@openfarmplanner.org' });
    expect(mailLink).toHaveAttribute('href', 'mailto:info@openfarmplanner.org');
  });

  it('links to the GeLaWi Zwiebelzopf farm in a new tab', () => {
    renderAboutPage();

    const link = screen.getByRole('link', { name: 'GeLaWi Zwiebelzopf' });
    expect(link).toHaveAttribute('href', 'https://zwiebelzopf.at');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('links to public discussions before the private email path', () => {
    renderAboutPage();

    const article = within(screen.getByRole('main'));
    const community = article.getByRole('link', { name: 'Ideen diskutieren und mitwirken' });
    const mail = article.getByRole('link', { name: 'info@openfarmplanner.org' });
    const footer = within(screen.getByRole('contentinfo')).getByRole('link', { name: 'Community' });
    for (const link of [community, footer]) {
      expect(link).toHaveAttribute('href', 'https://github.com/OpenFarmPlanner/planner/discussions');
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    }
    expect(community.compareDocumentPosition(mail) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(mail).toHaveAttribute('href', 'mailto:info@openfarmplanner.org');
  });
});
