import { describe, expect, it, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider } from '@mui/material/styles';

import i18n from '../i18n';
import theme from '../theme';
import { CompanionKindColumns, type CompanionListItem } from '../crops/CompanionKindColumns';

const renderColumns = (items: CompanionListItem[]) => render(
  <ThemeProvider theme={theme}>
    <CompanionKindColumns items={items} />
  </ThemeProvider>,
);

describe('CompanionKindColumns (#2572)', () => {
  afterEach(async () => {
    await i18n.changeLanguage('de');
  });

  it('renders PDF URLs with #page=18 as shortened localized links opening in a new tab', async () => {
    const href = 'https://www.maison-artemisia.org/wp-content/uploads/2023/10/Artemisia_Manual_2023.pdf#page=18';
    const items: CompanionListItem[] = [{
      key: 1,
      kind: 'good',
      label: 'Salat',
      detail: `Anbaupraxis. Quelle: ${href}`,
    }];

    await i18n.changeLanguage('de');
    const { rerender } = renderColumns(items);
    const deLink = screen.getByRole('link', { name: `maison-artemisia.org, S. 18 (${href})` });
    expect(deLink).toHaveAttribute('href', href);
    expect(deLink).toHaveAttribute('target', '_blank');
    expect(deLink).toHaveAttribute('rel', 'noopener noreferrer');
    expect(deLink).toHaveTextContent('maison-artemisia.org, S. 18');

    await i18n.changeLanguage('en');
    rerender(
      <ThemeProvider theme={theme}>
        <CompanionKindColumns items={items} />
      </ThemeProvider>,
    );
    const enLink = screen.getByRole('link', { name: `maison-artemisia.org, p. 18 (${href})` });
    expect(enLink).toHaveTextContent('maison-artemisia.org, p. 18');
  });

  it('keeps non-http(s) strings as plain text and shows no toggle for short notes', () => {
    renderColumns([{
      key: 2,
      kind: 'bad',
      label: 'Fenchel',
      detail: 'Hemmt Wachstum. javascript:alert(1) und ftp://example.org/file.pdf',
    }]);

    expect(screen.getByText('Fenchel')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Mehr anzeigen|Show more/ })).not.toBeInTheDocument();
  });

  it('shows an accessible inline toggle only when the note overflows and hides clipped links from tab order while collapsed', async () => {
    const user = userEvent.setup();
    const visibleHref = 'https://visible.example.org/info';
    const hiddenHref = 'https://hidden.example.org/manual.pdf#page=9';

    // Simulate a 2-line clamped box (40px tall) whose content overflows to 100px,
    // with the first link inside the visible 2 lines and the second link below the clamp.
    const scrollHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
    const clientHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
    const origGetBCR = HTMLElement.prototype.getBoundingClientRect;
    const origGetClientRects = HTMLElement.prototype.getClientRects;

    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get() {
        return this.getAttribute('id') ? 100 : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get() {
        return this.getAttribute('id') ? 40 : 0;
      },
    });
    HTMLElement.prototype.getBoundingClientRect = function () {
      if (this.tagName === 'A') {
        const href = this.getAttribute('href');
        const top = href === hiddenHref ? 72 : 10;
        return { x: 0, y: top, top, bottom: top + 16, left: 0, right: 120, width: 120, height: 16, toJSON: () => ({}) } as DOMRect;
      }
      if (this.getAttribute('id')) {
        return { x: 0, y: 0, top: 0, bottom: 40, left: 0, right: 240, width: 240, height: 40, toJSON: () => ({}) } as DOMRect;
      }
      return origGetBCR.call(this);
    };
    HTMLElement.prototype.getClientRects = function () {
      if (this.tagName === 'A') {
        const rect = this.getBoundingClientRect();
        return [rect] as unknown as DOMRectList;
      }
      return origGetClientRects.call(this);
    };

    try {
      renderColumns([{
        key: 3,
        kind: 'good',
        label: 'Buschbohne',
        detail: `Kurze Einführung ${visibleHref} und sehr langer Erklärungstext über mehrere Zeilen bis zur Quelle: ${hiddenHref}`,
      }]);

      const toggle = screen.getByRole('button', { name: 'Mehr anzeigen' });
      expect(toggle).toHaveAttribute('aria-expanded', 'false');

      const visibleLink = screen.getByRole('link', { name: `visible.example.org (${visibleHref})` });
      expect(visibleLink).not.toHaveAttribute('tabindex', '-1');

      // Hidden link is present in DOM but removed from keyboard focus & accessibility tree while collapsed.
      const hiddenAnchor = document.querySelector(`a[href="${hiddenHref}"]`) as HTMLAnchorElement;
      expect(hiddenAnchor).not.toBeNull();
      expect(hiddenAnchor).toHaveAttribute('tabindex', '-1');
      expect(hiddenAnchor).toHaveAttribute('aria-hidden', 'true');

      // Expand inline via button click.
      await user.click(toggle);
      const collapseBtn = screen.getByRole('button', { name: 'Weniger anzeigen' });
      expect(collapseBtn).toHaveAttribute('aria-expanded', 'true');
      expect(hiddenAnchor).not.toHaveAttribute('tabindex');
      expect(hiddenAnchor).not.toHaveAttribute('aria-hidden');

      // Collapse again.
      await user.click(collapseBtn);
      expect(screen.getByRole('button', { name: 'Mehr anzeigen' })).toHaveAttribute('aria-expanded', 'false');
      expect(hiddenAnchor).toHaveAttribute('tabindex', '-1');
    } finally {
      if (scrollHeightDesc) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', scrollHeightDesc);
      else delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight;
      if (clientHeightDesc) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeightDesc);
      else delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
      HTMLElement.prototype.getBoundingClientRect = origGetBCR;
      HTMLElement.prototype.getClientRects = origGetClientRects;
    }
  });
});
