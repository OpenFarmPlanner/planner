import { render, screen } from '@testing-library/react';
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
});
