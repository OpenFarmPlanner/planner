import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { HelpDialog } from '../components/help/HelpDialog';
import helpDE from '../i18n/locales/de/help.json';
import { manualChapterPath } from '../manual/manualChapters';

describe('HelpDialog', () => {
  it('renders every configured section and the workflow line from the current translations', async () => {
    render(<HelpDialog open onClose={vi.fn()} />);

    expect(await screen.findByText(helpDE.globalTitle)).toBeInTheDocument();

    for (const section of helpDE.sections) {
      expect(screen.getByText(section.title)).toBeInTheDocument();
    }

    expect(screen.getByText(helpDE.workflow)).toBeInTheDocument();
  });

  it('links to the user manual', async () => {
    render(<HelpDialog open onClose={vi.fn()} />);

    const link = await screen.findByRole('link', { name: helpDE.manualLink });
    expect(link).toHaveAttribute('href', manualChapterPath('overview', 'de'));
    expect(link).toHaveAttribute('target', '_blank');
  });
});
