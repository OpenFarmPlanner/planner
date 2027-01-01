import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expectNoTooltip, tooltipOf } from './helpers/disabledActionTooltip';
import type { CultivationType, PublicCropModeratorNote, PublicCropSyncFieldChange } from '../api/types';
import { PublicCropSyncPanel } from '../crops/PublicCropSyncPanel';
import { buildDefaultSyncChoices } from '../crops/publicCropSync';
import { ThemeProvider, getContrastRatio } from '@mui/material/styles';
import appTheme from '../theme';
import {
  SYNC_COLUMN_PALETTE,
  syncColumnAccent,
  syncColumnTextColor,
} from '../crops/publicCropSyncStyles';
import { ContributorTrustActive } from './helpers/contributorTrust';
import i18n from '../i18n';

/**
 * `-webkit-line-clamp` truncation is detected via `scrollHeight` vs.
 * `clientHeight` (see `PublicCropSyncPanel.tsx`), which jsdom never computes
 * from layout. Mirrors the mocking approach in `OverflowTooltip.test.tsx`.
 */
function mockClampedOverflow(element: HTMLElement, overflowing: boolean): void {
  Object.defineProperty(element, 'clientHeight', { configurable: true, value: 80 });
  Object.defineProperty(element, 'scrollHeight', { configurable: true, value: overflowing ? 200 : 80 });
}

/**
 * jsdom has no real ResizeObserver, so the component's re-measure path is
 * otherwise unreachable in tests. This stub records the observed element per
 * instance and lets a test fire the callback manually after mocking sizes.
 */
class TestResizeObserver {
  static instances: TestResizeObserver[] = [];

  element: Element | null = null;

  private readonly callback: () => void;

  constructor(callback: () => void) {
    this.callback = callback;
    TestResizeObserver.instances.push(this);
  }

  observe(element: Element): void {
    this.element = element;
  }

  unobserve(): void {}

  disconnect(): void {
    TestResizeObserver.instances = TestResizeObserver.instances.filter((instance) => instance !== this);
  }

  trigger(): void {
    this.callback();
  }
}

beforeEach(() => {
  TestResizeObserver.instances = [];
  vi.stubGlobal('ResizeObserver', TestResizeObserver);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const CHANGES: PublicCropSyncFieldChange[] = [
  { field: 'growth_duration_pre_cultivation_days', local_value: 60, public_value: 50, pushable: true },
  { field: 'harvest_duration_days', local_value: 20, public_value: 25, pushable: true },
  { field: 'notes', local_value: 'Mein Text', public_value: '', pushable: true },
];

const MIXED_REVIEW_CHANGES: PublicCropSyncFieldChange[] = [
  { field: 'growth_duration_pre_cultivation_days', local_value: 60, public_value: null, pushable: true },
  { field: 'germination_temperature_optimal', local_value: 30, public_value: 20, pushable: true, requires_review_for_push: true },
];

function Harness({
  changes = CHANGES,
  moderatorNotes,
  requiresModeration = false,
  allowLocal = false,
  preferOwnValues = false,
  cultivationTypes = ['pre_cultivation'],
}: {
  changes?: PublicCropSyncFieldChange[] | null;
  moderatorNotes?: PublicCropModeratorNote[];
  requiresModeration?: boolean;
  allowLocal?: boolean;
  preferOwnValues?: boolean;
  cultivationTypes?: CultivationType[];
}) {
  const [choices, setChoices] = useState(() => buildDefaultSyncChoices(changes ?? [], { allowLocal, preferOwnValues }));
  return (
    <PublicCropSyncPanel
      changes={changes}
      moderatorNotes={moderatorNotes}
      choices={choices}
      onChoicesChange={setChoices}
      requiresModeration={requiresModeration}
      allowLocal={allowLocal}
      preferOwnValues={preferOwnValues}
      cropValues={{ cultivation_types: cultivationTypes }}
    />
  );
}

const summary = () => screen.getByTestId('public-crop-sync-summary');

describe('PublicCropSyncPanel', () => {
  it('leaves an unresolved batch conflict unselected until a library value is chosen explicitly', async () => {
    const change = { field: 'name', local_value: 'Local name', public_value: 'Library name', pushable: false };
    const onChoicesChange = vi.fn();
    render(<PublicCropSyncPanel changes={[change]} choices={{}} onChoicesChange={onChoicesChange}
      requiresModeration={false} allowLocal libraryOrOwn unresolvedFields={new Set(['name'])} />);
    const row = screen.getByTestId('public-crop-sync-row-name');
    for (const option of within(row).getAllByRole('radio')) expect(option).not.toBeChecked();
    await userEvent.click(screen.getByRole('button', { name: 'Alle meine Werte' }));
    expect(onChoicesChange).toHaveBeenLastCalledWith({});
    await userEvent.click(screen.getByRole('button', { name: 'Alle aus Bibliothek' }));
    expect(onChoicesChange).toHaveBeenLastCalledWith({ name: 'library' });
  });

  it('shows no summary while every difference is unresolved', () => {
    const change = { field: 'name', local_value: 'Local name', public_value: 'Library name', pushable: false };
    render(<PublicCropSyncPanel changes={[change]} choices={{}} onChoicesChange={vi.fn()}
      requiresModeration={false} allowLocal libraryOrOwn unresolvedFields={new Set(['name'])} />);

    expect(screen.queryByTestId('public-crop-sync-summary')).not.toBeInTheDocument();
    expect(screen.queryByText('.')).not.toBeInTheDocument();
  });

  it('shows both values per differing field and a live summary of the preselection', () => {
    render(<Harness />);

    const row = screen.getByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days');
    expect(within(row).getByText('Wachstumsdauer (Tage)')).toBeInTheDocument();
    expect(within(row).getByText('50')).toBeInTheDocument();
    expect(within(row).getByText('60')).toBeInTheDocument();
    expect(summary()).toHaveTextContent(
      '2 Werte werden in deine Kultur übernommen, davon ersetzen 2 deine eigenen Werte. 1 Wert wird in der Kulturbibliothek aktualisiert.',
    );
  });

  it('lists both growth durations of a crop with both cultivation types separately (#3500)', () => {
    render(<Harness cultivationTypes={['pre_cultivation', 'direct_sowing']} changes={[
      CHANGES[0], { field: 'growth_duration_direct_sowing_days', local_value: 66, public_value: 70, pushable: true },
    ]} />);

    for (const [field, label] of [
      ['growth_duration_pre_cultivation_days', 'Pflanzung: Wachstumsdauer (Tage)'],
      ['growth_duration_direct_sowing_days', 'Direktsaat: Wachstumsdauer (Tage)'],
    ]) {
      expect(within(screen.getByTestId(`public-crop-sync-row-${field}`)).getByText(label)).toBeInTheDocument();
    }
  });

  it('wraps a plain value at word boundaries and hyphenates instead of splitting it mid-word (#2865)', () => {
    const change = { field: 'name', local_value: 'Sonnig', public_value: 'Halbschattig', pushable: false };
    render(<PublicCropSyncPanel changes={[change]} choices={{}} onChoicesChange={vi.fn()}
      requiresModeration={false} allowLocal libraryOrOwn />);

    const style = getComputedStyle(screen.getByText('Halbschattig'));
    expect(style.overflowWrap).toBe('break-word');
    expect(style.hyphens).toBe('auto');
  });

  it('updates the summary when a single choice changes', () => {
    render(<Harness />);

    const row = screen.getByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days');
    fireEvent.click(within(row).getByRole('radio', { name: 'Meinen Wert übernehmen' }));

    expect(summary()).toHaveTextContent(
      '1 Wert wird in deine Kultur übernommen, davon ersetzt 1 deinen eigenen Wert. 2 Werte werden in der Kulturbibliothek aktualisiert.',
    );
  });

  it('selects a side by clicking its value and marks only that side as chosen', () => {
    render(<Harness />);

    const row = screen.getByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days');
    expect(within(row).getByRole('radiogroup', { name: 'Welcher Wert gilt für „Wachstumsdauer (Tage)“?' }))
      .toBeInTheDocument();
    expect(within(row).getByRole('radio', { name: 'Aus Bibliothek übernehmen' })).toBeChecked();

    fireEvent.click(within(row).getByText('60'));

    expect(within(row).getByRole('radio', { name: 'Meinen Wert übernehmen' })).toBeChecked();
    expect(within(row).getByRole('radio', { name: 'Aus Bibliothek übernehmen' })).not.toBeChecked();
    expect(within(row).getByTestId(/^public-crop-sync-option-mine-/)).toHaveAttribute('data-selected', 'true');
    expect(summary()).toHaveTextContent(
      '1 Wert wird in deine Kultur übernommen, davon ersetzt 1 deinen eigenen Wert. 2 Werte werden in der Kulturbibliothek aktualisiert.',
    );
  });

  it('hides the part of the summary whose count is zero after a quick action', () => {
    render(<Harness />);

    fireEvent.click(screen.getByRole('button', { name: 'Alle aus Bibliothek' }));
    expect(summary()).toHaveTextContent('3 Werte werden in deine Kultur übernommen, davon ersetzen 3 deine eigenen Werte.');
    expect(summary()).not.toHaveTextContent('Kulturbibliothek');

    fireEvent.click(screen.getByRole('button', { name: 'Alle meine Werte' }));
    expect(summary()).toHaveTextContent('3 Werte werden in der Kulturbibliothek aktualisiert.');
  });

  it('reads as a submission for review when contributions are moderated', () => {
    render(<Harness requiresModeration />);

    expect(summary()).toHaveTextContent('1 Wert wird zur Prüfung eingereicht.');
  });

  it('says which shared values go to review when the others publish directly (#2419)', () => {
    render(<ContributorTrustActive><Harness changes={MIXED_REVIEW_CHANGES} /></ContributorTrustActive>);

    fireEvent.click(screen.getByRole('button', { name: 'Alle meine Werte' }));
    expect(summary()).toHaveTextContent('2 Werte werden geteilt, davon 1 zur Prüfung.');
    expect(screen.getByTestId('public-crop-sync-review-hint-germination_temperature_optimal'))
      .toHaveTextContent('wird zur Prüfung eingereicht');
    expect(screen.queryByTestId('public-crop-sync-review-hint-growth_duration_pre_cultivation_days')).not.toBeInTheDocument();
  });

  it('keeps the earlier wording while contributor trust is inactive (#2419)', () => {
    render(<Harness changes={MIXED_REVIEW_CHANGES} />);

    fireEvent.click(screen.getByRole('button', { name: 'Alle meine Werte' }));
    expect(summary()).toHaveTextContent('2 Werte werden in der Kulturbibliothek aktualisiert');
    expect(screen.queryByTestId('public-crop-sync-review-hint-germination_temperature_optimal')).not.toBeInTheDocument();
  });

  it('shows the own unused entry hint when a changed field publishes directly (#2578)', () => {
    const ownUnusedChanges: PublicCropSyncFieldChange[] = [
      {
        field: 'growth_duration_pre_cultivation_days',
        local_value: 55,
        public_value: 45,
        pushable: true,
        requires_review_for_push: false,
        push_live_reason: 'own_unused_entry',
      },
    ];
    const { unmount } = render(
      <ContributorTrustActive><Harness changes={ownUnusedChanges} /></ContributorTrustActive>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Alle meine Werte' }));
    expect(screen.getByTestId('public-crop-sync-own-unused-hint-growth_duration_pre_cultivation_days'))
      .toHaveTextContent('direkt (eigener ungenutzter Eintrag)');
    expect(screen.queryByTestId('public-crop-sync-review-hint-growth_duration_pre_cultivation_days')).not.toBeInTheDocument();
    unmount();

    // Flag off hides the routing hint.
    render(<Harness changes={ownUnusedChanges} />);
    fireEvent.click(screen.getByRole('button', { name: 'Alle meine Werte' }));
    expect(screen.queryByTestId('public-crop-sync-own-unused-hint-growth_duration_pre_cultivation_days')).not.toBeInTheDocument();
  });

  it('keeps a field that cannot be pushed on the library side', () => {
    render(<Harness changes={[{ field: 'name', local_value: 'Tomate', public_value: 'Tomato', pushable: false }]} />);

    const row = screen.getByTestId('public-crop-sync-row-name');
    expect(within(row).getByRole('radio', { name: 'Meinen Wert übernehmen' })).toBeDisabled();
    fireEvent.click(within(row).getByText('Tomate'));
    expect(within(row).getByRole('radio', { name: 'Aus Bibliothek übernehmen' })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Alle meine Werte' }));
    expect(summary()).toHaveTextContent('1 Wert wird in deine Kultur übernommen, davon ersetzt 1 deinen eigenen Wert.');
  });

  it('explains that taking the library neighbours replaces them, shared pairs included', () => {
    const neighbour = { species: null, species_name: '', family: 'Brassicaceae', kind: 'good', reason: 'other', note: '' };
    render(<Harness changes={[{ field: 'companions', local_value: [], public_value: [neighbour], pushable: false }]} />);

    expect(screen.getByTestId('public-crop-sync-companions-hint')).toBeInTheDocument();
  });

  it('shows no choice UI without differences', () => {
    render(<Harness changes={[]} />);

    expect(screen.getByText('Keine Abweichungen zum öffentlichen Eintrag.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Alle aus Bibliothek' })).not.toBeInTheDocument();
  });

  it('puts the focus on the radio of a clicked value box, also when it is chosen already (#3434)', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const row = screen.getByTestId('public-crop-sync-row-harvest_duration_days');
    const library = within(row).getByRole('radio', { name: 'Aus Bibliothek übernehmen' });
    const mine = within(row).getByRole('radio', { name: 'Meinen Wert übernehmen' });
    const box = (choice: string) => row.querySelector(`[data-choice="${choice}"]`) as HTMLElement;

    await user.click(box('mine'));
    expect(mine).toHaveFocus();
    expect(mine).toBeChecked();

    await user.click(box('mine'));
    expect(mine).toHaveFocus();

    await user.keyboard('{ArrowLeft}');
    expect(library).toHaveFocus();
    expect(library).toBeChecked();
  });

  it('opens a link inside a Markdown value without switching sides', () => {
    const changes: PublicCropSyncFieldChange[] = [
      { field: 'notes', local_value: 'Mein Text', public_value: '[Quelle](https://example.com)', pushable: true },
    ];
    render(<Harness changes={changes} />);

    const row = screen.getByTestId('public-crop-sync-row-notes');
    fireEvent.click(within(row).getByRole('radio', { name: 'Meinen Wert übernehmen' }));
    fireEvent.click(within(row).getByRole('link', { name: 'Quelle' }));
    expect(within(row).getByRole('radio', { name: 'Meinen Wert übernehmen' })).toBeChecked();
    expect(within(row).getByRole('radio', { name: 'Aus Bibliothek übernehmen' })).not.toHaveFocus();
  });

  it('renders Markdown values with the shared Markdown renderer, opening links in a new tab', () => {
    const changes: PublicCropSyncFieldChange[] = [
      {
        field: 'notes',
        local_value: 'Mein Text',
        public_value: '## Titel\n\n[Quelle](https://example.com)',
        pushable: true,
      },
    ];
    render(<Harness changes={changes} />);

    const row = screen.getByTestId('public-crop-sync-row-notes');
    expect(within(row).getByRole('heading', { level: 2, name: 'Titel' })).toBeInTheDocument();
    const link = within(row).getByRole('link', { name: 'Quelle' });
    expect(link).toHaveAttribute('href', 'https://example.com');
    expect(link).toHaveAttribute('target', '_blank');
  });

  it('hides the expand toggle when neither compared value is truncated', () => {
    render(<Harness />);

    const row = screen.getByTestId('public-crop-sync-row-notes');
    expect(within(row).queryByTestId('public-crop-sync-toggle-notes')).not.toBeInTheDocument();
  });

  it('shows the expand toggle only once a value is actually truncated, and toggles both columns together', () => {
    const changes: PublicCropSyncFieldChange[] = [
      { field: 'notes', local_value: 'Mein sehr langer Text …', public_value: '', pushable: true },
    ];
    render(<Harness changes={changes} />);

    const row = screen.getByTestId('public-crop-sync-row-notes');
    expect(within(row).queryByTestId('public-crop-sync-toggle-notes')).not.toBeInTheDocument();

    const mineContent = within(row).getByTestId('public-crop-sync-value-content-mine-notes');
    mockClampedOverflow(mineContent, true);
    const observer = TestResizeObserver.instances.find((instance) => instance.element === mineContent);
    expect(observer).toBeDefined();
    act(() => observer?.trigger());

    const toggle = within(row).getByTestId('public-crop-sync-toggle-notes');
    expect(toggle).toHaveTextContent('Ganzen Text anzeigen');

    fireEvent.click(toggle);
    expect(within(row).getByTestId('public-crop-sync-toggle-notes')).toHaveTextContent('Weniger anzeigen');

    fireEvent.click(within(row).getByTestId('public-crop-sync-toggle-notes'));
    expect(within(row).getByTestId('public-crop-sync-toggle-notes')).toHaveTextContent('Ganzen Text anzeigen');
  });

  it('marks a value inherited from the private crop and leaves it with the library by default', () => {
    render(<Harness changes={[
      { field: 'growth_duration_pre_cultivation_days', local_value: 60, public_value: null, pushable: true, local_inherited: true },
      { field: 'harvest_duration_days', local_value: 20, public_value: null, pushable: true },
    ]} />);

    const inheritedRow = screen.getByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days');
    expect(within(inheritedRow).getByTestId('public-crop-sync-inherited-hint-growth_duration_pre_cultivation_days'))
      .toHaveTextContent('von der Kultur übernommen');
    expect(within(inheritedRow).getByRole('radio', { name: 'Aus Bibliothek übernehmen' })).toBeChecked();
    const ownRow = screen.getByTestId('public-crop-sync-row-harvest_duration_days');
    expect(within(ownRow).queryByTestId('public-crop-sync-inherited-hint-harvest_duration_days')).not.toBeInTheDocument();
    expect(within(ownRow).getByRole('radio', { name: 'Aus Bibliothek übernehmen' })).not.toBeChecked();
  });

  describe('with "Nur lokal"', () => {
    const PINNABLE_CHANGES: PublicCropSyncFieldChange[] = [
      { field: 'growth_duration_pre_cultivation_days', local_value: 60, public_value: 50, pushable: true, pinnable: true },
      {
        field: 'harvest_duration_days', local_value: 20, public_value: 25, pushable: true, pinned: true, pinnable: true,
      },
      { field: 'notes', local_value: '', public_value: 'Text', pushable: true, pinnable: false },
    ];

    it('offers three choices with direction headings and keeps a pinned field on "Nur lokal"', () => {
      render(<Harness changes={PINNABLE_CHANGES} allowLocal />);

      expect(screen.getByTestId('public-crop-sync-heading-library')).toHaveTextContent('in meine Kultur übernehmen');
      expect(screen.getByTestId('public-crop-sync-heading-mine')).toHaveTextContent('in der Bibliothek teilen');
      expect(screen.getByTestId('public-crop-sync-heading-local')).toHaveTextContent('behalten, nicht teilen');
      const pinnedRow = screen.getByTestId('public-crop-sync-row-harvest_duration_days');
      expect(within(pinnedRow).getByRole('radio', { name: 'Nur lokal behalten' })).toBeChecked();
      expect(within(pinnedRow).getByTestId('public-crop-sync-pinned-hint-harvest_duration_days'))
        .toHaveTextContent('bisher lokal fixiert');
      expect(screen.getByTestId('public-crop-sync-local-info')).toHaveTextContent(
        'Lokal fixierte Werte gelten nur für deinen Betrieb',
      );
      expect(summary()).toHaveTextContent(
        '2 Werte werden in deine Kultur übernommen, davon ersetzt 1 deinen eigenen Wert. 1 Wert bleibt nur lokal.',
      );
    });

    it('disables "Nur lokal" for a field without a local value', () => {
      render(<Harness changes={PINNABLE_CHANGES} allowLocal />);

      const row = screen.getByTestId('public-crop-sync-row-notes');
      expect(within(row).getByRole('radio', { name: 'Nur lokal behalten' })).toBeDisabled();
    });

    it('sets every row at once with the bulk actions and counts all three parts', () => {
      render(<Harness changes={PINNABLE_CHANGES} allowLocal />);

      fireEvent.click(screen.getByRole('button', { name: 'Alle nur lokal' }));
      expect(summary()).toHaveTextContent('1 Wert wird in deine Kultur übernommen, 2 Werte bleiben nur lokal.');

      fireEvent.click(screen.getByRole('button', { name: 'Alle teilen' }));
      expect(summary()).toHaveTextContent('3 Werte werden in der Kulturbibliothek aktualisiert.');

      const row = screen.getByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days');
      fireEvent.click(within(row).getByRole('radio', { name: 'Nur lokal behalten' }));
      fireEvent.click(within(screen.getByTestId('public-crop-sync-row-notes'))
        .getByRole('radio', { name: 'Aus Bibliothek übernehmen' }));
      expect(summary()).toHaveTextContent(
        '1 Wert wird in deine Kultur übernommen, 1 Wert wird in der Kulturbibliothek aktualisiert, 1 Wert bleibt nur lokal.',
      );
    });

    it('keeps the two-option layout without "Nur lokal" (link confirmation)', () => {
      render(<Harness changes={PINNABLE_CHANGES} />);

      expect(screen.queryByRole('radio', { name: 'Nur lokal behalten' })).not.toBeInTheDocument();
      expect(screen.queryByTestId('public-crop-sync-local-info')).not.toBeInTheDocument();
      expect(screen.queryByTestId('public-crop-sync-pinned-hint-harvest_duration_days')).not.toBeInTheDocument();
    });
  });

  describe('without sharing (reviewing a newer library version)', () => {
    const REVIEW_CHANGES: PublicCropSyncFieldChange[] = [
      { field: 'growth_duration_pre_cultivation_days', local_value: 60, public_value: 50, pushable: false, pinnable: true },
      {
        field: 'harvest_duration_days', local_value: 20, public_value: 25, pushable: false, pinned: true, pinnable: true,
      },
      {
        field: 'variety', local_value: 'Alt', public_value: 'Neu', pushable: false, pinnable: false,
        pin_blocked_reason: 'identity',
      },
    ];

    function ReviewHarness({ summary: summaryOverride }: { summary?: string | null }) {
      const [choices, setChoices] = useState({ growth_duration_pre_cultivation_days: 'library', harvest_duration_days: 'local', variety: 'library' } as const);
      return (
        <PublicCropSyncPanel
          changes={REVIEW_CHANGES}
          choices={choices}
          onChoicesChange={setChoices as never}
          requiresModeration={false}
          allowLocal
          allowShare={false}
          summary={summaryOverride}
        />
      );
    }

    it('offers the library and "Nur lokal" columns only, with the sync dialog wording', () => {
      render(<ReviewHarness />);

      expect(screen.getByTestId('public-crop-sync-heading-library')).toHaveTextContent('Bibliothek');
      expect(screen.getByTestId('public-crop-sync-heading-local')).toHaveTextContent('Nur lokal');
      expect(screen.getByTestId('public-crop-sync-heading-local')).toHaveTextContent('behalten, nicht teilen');
      expect(screen.queryByTestId('public-crop-sync-heading-mine')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Alle teilen' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Alle aus Bibliothek' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Alle nur lokal' })).toBeInTheDocument();
      screen.getAllByRole('radiogroup').forEach((group) => {
        expect(within(group).getAllByRole('radio')).toHaveLength(2);
        expect(within(group).queryByRole('radio', { name: 'Meinen Wert übernehmen' })).not.toBeInTheDocument();
      });
      expect(screen.getByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days')
        .querySelector('[data-choice="mine"]')).toBeNull();
    });

    it('uses two equal columns instead of three', () => {
      render(<ReviewHarness />);

      const group = within(screen.getByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days')).getByRole('radiogroup');
      expect(getComputedStyle(group).gridTemplateColumns).toBe('repeat(2, minmax(0px, 1fr))');
    });

    it('moves every row with the column shortcuts and leaves a field that cannot be kept on the library side', () => {
      render(<ReviewHarness />);

      fireEvent.click(screen.getByRole('button', { name: 'Alle nur lokal' }));
      const checked = (field: string) => within(screen.getByTestId(`public-crop-sync-row-${field}`))
        .getAllByRole('radio').find((radio) => (radio as HTMLInputElement).checked)?.getAttribute('value');
      expect(checked('growth_duration_pre_cultivation_days')).toBe('local');
      expect(checked('harvest_duration_days')).toBe('local');
      expect(checked('variety')).toBe('library');

      fireEvent.click(screen.getByRole('button', { name: 'Alle aus Bibliothek' }));
      expect(checked('harvest_duration_days')).toBe('library');
    });

    it('shows the given summary instead of the computed one, or none for null', () => {
      const { rerender } = render(<ReviewHarness summary="Eigener Satz." />);
      expect(summary()).toHaveTextContent('Eigener Satz.');

      rerender(<ReviewHarness summary={null} />);
      expect(screen.queryByTestId('public-crop-sync-summary')).not.toBeInTheDocument();
    });

    it('explains a field that cannot be kept locally', async () => {
      const user = userEvent.setup();
      render(<ReviewHarness />);

      const option = screen.getByTestId('public-crop-sync-row-variety').querySelector('[data-choice="local"]') as HTMLElement;
      expect(within(option).getByRole('radio')).toBeDisabled();
      expect(await tooltipOf(user, option)).toHaveTextContent('Name und Sorte gehören zum öffentlichen Eintrag');
    });
  });

  describe('"Nur lokal" availability (from the preview\'s `pinnable` / `pin_blocked_reason`)', () => {
    const localOption = (field: string) => screen.getByTestId(`public-crop-sync-row-${field}`)
      .querySelector('[data-choice="local"]') as HTMLElement;
    const localRadio = (field: string) => within(screen.getByTestId(`public-crop-sync-row-${field}`))
      .getByRole('radio', { name: 'Nur lokal behalten' });
    const SPECIES_TOOLTIP = 'Dieser Wert gilt für die ganze Kulturart';

    it('offers every field but the name on a general crop, species-invariant fields included', async () => {
      const user = userEvent.setup();
      const changes: PublicCropSyncFieldChange[] = [
        { field: 'name', local_value: 'Mangold lokal', public_value: 'Mangold', pushable: false, pinnable: false, pin_blocked_reason: 'identity' },
        ...['notes', 'crop_family', 'nutrient_demand', 'cultivation_types', 'cultivation_type', 'growth_duration_pre_cultivation_days',
          'expected_yield', 'row_spacing_m', 'thousand_kernel_weight_g'].map((field) => ({
          field, local_value: 'x', public_value: 'y', pushable: true, pinnable: true, pin_blocked_reason: null,
        })),
      ];
      render(<Harness changes={changes} allowLocal />);

      changes.slice(1).forEach(({ field }) => expect(localRadio(field)).toBeEnabled());
      expect(localRadio('name')).toBeDisabled();
      expect(await tooltipOf(user, localOption('name'))).toHaveTextContent(
        'Name und Sorte gehören zum öffentlichen Eintrag',
      );
      expect(screen.queryByText(new RegExp(SPECIES_TOOLTIP))).not.toBeInTheDocument();
    });

    it('blocks only the species-invariant fields on a linked variety, with their own tooltip', async () => {
      const user = userEvent.setup();
      const changes: PublicCropSyncFieldChange[] = [
        { field: 'nutrient_demand', local_value: 'high', public_value: 'low', pushable: true, pinnable: false, pin_blocked_reason: 'species_invariant' },
        { field: 'growth_duration_pre_cultivation_days', local_value: 60, public_value: 50, pushable: true, pinnable: true, pin_blocked_reason: null },
      ];
      render(<Harness changes={changes} allowLocal />);

      expect(localRadio('growth_duration_pre_cultivation_days')).toBeEnabled();
      await expectNoTooltip(user, localOption('growth_duration_pre_cultivation_days'));
      expect(localRadio('nutrient_demand')).toBeDisabled();
      expect(await tooltipOf(user, localOption('nutrient_demand'))).toHaveTextContent(SPECIES_TOOLTIP);
    });

    it('never guesses a reason the preview did not name', async () => {
      const user = userEvent.setup();
      render(<Harness changes={[{ field: 'notes', local_value: 'x', public_value: 'y', pushable: true }]} allowLocal />);

      expect(localRadio('notes')).toBeDisabled();
      await expectNoTooltip(user, localOption('notes'));
    });
  });

  describe('a row without a local value (only the library has one)', () => {
    const EMPTY_TOOLTIP = 'Deine Kultur hat hier keinen eigenen Wert. Leere Werte werden weder geteilt noch lokal behalten.';
    const changes: PublicCropSyncFieldChange[] = [
      {
        field: 'notes', local_value: '', public_value: 'Bibliothekstext', pushable: false,
        push_blocked_reason: 'empty', pinnable: false, pin_blocked_reason: 'empty',
      },
      {
        field: 'propagation_duration_days', local_value: null, public_value: 14, pushable: false,
        push_blocked_reason: 'empty', pinnable: false, pin_blocked_reason: 'empty',
      },
      {
        field: 'growth_duration_pre_cultivation_days', local_value: 60, public_value: 50, pushable: true,
        push_blocked_reason: null, pinnable: true, pin_blocked_reason: null,
      },
    ];
    const row = (field: string) => screen.getByTestId(`public-crop-sync-row-${field}`);
    const option = (field: string, choice: string) => row(field).querySelector(`[data-choice="${choice}"]`) as HTMLElement;

    it('preselects the library, disables both other options with one tooltip and counts the row as taken over', async () => {
      const user = userEvent.setup();
      render(<Harness changes={changes} allowLocal />);

      const propagation = within(row('propagation_duration_days'));
      expect(propagation.getByRole('radio', { name: 'Aus Bibliothek übernehmen' })).toBeChecked();
      expect(propagation.getByRole('radio', { name: 'Meinen Wert übernehmen' })).toBeDisabled();
      expect(propagation.getByRole('radio', { name: 'Nur lokal behalten' })).toBeDisabled();
      expect(await tooltipOf(user, option('propagation_duration_days', 'mine'))).toHaveTextContent(EMPTY_TOOLTIP);
      await user.unhover(option('propagation_duration_days', 'mine').parentElement as HTMLElement);
      expect(await tooltipOf(user, option('propagation_duration_days', 'local'))).toHaveTextContent(EMPTY_TOOLTIP);
      expect(summary()).toHaveTextContent('3 Werte werden in deine Kultur übernommen, davon ersetzt 1 deinen eigenen Wert.');
    });

    it('stays on the library side for "Alle teilen" and "Alle nur lokal"', () => {
      render(<Harness changes={changes} allowLocal />);

      fireEvent.click(screen.getByRole('button', { name: 'Alle teilen' }));
      expect(within(row('notes')).getByRole('radio', { name: 'Aus Bibliothek übernehmen' })).toBeChecked();
      expect(summary()).toHaveTextContent(
        '2 Werte werden in deine Kultur übernommen, 1 Wert wird in der Kulturbibliothek aktualisiert.',
      );

      fireEvent.click(screen.getByRole('button', { name: 'Alle nur lokal' }));
      expect(within(row('propagation_duration_days')).getByRole('radio', { name: 'Aus Bibliothek übernehmen' }))
        .toBeChecked();
      expect(summary()).toHaveTextContent('2 Werte werden in deine Kultur übernommen, 1 Wert bleibt nur lokal.');
    });
  });

  describe('values as the crop form shows them', () => {
    it('translates choice values, localizes numbers and shows distances in centimetres', () => {
      const changes: PublicCropSyncFieldChange[] = [
        { field: 'cultivation_type', local_value: 'direct_sowing', public_value: 'pre_cultivation', pushable: true },
        { field: 'expected_yield', local_value: '16.00', public_value: '2.50', pushable: true },
        { field: 'row_spacing_m', local_value: 0.4, public_value: null, pushable: true },
        { field: 'sowing_depth_m', local_value: 0.015, public_value: null, pushable: true },
        { field: 'thousand_kernel_weight_g', local_value: '14.00', public_value: '3.90', pushable: true },
      ];
      render(<Harness changes={changes} />);

      const rowText = (field: string) => screen.getByTestId(`public-crop-sync-row-${field}`).textContent;
      expect(rowText('cultivation_type')).toContain('Pflanzung');
      expect(rowText('cultivation_type')).toContain('Direktsaat');
      expect(rowText('cultivation_type')).not.toContain('direct_sowing');
      expect(rowText('expected_yield')).toContain('16');
      expect(rowText('expected_yield')).toContain('2,5');
      expect(rowText('expected_yield')).not.toContain('16.00');
      expect(rowText('row_spacing_m')).toContain('Reihenabstand (cm)');
      expect(rowText('row_spacing_m')).toContain('40');
      expect(rowText('sowing_depth_m')).toContain('Saattiefe (cm)');
      expect(rowText('sowing_depth_m')).toContain('1,5');
      expect(rowText('thousand_kernel_weight_g')).toContain('3,9');
      expect(rowText('thousand_kernel_weight_g')).not.toContain('14.00');
    });

    it('keeps three decimal places for small expected_yield values without trailing zeros', () => {
      const changes: PublicCropSyncFieldChange[] = [
        { field: 'expected_yield', local_value: '0.012', public_value: '0.004', pushable: true },
      ];
      render(<Harness changes={changes} />);

      const text = screen.getByTestId('public-crop-sync-row-expected_yield').textContent;
      expect(text).toContain('0,012');
      expect(text).toContain('0,004');
    });
  });

  describe('column colours', () => {
    const PINNABLE: PublicCropSyncFieldChange[] = [
      { field: 'growth_duration_pre_cultivation_days', local_value: 60, public_value: 50, pushable: true, pinnable: true },
      { field: 'harvest_duration_days', local_value: 20, public_value: 25, pushable: true, pinnable: true },
    ];
    const renderThemed = () => render(
      <ThemeProvider theme={appTheme}>
        <Harness changes={PINNABLE} allowLocal />
      </ThemeProvider>,
    );

    it('maps library to pull (info), mine to push (warning) and local to the pin colour', () => {
      expect(SYNC_COLUMN_PALETTE).toEqual({ library: 'info', mine: 'warning', local: 'libraryLocal' });
      expect(syncColumnAccent(appTheme, 'library')).toBe(appTheme.palette.info.main);
      expect(syncColumnAccent(appTheme, 'mine')).toBe(appTheme.palette.warning.main);
      expect(syncColumnAccent(appTheme, 'local')).toBe(appTheme.palette.libraryLocal.main);
    });

    it('keeps every column text colour at 4.5:1 or more on the panel background', () => {
      (['library', 'mine', 'local'] as const).forEach((column) => {
        expect(getContrastRatio(syncColumnTextColor(appTheme, column), appTheme.palette.background.paper))
          .toBeGreaterThanOrEqual(4.5);
      });
    });

    it('colours each heading title and the chosen option in its column colour, never in green', () => {
      renderThemed();
      (['library', 'mine', 'local'] as const).forEach((column) => {
        expect(screen.getByTestId(`public-crop-sync-heading-${column}-title`))
          .toHaveStyle({ color: syncColumnTextColor(appTheme, column) });
      });

      const row = screen.getByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days');
      const localRadio = within(row).getByRole('radio', { name: 'Nur lokal behalten' });
      fireEvent.click(localRadio);
      expect(localRadio.parentElement).toHaveStyle({ borderColor: appTheme.palette.libraryLocal.main });
      fireEvent.click(within(row).getByRole('radio', { name: 'Aus Bibliothek übernehmen' }));
      const libraryOption = within(row).getByRole('radio', { name: 'Aus Bibliothek übernehmen' }).parentElement as HTMLElement;
      expect(libraryOption).toHaveAttribute('data-selected', 'true');
      expect(libraryOption).toHaveStyle({ borderColor: appTheme.palette.info.main });
      expect(libraryOption).not.toHaveStyle({ borderColor: appTheme.palette.primary.main });
    });

    it('shows the "Nur lokal" info only while at least one row is kept locally', () => {
      renderThemed();
      expect(screen.queryByTestId('public-crop-sync-local-info')).not.toBeInTheDocument();

      const row = screen.getByTestId('public-crop-sync-row-harvest_duration_days');
      fireEvent.click(within(row).getByRole('radio', { name: 'Nur lokal behalten' }));
      expect(screen.getByTestId('public-crop-sync-local-info')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Alle aus Bibliothek' }));
      expect(screen.queryByTestId('public-crop-sync-local-info')).not.toBeInTheDocument();
      PINNABLE.forEach(({ field }) => {
        expect(within(screen.getByTestId(`public-crop-sync-row-${field}`))
          .getByRole('radio', { name: 'Aus Bibliothek übernehmen' })).toBeChecked();
      });

      fireEvent.click(screen.getByRole('button', { name: 'Alle nur lokal' }));
      expect(screen.getByTestId('public-crop-sync-local-info')).toBeInTheDocument();
    });
  });

  describe('fallback notes language choice (#3069)', () => {
    const NOTES_CHANGES: PublicCropSyncFieldChange[] = [
      { field: 'notes', local_value: 'Eigene Notiz', public_value: 'English fallback', pushable: true, pinnable: true },
      { field: 'growth_duration_pre_cultivation_days', local_value: 80, public_value: 75, pushable: true, pinnable: true },
    ];

    function NotesLangHarness({
      notesLanguageCode,
      initialChoice = 'library',
      initialTarget,
      changes = NOTES_CHANGES,
    }: {
      notesLanguageCode?: string;
      initialChoice?: PublicCropSyncChoice;
      initialTarget?: string;
      changes?: PublicCropSyncFieldChange[];
    }) {
      const [choices, setChoices] = useState<PublicCropSyncChoices>({ notes: initialChoice, growth_duration_pre_cultivation_days: 'library' });
      const [targetLang, setTargetLang] = useState<string | undefined>(initialTarget);
      return (
        <PublicCropSyncPanel
          changes={changes}
          choices={choices}
          onChoicesChange={setChoices}
          requiresModeration={false}
          allowLocal
          notesLanguageCode={notesLanguageCode}
          targetNotesLanguageCode={targetLang}
          onTargetNotesLanguageCodeChange={setTargetLang}
        />
      );
    }

    it('shows the two options only while fallback notes are shared and preselects the UI language when replaced', () => {
      render(<NotesLangHarness notesLanguageCode="en" />);
      expect(screen.queryByTestId('public-crop-sync-notes-language-choice')).not.toBeInTheDocument();

      const notesRow = screen.getByTestId('public-crop-sync-row-notes');
      fireEvent.click(within(notesRow).getByRole('radio', { name: 'Aus Bibliothek übernehmen' }).closest('[data-choice="library"]') as HTMLElement);
      expect(screen.queryByTestId('public-crop-sync-notes-language-choice')).not.toBeInTheDocument();

      fireEvent.click(within(notesRow).getByRole('radio', { name: 'Meinen Wert übernehmen' }));
      const group = screen.getByTestId('public-crop-sync-notes-language-choice');
      const addRadio = within(group).getByRole('radio', { name: 'Als Version auf Deutsch hinzufügen' });
      const improveRadio = within(group).getByRole('radio', { name: 'Version auf Englisch verbessern' });
      expect(addRadio).toBeChecked();
      expect(improveRadio).not.toBeChecked();

      fireEvent.click(improveRadio);
      expect(improveRadio).toBeChecked();

      fireEvent.click(within(notesRow).getByRole('radio', { name: 'Nur lokal behalten' }));
      expect(screen.queryByTestId('public-crop-sync-notes-language-choice')).not.toBeInTheDocument();
    });

    it('preselects improving the loaded language when most of the fallback text is still present (#3393)', () => {
      const correctedNotes: PublicCropSyncFieldChange[] = [
        {
          field: 'notes',
          local_value: 'Prefers sunny spots and well-drained soil. Water regularly during dry spells.',
          public_value: 'Prefers sunny locations and well-drained soil. Water regularly during dry spells.',
          pushable: true,
          pinnable: true,
        },
      ];
      render(<NotesLangHarness notesLanguageCode="en" initialChoice="mine" changes={correctedNotes} />);
      const group = screen.getByTestId('public-crop-sync-notes-language-choice');
      const addRadio = within(group).getByRole('radio', { name: 'Als Version auf Deutsch hinzufügen' });
      const improveRadio = within(group).getByRole('radio', { name: 'Version auf Englisch verbessern' });
      expect(improveRadio).toBeChecked();
      expect(addRadio).not.toBeChecked();

      // A manual switch stays intact when toggling the row away and back.
      fireEvent.click(addRadio);
      expect(addRadio).toBeChecked();
      const notesRow = screen.getByTestId('public-crop-sync-row-notes');
      fireEvent.click(within(notesRow).getByRole('radio', { name: 'Nur lokal behalten' }));
      fireEvent.click(within(notesRow).getByRole('radio', { name: 'Meinen Wert übernehmen' }));
      expect(within(screen.getByTestId('public-crop-sync-notes-language-choice'))
        .getByRole('radio', { name: 'Als Version auf Deutsch hinzufügen' })).toBeChecked();
    });

    it('hides the choice when notes were loaded in the UI language or written by the user', () => {
      const { rerender } = render(<NotesLangHarness notesLanguageCode="de" initialChoice="mine" />);
      expect(screen.queryByTestId('public-crop-sync-notes-language-choice')).not.toBeInTheDocument();

      rerender(<NotesLangHarness notesLanguageCode="" initialChoice="mine" />);
      expect(screen.queryByTestId('public-crop-sync-notes-language-choice')).not.toBeInTheDocument();
    });

    it.each([
      ['de', 'en'],
      ['en', 'de'],
      ['fr', 'en'],
      ['es', 'en'],
      ['it', 'en'],
      ['pt', 'en'],
      ['nl', 'de'],
      ['sv', 'en'],
    ] as const)('renders translated notes language options in %s', async (uiLang, fallbackLang) => {
      try {
        await i18n.changeLanguage(uiLang);
        render(<NotesLangHarness notesLanguageCode={fallbackLang} initialChoice="mine" initialTarget={uiLang} />);
        const group = screen.getByTestId('public-crop-sync-notes-language-choice');
        const radios = within(group).getAllByRole('radio');
        expect(radios).toHaveLength(2);
        expect(radios[0]).toBeChecked();
        expect(radios[0]).not.toHaveAccessibleName(/notesLanguageAdd/);
        expect(radios[1]).not.toHaveAccessibleName(/notesLanguageImprove/);
      } finally {
        await i18n.changeLanguage('de');
      }
    });
  });

  describe('out-of-range library value (`pull_blocked_reason`)', () => {
    it('disables and unchecks the library option, shows tooltip and inline reason, and counts it separately', async () => {
      const user = userEvent.setup();
      const changes: PublicCropSyncFieldChange[] = [
        {
          field: 'growth_duration_pre_cultivation_days',
          local_value: 60,
          public_value: 4000,
          pushable: true,
          pinnable: true,
          pin_blocked_reason: null,
          pull_blocked_reason: 'library_value_out_of_range',
        },
        {
          field: 'harvest_duration_days',
          local_value: 20,
          public_value: 30,
          pushable: true,
          pinnable: true,
          pin_blocked_reason: null,
          pull_blocked_reason: null,
        },
      ];
      render(<Harness changes={changes} allowLocal />);

      const blockedRow = screen.getByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days');
      const libraryOption = blockedRow.querySelector('[data-choice="library"]') as HTMLElement;
      const libraryRadio = within(blockedRow).getByRole('radio', { name: 'Aus Bibliothek übernehmen' });
      expect(libraryRadio).toBeDisabled();
      expect(libraryRadio).not.toBeChecked();
      // Its tooltip wrapper is a flex box the option has to fill (#3236).
      expect(libraryOption).toHaveStyle({ flexGrow: '1' });
      expect(screen.getByTestId('public-crop-sync-pull-blocked-hint-growth_duration_pre_cultivation_days'))
        .toHaveTextContent('Wird nicht übernommen: Der Wert in der Kulturbibliothek liegt außerhalb des erlaubten Bereichs.');
      expect(await tooltipOf(user, libraryOption))
        .toHaveTextContent('Wird nicht übernommen: Der Wert in der Kulturbibliothek liegt außerhalb des erlaubten Bereichs.');
      expect(screen.getByTestId('public-crop-sync-summary'))
        .toHaveTextContent('1 Wert wird in deine Kultur übernommen, davon ersetzt 1 deinen eigenen Wert. 1 Wert wird nicht übernommen.');

      // Pinning the local value moves the field out of the skipped count.
      await user.click(within(blockedRow).getByRole('radio', { name: 'Nur lokal behalten' }));
      expect(screen.getByTestId('public-crop-sync-summary'))
        .toHaveTextContent('1 Wert wird in deine Kultur übernommen, davon ersetzt 1 deinen eigenen Wert. 1 Wert bleibt nur lokal.');
    });
  });

  it('preselects nothing for a library name that is taken and says why (#3515)', () => {
    render(<Harness allowLocal preferOwnValues changes={[
      {
        field: 'name', local_value: 'Spinat (2)', public_value: 'Spinat', pushable: false,
        push_blocked_reason: 'identity', pinnable: false, pin_blocked_reason: 'identity',
        pull_blocked_reason: 'crop_variety_conflict',
      },
      { field: 'notes', local_value: 'Mein Text', public_value: 'Text', pushable: true, pinnable: true },
    ]} />);

    const nameRow = screen.getByTestId('public-crop-sync-row-name');
    for (const radio of within(nameRow).getAllByRole('radio')) {
      expect(radio).toBeDisabled();
      expect(radio).not.toBeChecked();
    }
    expect(screen.getByTestId('public-crop-sync-pull-blocked-hint-name'))
      .toHaveTextContent('Eine Kultur mit diesem Namen und dieser Sorte existiert in diesem Projekt bereits.');
  });

  describe('values a moderator did not accept (#3232)', () => {
    const NOT_ACCEPTED: PublicCropSyncFieldChange[] = [
      {
        field: 'growth_duration_pre_cultivation_days', local_value: 60, public_value: 50, pushable: true, pinnable: true,
        not_accepted: true, moderator_note: 'Bitte eine Quelle angeben.',
      },
      {
        field: 'harvest_duration_days', local_value: 20, public_value: 25, pushable: true, pinnable: true,
        not_accepted: true, moderator_note: '',
      },
      { field: 'notes', local_value: 'Mein Text', public_value: 'Text', pushable: true, pinnable: true },
    ];
    const row = (field: string) => screen.getByTestId(`public-crop-sync-row-${field}`);

    it('marks the field, shows the moderator note there and preselects "Nur lokal"', () => {
      render(<Harness changes={NOT_ACCEPTED} allowLocal />);

      expect(within(row('growth_duration_pre_cultivation_days')).getByText('Vorschlag nicht übernommen')).toBeInTheDocument();
      expect(screen.getByTestId('public-crop-sync-moderator-note-growth_duration_pre_cultivation_days'))
        .toHaveTextContent('Rückmeldung der Moderation: Bitte eine Quelle angeben.');
      expect(within(row('harvest_duration_days')).getByText('Vorschlag nicht übernommen')).toBeInTheDocument();
      expect(screen.queryByTestId('public-crop-sync-moderator-note-harvest_duration_days')).not.toBeInTheDocument();
      expect(within(row('notes')).queryByText('Vorschlag nicht übernommen')).not.toBeInTheDocument();
      for (const field of ['growth_duration_pre_cultivation_days', 'harvest_duration_days']) {
        expect(within(row(field)).getByRole('radio', { name: 'Nur lokal behalten' })).toBeChecked();
      }
      expect(within(row('notes')).getByRole('radio', { name: 'Aus Bibliothek übernehmen' })).toBeChecked();
    });

    it('describes "Meine Kultur" as proposing again and submits only the chosen value', () => {
      render(<Harness changes={NOT_ACCEPTED.slice(0, 2)} allowLocal requiresModeration />);

      fireEvent.click(within(row('growth_duration_pre_cultivation_days')).getByRole('radio', { name: 'Erneut vorschlagen' }));

      expect(within(row('growth_duration_pre_cultivation_days')).getByText('Erneut vorschlagen')).toBeInTheDocument();
      expect(summary()).toHaveTextContent('1 Wert wird zur Prüfung eingereicht, 1 Wert bleibt nur lokal.');
    });

    it('shows a single general note once above the list without repeating it on fields (#3361)', () => {
      render(
        <Harness
          changes={NOT_ACCEPTED}
          moderatorNotes={[
            {
              note: 'Danke, die anderen Werte passen gut.',
              fields: ['growth_duration_pre_cultivation_days', 'harvest_duration_days'],
            },
          ]}
          allowLocal
        />,
      );

      const generalBox = screen.getByTestId('public-crop-sync-general-notes');
      const valueList = screen.getByLabelText('Abweichende Werte');
      expect(generalBox.compareDocumentPosition(valueList) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(generalBox).toHaveTextContent('Rückmeldung der Moderation');
      expect(generalBox).toHaveTextContent('Danke, die anderen Werte passen gut.');
      expect(screen.getAllByText('Danke, die anderen Werte passen gut.')).toHaveLength(1);
      expect(screen.queryByTestId('public-crop-sync-general-note-fields-0')).not.toBeInTheDocument();
      expect(screen.getByTestId('public-crop-sync-moderator-note-growth_duration_pre_cultivation_days'))
        .toHaveTextContent('Rückmeldung der Moderation: Bitte eine Quelle angeben.');
      expect(screen.queryByTestId('public-crop-sync-moderator-note-harvest_duration_days')).not.toBeInTheDocument();
    });

    it('shows nothing above the list when there is no general note (#3361)', () => {
      render(<Harness changes={NOT_ACCEPTED} moderatorNotes={[]} allowLocal />);

      expect(screen.queryByTestId('public-crop-sync-general-notes')).not.toBeInTheDocument();
    });

    it('lists the fields each general note applies to when contributions have different notes (#3361)', () => {
      render(
        <Harness
          changes={[
            {
              field: 'distance_within_row_m', local_value: 0.35, public_value: 0.3, pushable: true, pinnable: true,
              not_accepted: true, moderator_note: '',
            },
            {
              field: 'row_spacing_m', local_value: 0.4, public_value: 0.3, pushable: true, pinnable: true,
              not_accepted: true, moderator_note: '',
            },
            {
              field: 'growth_duration_pre_cultivation_days', local_value: 60, public_value: 50, pushable: true, pinnable: true,
              not_accepted: true, moderator_note: '',
            },
          ]}
          moderatorNotes={[
            { note: 'Bitte Quelle für Abstände nennen.', fields: ['distance_within_row_m', 'row_spacing_m'] },
            { note: 'Wachstumsdauer bitte nochmal prüfen.', fields: ['growth_duration_pre_cultivation_days'] },
          ]}
          allowLocal
        />,
      );

      expect(screen.getByTestId('public-crop-sync-general-note-fields-0'))
        .toHaveTextContent('Pflanzabstand (cm), Reihenabstand (cm)');
      expect(screen.getByTestId('public-crop-sync-general-note-0'))
        .toHaveTextContent('Bitte Quelle für Abstände nennen.');
      expect(screen.getByTestId('public-crop-sync-general-note-fields-1'))
        .toHaveTextContent('Wachstumsdauer (Tage)');
      expect(screen.getByTestId('public-crop-sync-general-note-1'))
        .toHaveTextContent('Wachstumsdauer bitte nochmal prüfen.');
      expect(screen.queryByTestId('public-crop-sync-moderator-note-distance_within_row_m')).not.toBeInTheDocument();
      expect(screen.queryByTestId('public-crop-sync-moderator-note-row_spacing_m')).not.toBeInTheDocument();
      expect(screen.queryByTestId('public-crop-sync-moderator-note-growth_duration_pre_cultivation_days')).not.toBeInTheDocument();
    });

    it('wraps long unbroken general notes with overflow-wrap anywhere (#3361)', () => {
      const longNote = `https://example.org/${'sehrlangerpfad'.repeat(12)}`;
      render(
        <Harness
          changes={NOT_ACCEPTED.slice(0, 2)}
          moderatorNotes={[{ note: longNote, fields: ['growth_duration_pre_cultivation_days', 'harvest_duration_days'] }]}
          allowLocal
        />,
      );

      expect(screen.getByText(longNote)).toHaveStyle({ overflowWrap: 'anywhere' });
    });
  });

  describe('contributing on an already-linked crop (`preferOwnValues`, #3365)', () => {
    const CONTRIBUTE_CHANGES: PublicCropSyncFieldChange[] = [
      { field: 'growth_duration_pre_cultivation_days', local_value: 95, public_value: 90, pushable: true, pinnable: true },
      { field: 'harvest_duration_days', local_value: 20, public_value: 25, pushable: true, pinnable: true },
      {
        field: 'propagation_duration_days', local_value: null, public_value: 14,
        pushable: false, push_blocked_reason: 'empty', pinnable: false, pin_blocked_reason: 'empty',
      },
      { field: 'notes', local_value: 'Eigene Notiz', public_value: 'Text', pushable: false, pinnable: true },
    ];
    const row = (field: string) => screen.getByTestId(`public-crop-sync-row-${field}`);

    it('preselects own values for sharing or pinning, keeps empty values on library and warns when replacing own values (singular & plural)', () => {
      render(<Harness changes={CONTRIBUTE_CHANGES} allowLocal preferOwnValues />);

      expect(within(row('growth_duration_pre_cultivation_days')).getByRole('radio', { name: 'Meinen Wert übernehmen' })).toBeChecked();
      expect(within(row('harvest_duration_days')).getByRole('radio', { name: 'Meinen Wert übernehmen' })).toBeChecked();
      expect(within(row('notes')).getByRole('radio', { name: 'Nur lokal behalten' })).toBeChecked();
      expect(within(row('propagation_duration_days')).getByRole('radio', { name: 'Aus Bibliothek übernehmen' })).toBeChecked();
      expect(within(row('propagation_duration_days')).getByRole('radio', { name: 'Meinen Wert übernehmen' })).toBeDisabled();
      expect(within(row('propagation_duration_days')).getByRole('radio', { name: 'Nur lokal behalten' })).toBeDisabled();

      // Pulling only the empty field does not warn about replacing own values.
      expect(summary()).toHaveTextContent(
        '1 Wert wird in deine Kultur übernommen, 2 Werte werden in der Kulturbibliothek aktualisiert, 1 Wert bleibt nur lokal.',
      );
      expect(summary()).not.toHaveTextContent('davon ersetzt');

      // Choosing Bibliothek for 1 own value adds the singular warning.
      fireEvent.click(within(row('growth_duration_pre_cultivation_days')).getByRole('radio', { name: 'Aus Bibliothek übernehmen' }));
      expect(summary()).toHaveTextContent(
        '2 Werte werden in deine Kultur übernommen, davon ersetzt 1 deinen eigenen Wert. 1 Wert wird in der Kulturbibliothek aktualisiert. 1 Wert bleibt nur lokal.',
      );

      // Choosing Bibliothek for a second own value switches to the plural warning.
      fireEvent.click(within(row('harvest_duration_days')).getByRole('radio', { name: 'Aus Bibliothek übernehmen' }));
      expect(summary()).toHaveTextContent(
        '3 Werte werden in deine Kultur übernommen, davon ersetzen 2 deine eigenen Werte. 1 Wert bleibt nur lokal.',
      );

      // Taking every library value reports all 3 replaced own values.
      fireEvent.click(screen.getByRole('button', { name: 'Alle aus Bibliothek' }));
      expect(summary()).toHaveTextContent(
        '4 Werte werden in deine Kultur übernommen, davon ersetzen 3 deine eigenen Werte.',
      );
    });

    it('shows the singular replaced-own warning for a single changed value in German and French', async () => {
      const single: PublicCropSyncFieldChange[] = [
        { field: 'growth_duration_pre_cultivation_days', local_value: 95, public_value: 90, pushable: true, pinnable: true },
      ];
      const { unmount } = render(<Harness changes={single} allowLocal preferOwnValues />);
      expect(summary()).toHaveTextContent('1 Wert wird in der Kulturbibliothek aktualisiert.');

      fireEvent.click(within(row('growth_duration_pre_cultivation_days')).getByRole('radio', { name: 'Aus Bibliothek übernehmen' }));
      expect(summary()).toHaveTextContent(
        '1 Wert wird in deine Kultur übernommen, davon ersetzt 1 deinen eigenen Wert.',
      );
      unmount();

      try {
        await i18n.changeLanguage('fr');
        render(<Harness changes={single} allowLocal preferOwnValues />);
        fireEvent.click(within(row('growth_duration_pre_cultivation_days')).getByRole('radio', { name: 'Utiliser la valeur de la bibliothèque' }));
        expect(summary()).toHaveTextContent(
          '1 valeur sera reprise dans votre culture, dont 1 remplace votre propre valeur.',
        );
      } finally {
        await i18n.changeLanguage('de');
      }
    });
  });

  describe('changed words in notes (#3445)', () => {
    const SENTENCES = 'Ab März vorziehen und warm stellen. Nach den Eisheiligen auspflanzen.';
    const notesChange = (local: string, published: string): PublicCropSyncFieldChange[] => (
      [{ field: 'notes', local_value: local, public_value: published, pushable: true, pinnable: true }]
    );
    const column = (side: string) => screen.getByTestId(`public-crop-sync-value-content-${side}-notes`);
    const markedWords = (side: string, tag: 'ins' | 'del') => Array.from(
      column(side).querySelectorAll(`${tag}[data-change]`),
      (mark) => Array.from(mark.childNodes)
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent)
        .join(''),
    );

    it('marks the old word in the library column and the new one in both own columns', () => {
      render(<Harness allowLocal changes={notesChange(
        SENTENCES.replace('März', 'April'), SENTENCES,
      )} />);

      expect(markedWords('library', 'del')).toEqual(['März']);
      expect(markedWords('mine', 'ins')).toEqual(['April']);
      expect(markedWords('local', 'ins')).toEqual(['April']);
      expect(column('library').querySelector('del')).toHaveTextContent('Anfang Streichung: März Ende Streichung');
      expect(column('mine').querySelector('ins')).toHaveTextContent('Anfang Ergänzung: April Ende Ergänzung');
      expect(column('mine').querySelector('del')).toBeNull();
      expect(screen.queryByTestId('public-crop-sync-notes-difference')).not.toBeInTheDocument();
    });

    it('turns the marks around when the newer library version is reviewed', () => {
      render(
        <PublicCropSyncPanel
          changes={notesChange(SENTENCES, `${SENTENCES} Reichlich gießen.`)}
          choices={{ notes: 'library' }}
          onChoicesChange={vi.fn()}
          requiresModeration={false}
          allowLocal
          allowShare={false}
        />,
      );

      expect(markedWords('library', 'ins')).toEqual(['Reichlich gießen.']);
      expect(column('local').querySelector('[data-change]')).toBeNull();
    });

    it('says that only formatting differs and marks nothing', () => {
      render(<Harness changes={notesChange(SENTENCES.replace('warm', '**warm**'), SENTENCES)} />);

      expect(screen.getByTestId('public-crop-sync-notes-difference'))
        .toHaveTextContent('Nur Formatierung oder Links unterscheiden sich.');
      expect(screen.getByTestId('public-crop-sync-row-notes').querySelector('[data-change]')).toBeNull();
    });

    it('marks nothing for a new note or a text that has little in common', () => {
      const { rerender } = render(<Harness changes={notesChange(SENTENCES, '')} />);
      expect(screen.getByTestId('public-crop-sync-row-notes').querySelector('[data-change]')).toBeNull();

      rerender(<Harness changes={notesChange('Sow indoors in spring and keep warm.', SENTENCES)} />);
      expect(screen.getByTestId('public-crop-sync-row-notes').querySelector('[data-change]')).toBeNull();
      expect(screen.queryByTestId('public-crop-sync-notes-difference')).not.toBeInTheDocument();
    });

    it('stops comparing once the text is shared as an additional language version', () => {
      function LanguageHarness() {
        const [target, setTarget] = useState<string | undefined>(undefined);
        return (
          <PublicCropSyncPanel
            changes={notesChange('Sow in April and keep warm.', 'Sow in March and keep warm.')}
            choices={{ notes: 'mine' }}
            onChoicesChange={vi.fn()}
            requiresModeration={false}
            allowLocal
            notesLanguageCode="en"
            targetNotesLanguageCode={target}
            onTargetNotesLanguageCodeChange={setTarget}
          />
        );
      }
      render(<LanguageHarness />);
      expect(markedWords('mine', 'ins')).toEqual(['April']);

      fireEvent.click(screen.getByRole('radio', { name: 'Als Version auf Deutsch hinzufügen' }));

      expect(screen.getByTestId('public-crop-sync-row-notes').querySelector('[data-change]')).toBeNull();
    });

    it('starts the shortened text near a change that is below the visible lines, with the full text one click away', () => {
      // jsdom has no layout: place the change below a four-line box.
      const rect = (bottom: number) => ({ top: 0, bottom }) as DOMRect;
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function measure(this: Element) {
        return rect(this.hasAttribute('data-change-anchor') ? 200 : 80);
      });
      vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(200);
      vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(80);

      render(<Harness changes={notesChange(`${SENTENCES} Reichlich gießen.`, SENTENCES)} />);

      expect(column('mine')).toHaveTextContent('Anfang ausgelassen.');
      expect(column('mine')).not.toHaveTextContent('Ab März');
      expect(column('library')).not.toHaveTextContent('Ab März');
      expect(markedWords('mine', 'ins')).toEqual(['Reichlich gießen.']);

      fireEvent.click(screen.getByTestId('public-crop-sync-toggle-notes'));

      expect(column('mine')).toHaveTextContent('Ab März');
      expect(column('mine')).not.toHaveTextContent('Anfang ausgelassen.');
      expect(markedWords('mine', 'ins')).toEqual(['Reichlich gießen.']);
      vi.restoreAllMocks();
    });

    it('keeps the start of the text when the change is visible', () => {
      render(<Harness changes={notesChange(`${SENTENCES} Reichlich gießen.`, SENTENCES)} />);

      expect(column('mine')).toHaveTextContent('Ab März');
      expect(column('mine')).not.toHaveTextContent('Anfang ausgelassen.');
      expect(screen.queryByTestId('public-crop-sync-toggle-notes')).not.toBeInTheDocument();
    });
  });

  describe('replaced own values outside contributing (#3476)', () => {
    const LINK_CHANGES: PublicCropSyncFieldChange[] = [
      { field: 'growth_duration_pre_cultivation_days', local_value: 95, public_value: 90, pushable: true, pinnable: true },
      { field: 'harvest_duration_days', local_value: 20, public_value: 25, pushable: true, pinnable: true, local_inherited: true },
      {
        field: 'propagation_duration_days', local_value: null, public_value: 14,
        pushable: false, push_blocked_reason: 'empty', pinnable: false, pin_blocked_reason: 'empty',
      },
    ];

    it.each([
      ['Meine Kultur', false, 'Meinen Wert übernehmen'],
      ['Nur lokal', true, 'Nur lokal behalten'],
    ])('counts the preselected library values and drops the count on "%s"', (_, allowLocal, optionName) => {
      render(<Harness changes={LINK_CHANGES} allowLocal={allowLocal} />);
      const row = screen.getByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days');
      expect(within(row).getByRole('radio', { name: 'Aus Bibliothek übernehmen' })).toBeChecked();
      // The inherited and the empty value are taken over too, but replace nothing of the crop's own.
      expect(summary()).toHaveTextContent('3 Werte werden in deine Kultur übernommen, davon ersetzt 1 deinen eigenen Wert.');

      fireEvent.click(within(row).getByRole('radio', { name: optionName }));

      expect(summary()).toHaveTextContent('2 Werte werden in deine Kultur übernommen');
      expect(summary()).not.toHaveTextContent('davon ersetz');
    });
  });
});
