import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AppTooltip } from '../components/AppTooltip';
import { HighlightedText } from '../components/HighlightedText';
import { SearchHighlightedText } from '../search/SearchHighlightedText';
import { translatePage } from '../test-utils/translatePage';

describe('shared components on a page translated by the browser (#2921)', () => {
  it.each([
    ['SearchHighlightedText', (text: string) => <SearchHighlightedText text={text} />],
    ['HighlightedText', (text: string) => <HighlightedText text={text} query="" />],
  ])('lets %s be swapped for an editor', (_name, renderText) => {
    const view = render(<div>{renderText('Pflanzung')}<i /></div>);
    translatePage();

    view.rerender(<div><input aria-label="editor" /><i /></div>);

    expect(screen.getByRole('textbox', { name: 'editor' })).toBeInTheDocument();
    expect(screen.queryByText('Pflanzung')).not.toBeInTheDocument();
  });

  it('closes a tooltip whose reason goes away', () => {
    const tooltip = (title: string) => (
      <AppTooltip open title={title}><button type="button">Speichern</button></AppTooltip>
    );
    const view = render(tooltip('Wird verarbeitet'));
    translatePage();

    view.rerender(tooltip(''));

    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    expect(screen.getByRole('button')).toBeInTheDocument();
  });

  it.each([
    ['SearchHighlightedText', (query: string) => <SearchHighlightedText text="Kohlrabi Rot" terms={[query]} />],
    ['HighlightedText', (query: string) => <HighlightedText text="Kohlrabi Rot" query={query} />],
  ])('lets the matches of %s change', (_name, renderText) => {
    const view = render(<div>{renderText('kohl')}</div>);
    translatePage();

    view.rerender(<div>{renderText('rot')}</div>);

    expect(view.container.querySelector('mark')).toHaveTextContent('Rot');
    view.rerender(<div>{renderText('rabi')}</div>);
    expect(view.container.querySelector('mark')).toHaveTextContent('rabi');
  });

  it('keeps translating text mounted later until stopped', async () => {
    const view = render(<div />);
    const stop = translatePage({ observe: true });

    view.rerender(<div><p>Später</p></div>);
    await waitFor(() => expect(view.container.querySelector('p font')).toHaveTextContent('Später'));

    stop();
    view.rerender(<div><p>Später</p><span>Danach</span></div>);
    await Promise.resolve();
    expect(view.container.querySelector('span font')).toBeNull();
  });

  it('keeps text next to a search hit intact when the hit appears', () => {
    const line = (query: string) => (
      <div><SearchHighlightedText text="25.4.2026" terms={query ? [query] : []} />{' · '}</div>
    );
    const view = render(line(''));
    translatePage();

    view.rerender(line('25.4'));

    expect(view.container.querySelector('mark')).toHaveTextContent('25.4');
  });
});
