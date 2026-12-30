import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { PublicCrop, PublicCropFieldProvenance, PublicCropProposalReview } from '../../api/types';
import { publicCropAPI } from '../../api/api';
import { FieldProvenanceIndicator } from '../components/FieldProvenanceIndicator';
import { FieldProvenanceDialog } from '../components/FieldProvenanceDialog';
import ChangeProposalGroupReview from '../components/ChangeProposalGroupReview';
import {
  buildGroupProvenancePayload,
  type GroupProvenanceDrafts,
} from '../provenanceGroups';

vi.mock('../../api/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/api')>();
  return {
    ...actual,
    publicCropAPI: {
      ...actual.publicCropAPI,
      update: vi.fn(),
    },
  };
});

const SAMPLE_PROVENANCE: PublicCropFieldProvenance = {
  status: 'curated',
  protected: true,
  sources: [
    {
      title: 'ProSpecieRara — Angaben zur Pflanzenanzucht',
      url: 'https://example.org/prospecierara-anzucht.pdf',
      kind: 'extension',
      note: 'Direct sowing reference',
    },
  ],
  scope: 'Central Europe, open field',
  revision: 2,
};

const SAMPLE_CROP: PublicCrop = {
  id: 10,
  name: 'Spinat',
  variety: '',
  version: 2,
  status: 'published',
  germination_temperature_optimal_min_c: 10,
  germination_temperature_optimal_max_c: 20,
  row_spacing_m: 0.25,
  field_provenance: {
    germination_temperature_optimal: SAMPLE_PROVENANCE,
  },
  effective_field_provenance: {
    germination_temperature_optimal: SAMPLE_PROVENANCE,
  },
};

describe('FieldProvenanceIndicator (#2418)', () => {
  it('renders nothing for unverified empty provenance', () => {
    const { container } = render(
      <FieldProvenanceIndicator
        provenance={{ status: 'community', protected: false, sources: [], scope: '' }}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('renders status, protection, clickable https source link, and scope inline', () => {
    render(
      <FieldProvenanceIndicator
        provenance={SAMPLE_PROVENANCE}
        testId="prov-indicator"
      />,
    );
    const indicator = screen.getByTestId('prov-indicator');
    expect(indicator).toHaveTextContent(/Kuratiert|Curated/i);
    expect(indicator).toHaveTextContent(/Geschützt|Protected/i);
    expect(indicator).toHaveTextContent('Central Europe, open field');
    expect(indicator).toHaveTextContent('Direct sowing reference');

    const link = screen.getByRole('link', { name: 'ProSpecieRara — Angaben zur Pflanzenanzucht' });
    expect(link).toHaveAttribute('href', 'https://example.org/prospecierara-anzucht.pdf');
    expect(link).toHaveAttribute('rel', 'nofollow ugc noopener');
  });

  it('never renders unsafe non-http(s) URLs as links and distinguishes unreviewed proposed sources', () => {
    render(
      <FieldProvenanceIndicator
        variant="proposed"
        provenance={{
          status: 'community',
          protected: false,
          sources: [{ title: 'Seed catalog', url: 'javascript:alert(1)', kind: 'seed_supplier' }],
          scope: '',
        }}
        testId="proposed-indicator"
      />,
    );
    const indicator = screen.getByTestId('proposed-indicator');
    expect(indicator).toHaveTextContent(/Vorgeschlagene Quelle|Proposed source/i);
    expect(indicator).toHaveTextContent('Seed catalog');
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});

describe('FieldProvenanceIndicator popover mode (#2839)', () => {
  it('renders nothing for a value without visible provenance', () => {
    const { container } = render(
      <FieldProvenanceIndicator
        display="popover"
        fieldLabel="Reihenabstand"
        provenance={{ status: 'community', protected: false, sources: [], scope: '' }}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('distinguishes source-provided, reviewed/curated, and protected states by icon shape and accessible name', () => {
    render(
      <>
        <FieldProvenanceIndicator
          display="popover"
          fieldLabel="Reihenabstand"
          provenance={{
            status: 'community',
            protected: false,
            sources: [{ title: 'LfL Bayern', url: '' }],
            scope: '',
          }}
          testId="prov-book"
        />
        <FieldProvenanceIndicator
          display="popover"
          fieldLabel="Pflanzabstand"
          provenance={{
            status: 'reviewed',
            protected: false,
            sources: [{ title: 'Bio Austria', url: 'https://example.org/bio' }],
            scope: '',
          }}
          testId="prov-verified"
        />
        <FieldProvenanceIndicator
          display="popover"
          fieldLabel="Keimtemperatur"
          provenance={SAMPLE_PROVENANCE}
          testId="prov-lock"
        />
      </>,
    );

    const bookButton = screen.getByTestId('prov-book');
    expect(bookButton).toHaveAccessibleName(/Reihenabstand.*(Quelle angegeben|Source provided)/i);
    expect(bookButton.querySelector('[data-testid="MenuBookOutlinedIcon"]')).not.toBeNull();

    const verifiedButton = screen.getByTestId('prov-verified');
    expect(verifiedButton).toHaveAccessibleName(/Pflanzabstand.*(Geprüft|Reviewed)/i);
    expect(verifiedButton.querySelector('[data-testid="VerifiedOutlinedIcon"]')).not.toBeNull();

    // Protected takes precedence over curated for the icon shape.
    const lockButton = screen.getByTestId('prov-lock');
    expect(lockButton).toHaveAccessibleName(/Keimtemperatur.*(Kuratiert|Curated).*(Geschützt|Protected)/i);
    expect(lockButton.querySelector('[data-testid="LockOutlinedIcon"]')).not.toBeNull();

    // Citation text is not rendered inline before opening any popover.
    expect(screen.queryByText('LfL Bayern')).not.toBeInTheDocument();
    expect(screen.queryByText('Bio Austria')).not.toBeInTheDocument();
    expect(screen.queryByText('ProSpecieRara — Angaben zur Pflanzenanzucht')).not.toBeInTheDocument();
  });

  it('opens a popover with heading, non-redundant status, safe links, plain unlinked titles, separate note and scope lines', async () => {
    const user = userEvent.setup();
    render(
      <FieldProvenanceIndicator
        display="popover"
        fieldLabel="Reihenabstand"
        provenance={{
          status: 'community',
          protected: false,
          sources: [
            {
              title: 'LfL Merkblatt',
              url: 'https://example.org/lfl',
              kind: 'extension',
              note: 'S. 14, Freiland',
            },
            {
              title: 'Eigene Aufzeichnung',
              url: '',
              kind: 'community',
            },
            {
              title: 'Unsafe link title',
              url: 'javascript:alert(1)',
              kind: 'other',
            },
          ],
          scope: 'Mitteleuropa, Freiland',
        }}
        testId="prov-unreviewed"
      />,
    );

    const trigger = screen.getByTestId('prov-unreviewed');
    await user.click(trigger);

    const dialog = await screen.findByRole('dialog', { name: /^(Quelle|Source)$/i });
    expect(dialog).toBeVisible();
    // Unreviewed source does not repeat "Quelle angegeben" inside the popover.
    expect(dialog).not.toHaveTextContent(/Quelle angegeben|Source provided/i);

    // Linked source renders as safe external link.
    const link = screen.getByRole('link', { name: 'LfL Merkblatt' });
    expect(link).toHaveAttribute('href', 'https://example.org/lfl');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'nofollow ugc noopener');

    // Sources without valid http(s) URL render as plain text, not links.
    expect(dialog).toHaveTextContent('Eigene Aufzeichnung');
    expect(dialog).toHaveTextContent('Unsafe link title');
    expect(screen.getAllByRole('link')).toHaveLength(1);

    // Note and scope appear on their own lines without a dash separator, scope labeled "Gilt für:" / "Applies to:".
    expect(screen.getByText('S. 14, Freiland')).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent('— S. 14, Freiland');
    expect(dialog).toHaveTextContent(/(Gilt für:|Applies to:)\s*Mitteleuropa, Freiland/);
  });

  it('shows reviewed, curated, protected, and inherited status inside the popover when applicable', async () => {
    const user = userEvent.setup();
    render(
      <FieldProvenanceIndicator
        display="popover"
        fieldLabel="Keimtemperatur"
        provenance={{ ...SAMPLE_PROVENANCE, inherited: true }}
        testId="prov-inherited"
      />,
    );

    await user.click(screen.getByTestId('prov-inherited'));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(/Kuratiert|Curated/i);
    expect(dialog).toHaveTextContent(/Übernommen · Geschützt|Inherited · Protected/i);
    expect(dialog).toHaveTextContent('Direct sowing reference');
    expect(dialog).toHaveTextContent(/(Gilt für:|Applies to:)\s*Central Europe, open field/);
  });

  it('opens with keyboard Enter/Space and returns focus to the icon on Escape', async () => {
    const user = userEvent.setup();
    render(
      <FieldProvenanceIndicator
        display="popover"
        fieldLabel="Reihenabstand"
        provenance={SAMPLE_PROVENANCE}
        testId="prov-kbd"
      />,
    );

    const trigger = screen.getByTestId('prov-kbd');
    trigger.focus();
    expect(trigger).toHaveFocus();

    await user.keyboard('{Enter}');
    expect(await screen.findByRole('dialog')).toBeVisible();
    expect(trigger).toHaveAttribute('aria-expanded', 'true');

    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(trigger).toHaveFocus();
    });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    await user.keyboard(' ');
    expect(await screen.findByRole('dialog')).toBeVisible();

    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(trigger).toHaveFocus();
    });

    // Clicking outside (MUI Popover backdrop) also closes the popover and restores focus.
    await user.click(trigger);
    expect(await screen.findByRole('dialog')).toBeVisible();
    const backdrop = document.querySelector('.MuiBackdrop-root');
    expect(backdrop).not.toBeNull();
    await user.click(backdrop as HTMLElement);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(trigger).toHaveFocus();
    });
  });
});

describe('FieldProvenanceDialog (#2418)', () => {
  it('saves updated field-group provenance via versioned publicCropAPI.update and keeps inherited context inline', async () => {
    const user = userEvent.setup();
    const varietyCrop: PublicCrop = {
      ...SAMPLE_CROP,
      id: 11,
      variety: 'Matador',
      row_spacing_m: null,
      field_provenance: {},
      effective_field_provenance: {
        germination_temperature_optimal: { ...SAMPLE_PROVENANCE, inherited: true },
      },
    };
    const updatedCrop: PublicCrop = { ...varietyCrop, version: 3 };
    vi.mocked(publicCropAPI.update).mockResolvedValueOnce({ data: updatedCrop } as never);
    const onSaved = vi.fn();
    const onClose = vi.fn();

    render(
      <FieldProvenanceDialog
        open
        crop={varietyCrop}
        speciesCrop={SAMPLE_CROP}
        onClose={onClose}
        onSaved={onSaved}
      />,
    );

    const dialog = screen.getByTestId('field-provenance-dialog');
    expect(dialog).toBeInTheDocument();
    // Inherited species provenance stays inline in the source management dialog.
    expect(dialog).toHaveTextContent('ProSpecieRara — Angaben zur Pflanzenanzucht');
    expect(dialog).toHaveTextContent('Central Europe, open field');

    const saveButton = screen.getByRole('button', { name: /Speichern|Save/i });
    await user.click(saveButton);

    await waitFor(() => {
      expect(publicCropAPI.update).toHaveBeenCalledWith(
        11,
        expect.objectContaining({
          base_version: 2,
          field_provenance: expect.any(Object),
        }),
      );
    });
    expect(onSaved).toHaveBeenCalledWith(updatedCrop);
    expect(onClose).toHaveBeenCalled();
  });
});

describe('ChangeProposalGroupReview provenance context (#2418)', () => {
  it('displays inherited protection badge, current and proposed provenance, and builds curation payload', async () => {
    const user = userEvent.setup();
    const review: PublicCropProposalReview = {
      proposal: 7,
      proposal_updated_at: '2026-06-01T12:00:00Z',
      kind: 'edit',
      status: 'approvable',
      base_status: 'recorded',
      base_version: 2,
      current_version: 2,
      bulk_eligible: false,
      inherited: {},
      inherits_from: null,
      identity_conflict: null,
      decisions: [],
      groups: [
        {
          key: 'germination_temperature_optimal',
          fields: ['germination_temperature_optimal_min_c', 'germination_temperature_optimal_max_c'],
          status: 'apply',
          base: null,
          current: {
            germination_temperature_optimal_min_c: { value: null, effective: 10, inherited_from: 10 },
            germination_temperature_optimal_max_c: { value: null, effective: 20, inherited_from: 10 },
          },
          proposed: {
            germination_temperature_optimal_min_c: 15,
            germination_temperature_optimal_max_c: 22,
          },
          changes: {
            germination_temperature_optimal_min_c: 'overrides_inherited',
            germination_temperature_optimal_max_c: 'overrides_inherited',
          },
          decidable: true,
          rejectable: true,
          protected: true,
          protected_inherited: true,
          current_provenance: { ...SAMPLE_PROVENANCE, inherited: true },
          proposed_provenance: {
            status: 'community',
            protected: false,
            sources: [{ title: 'Supplier sheet', url: 'https://example.org/supplier', kind: 'seed_supplier' }],
            scope: '',
          },
        },
      ],
    };

    const drafts: GroupProvenanceDrafts = {};
    const onProvenanceChange = vi.fn((group: string, draft) => {
      if (draft) drafts[group] = draft;
    });

    render(
      <ChangeProposalGroupReview
        review={review}
        decisions={{ germination_temperature_optimal: { decision: 'accept', note: '' } }}
        provenanceDrafts={drafts}
        onProvenanceChange={onProvenanceChange}
      />,
    );

    expect(screen.getByTestId('proposal-group-protected-germination_temperature_optimal')).toBeInTheDocument();
    const provBlock = screen.getByTestId('proposal-group-provenance-germination_temperature_optimal');
    expect(provBlock).toHaveTextContent('ProSpecieRara — Angaben zur Pflanzenanzucht');
    expect(provBlock).toHaveTextContent('Supplier sheet');

    const curateButton = screen.getByRole('button', { name: /Quelle & Status festlegen|Set source & status/i });
    await user.click(curateButton);
    expect(onProvenanceChange).toHaveBeenCalledWith(
      'germination_temperature_optimal',
      expect.objectContaining({
        enabled: true,
        status: 'reviewed',
        protected: true,
        sourceTitle: 'Supplier sheet',
      }),
    );

    const payload = buildGroupProvenancePayload(
      review,
      { germination_temperature_optimal: { decision: 'accept', note: '' } },
      drafts,
    );
    expect(payload).toEqual({
      germination_temperature_optimal: {
        status: 'reviewed',
        protected: true,
        scope: '',
        sources: [{ title: 'Supplier sheet', url: 'https://example.org/supplier', kind: 'reference' }],
      },
    });
  });

  it('shows the target language chip on the notes group when notes_language_code is set (#3069)', () => {
    const review: PublicCropProposalReview = {
      proposal: 8,
      proposal_updated_at: '2026-06-01T12:00:00Z',
      kind: 'edit',
      status: 'approvable',
      base_status: 'recorded',
      base_version: 1,
      current_version: 1,
      bulk_eligible: true,
      inherited: {},
      inherits_from: null,
      identity_conflict: null,
      decisions: [],
      groups: [
        {
          key: 'notes',
          fields: ['notes'],
          status: 'apply',
          base: { notes: { value: 'Nur deutsche Beschreibung', effective: 'Nur deutsche Beschreibung', inherited_from: null } },
          current: { notes: { value: 'Nur deutsche Beschreibung', effective: 'Nur deutsche Beschreibung', inherited_from: null } },
          proposed: { notes: 'Mijn Nederlandse beschrijving' },
          changes: { notes: 'changed' },
          decidable: true,
          rejectable: true,
          notes_language_code: 'nl',
        },
      ],
    };

    const { rerender } = render(<ChangeProposalGroupReview review={review} readOnly />);
    expect(screen.getByTestId('proposal-group-notes-language-notes')).toHaveTextContent(/Nederlands|Dutch|Niederländisch/i);

    rerender(
      <ChangeProposalGroupReview
        review={{
          ...review,
          groups: [{ ...review.groups[0], notes_language_code: null }],
        }}
        readOnly
      />,
    );
    expect(screen.queryByTestId('proposal-group-notes-language-notes')).not.toBeInTheDocument();
  });

  it('shows original-language notes as a read-only reference only when adding a new language version (#3392)', () => {
    const newLanguageReview: PublicCropProposalReview = {
      proposal: 9,
      proposal_updated_at: '2026-06-01T12:00:00Z',
      kind: 'edit',
      status: 'approvable',
      base_status: 'recorded',
      base_version: 1,
      current_version: 1,
      bulk_eligible: true,
      inherited: {},
      inherits_from: null,
      identity_conflict: null,
      decisions: [],
      groups: [
        {
          key: 'notes',
          fields: ['notes'],
          status: 'apply',
          base: { notes: { value: '', effective: '', inherited_from: null } },
          current: { notes: { value: '', effective: '', inherited_from: null } },
          proposed: { notes: 'Kräftige Sorte, regelmäßig gießen.' },
          changes: { notes: 'added' },
          decidable: true,
          rejectable: true,
          notes_language_code: 'de',
          notes_original_reference: {
            language_code: 'en',
            text: 'Vigorous variety, water regularly.',
          },
        },
      ],
    };

    const { rerender } = render(<ChangeProposalGroupReview review={newLanguageReview} />);
    const groupCard = screen.getByTestId('proposal-group');
    expect(within(groupCard).getByTestId('proposal-group-notes-language-notes')).toHaveTextContent('Deutsch');
    expect(within(groupCard).getByText('Neu')).toBeInTheDocument();
    expect(within(groupCard).getByText('Kräftige Sorte, regelmäßig gießen.')).toBeInTheDocument();
    expect(within(groupCard).getByText('Nicht gesetzt')).toBeInTheDocument();

    const referenceBox = within(groupCard).getByTestId('proposal-group-notes-original-reference');
    expect(referenceBox).toHaveTextContent('Originalnotizen (Englisch)');
    expect(referenceBox).toHaveTextContent('Vigorous variety, water regularly.');
    // Short text shows no expand toggle.
    expect(within(referenceBox).queryByRole('button', { name: 'Ganzen Text anzeigen' })).not.toBeInTheDocument();

    // Modifying an existing language version: no reference box is rendered.
    rerender(
      <ChangeProposalGroupReview
        review={{
          ...newLanguageReview,
          groups: [
            {
              ...newLanguageReview.groups[0],
              current: { notes: { value: 'Bestehende deutsche Notizen.', effective: 'Bestehende deutsche Notizen.', inherited_from: null } },
              changes: { notes: 'changed' },
              notes_original_reference: null,
            },
          ],
        }}
      />,
    );
    expect(screen.queryByTestId('proposal-group-notes-original-reference')).not.toBeInTheDocument();
    expect(screen.getByText('Bestehende deutsche Notizen.')).toBeInTheDocument();

    // Entry without notes in any language: no reference box is rendered.
    rerender(
      <ChangeProposalGroupReview
        review={{
          ...newLanguageReview,
          groups: [
            {
              ...newLanguageReview.groups[0],
              notes_original_reference: null,
            },
          ],
        }}
      />,
    );
    expect(screen.queryByTestId('proposal-group-notes-original-reference')).not.toBeInTheDocument();
  });

  it('expands and collapses long original-language reference notes via "Ganzen Text anzeigen" (#3392)', async () => {
    const user = userEvent.setup();
    const callbacks: ResizeObserverCallback[] = [];
    const OriginalResizeObserver = globalThis.ResizeObserver;
    class MockResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        callbacks.push(callback);
      }
      observe() { /* noop */ }
      unobserve() { /* noop */ }
      disconnect() { /* noop */ }
    }
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;

    try {
      const longText = Array.from({ length: 8 }, (_, index) => `Line ${index + 1}: Sow in fertile soil.`).join('\n');
      const review: PublicCropProposalReview = {
        proposal: 10,
        proposal_updated_at: '2026-06-01T12:00:00Z',
        kind: 'edit',
        status: 'approvable',
        base_status: 'recorded',
        base_version: 1,
        current_version: 1,
        bulk_eligible: true,
        inherited: {},
        inherits_from: null,
        identity_conflict: null,
        decisions: [],
        groups: [
          {
            key: 'notes',
            fields: ['notes'],
            status: 'apply',
            base: { notes: { value: '', effective: '', inherited_from: null } },
            current: { notes: { value: '', effective: '', inherited_from: null } },
            proposed: { notes: 'Lange deutsche Übersetzung.' },
            changes: { notes: 'added' },
            decidable: true,
            rejectable: true,
            notes_language_code: 'de',
            notes_original_reference: {
              language_code: 'en',
              text: longText,
            },
          },
        ],
      };

      render(<ChangeProposalGroupReview review={review} />);
      const referenceBox = screen.getByTestId('proposal-group-notes-original-reference');
      const textEl = within(referenceBox).getByText(/Line 1: Sow in fertile soil\./);
      Object.defineProperty(textEl, 'clientHeight', { configurable: true, value: 80 });
      Object.defineProperty(textEl, 'scrollHeight', { configurable: true, value: 200 });

      act(() => {
        callbacks.forEach((cb) => cb([], {} as ResizeObserver));
      });

      const showMore = within(referenceBox).getByRole('button', { name: 'Ganzen Text anzeigen' });
      expect(showMore).toHaveAttribute('aria-expanded', 'false');

      await user.click(showMore);
      const showLess = within(referenceBox).getByRole('button', { name: 'Weniger anzeigen' });
      expect(showLess).toHaveAttribute('aria-expanded', 'true');

      await user.click(showLess);
      expect(within(referenceBox).getByRole('button', { name: 'Ganzen Text anzeigen' })).toHaveAttribute('aria-expanded', 'false');
    } finally {
      globalThis.ResizeObserver = OriginalResizeObserver;
    }
  });
});
