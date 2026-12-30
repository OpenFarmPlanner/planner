import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import type { CropLayoutPlacementPreview } from '../api/types';
import { CropLayoutCorrectionContent } from '../planting-plans/CropLayoutCorrectionContent';
import { UsCustomaryProject } from './helpers/unitSystem';

const totals = { area_sqm: 10, row_count: 2, row_metres: 6.096, plants: 40 };
const preview = {
  before: totals,
  after: { ...totals, row_metres: 3.048 },
  recorded_work: {
    events: { count: 0, items: [] },
    harvests: { count: 1, items: [{ id: 1, date: '2026-07-01', quantity: '1.36077711', unit: 'kg' }] },
    losses: { count: 0, items: [] },
  },
} as unknown as CropLayoutPlacementPreview;

describe('CropLayoutCorrectionContent', () => {
  it('shows row lengths and recorded harvests in the units of the project (#3231)', () => {
    const content = <MemoryRouter><CropLayoutCorrectionContent preview={preview} planId={1} /></MemoryRouter>;
    const { unmount } = render(<UsCustomaryProject>{content}</UsCustomaryProject>);
    expect(screen.getByText(/20 → 10.*ft/)).toBeInTheDocument();
    expect(screen.getByText(/\b3\s+lb/)).toBeInTheDocument();
    unmount();

    render(content);
    expect(screen.getByText(/6,096 → 3,048.*m/)).toBeInTheDocument();
    expect(screen.getByText(/1,360777\s+kg/)).toBeInTheDocument();
  });
});
