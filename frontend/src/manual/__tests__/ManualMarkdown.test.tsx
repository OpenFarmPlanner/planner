import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ManualMarkdown } from '../ManualMarkdown';

function renderMarkdown(markdown: string) {
  return render(
    <MemoryRouter>
      <ManualMarkdown markdown={markdown} language="en" />
    </MemoryRouter>,
  );
}

describe('ManualMarkdown', () => {
  it('turns manual links into localized chapter links with their section', () => {
    renderMarkdown('See [crop rotation](manual:planting-plans#crop-rotation) and [crops](manual:crops).');

    expect(screen.getByRole('link', { name: 'crop rotation' })).toHaveAttribute('href', '/en/manual/planting-plans#crop-rotation');
    expect(screen.getByRole('link', { name: 'crops' })).toHaveAttribute('href', '/en/manual/crops');
  });

  it('opens external links in a new tab and drops unsafe ones', () => {
    renderMarkdown('[source](https://github.com/OpenFarmPlanner/planner) [bad](javascript:alert(1))');

    const external = screen.getByRole('link', { name: 'source' });
    expect(external).toHaveAttribute('href', 'https://github.com/OpenFarmPlanner/planner');
    expect(external).toHaveAttribute('target', '_blank');
    expect(screen.getByText('bad').closest('a')).not.toHaveAttribute('href', expect.stringContaining('javascript'));
  });

  it('gives section headings stable anchors', () => {
    renderMarkdown('## Seasonal time windows\n\nText');

    expect(screen.getByRole('heading', { level: 2, name: 'Seasonal time windows' })).toHaveAttribute('id', 'seasonal-time-windows');
  });
});
