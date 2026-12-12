import { render, screen, waitFor } from '@testing-library/react';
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

describe('FieldProvenanceDialog (#2418)', () => {
  it('saves updated field-group provenance via versioned publicCropAPI.update', async () => {
    const user = userEvent.setup();
    const updatedCrop: PublicCrop = { ...SAMPLE_CROP, version: 3 };
    vi.mocked(publicCropAPI.update).mockResolvedValueOnce({ data: updatedCrop } as never);
    const onSaved = vi.fn();
    const onClose = vi.fn();

    render(
      <FieldProvenanceDialog
        open
        crop={SAMPLE_CROP}
        onClose={onClose}
        onSaved={onSaved}
      />,
    );

    const dialog = screen.getByTestId('field-provenance-dialog');
    expect(dialog).toBeInTheDocument();

    const saveButton = screen.getByRole('button', { name: /Speichern|Save/i });
    await user.click(saveButton);

    await waitFor(() => {
      expect(publicCropAPI.update).toHaveBeenCalledWith(
        10,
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
});
