import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Crop } from '../api/api';
import { CropMobileSelectorDialog } from '../crops/CropMobileSelectorDialog';

const crop: Crop = {
  id: 58,
  name: 'Tomate',
  variety: 'Roma',
  crop_family: 'Nachtschatten',
  display_color: '',
};

const secondVariety: Crop = {
  id: 59,
  name: 'Tomate',
  variety: 'Cherry',
  crop_family: 'Nachtschatten',
  display_color: '',
};

function pixelValue(element: Element, property: 'minHeight' | 'width' | 'height'): number {
  return Number.parseFloat(window.getComputedStyle(element)[property] || '0');
}

describe('CropMobileSelectorDialog', () => {
  beforeEach(() => {
    window.history.replaceState({ page: 'crops' }, '', '/app/crops?cropId=58');
  });

  it('closes from browser back without changing the current route', async () => {
    const onClose = vi.fn();

    render(
      <CropMobileSelectorDialog
        open
        onClose={onClose}
        selectorControl={<div />}
        crops={[crop]}
        selectedCropId={crop.id}
        onSelect={vi.fn()}
        t={((key: string) => key) as never}
      />,
    );

    expect(await screen.findByRole('dialog')).toBeVisible();
    expect(window.history.state).toMatchObject({
      openFarmPlannerCropSelector: expect.any(String),
    });

    act(() => {
      window.history.back();
    });

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(window.location.pathname).toBe('/app/crops');
      expect(window.location.search).toBe('?cropId=58');
    });
  });

  it('gives every row and the expand toggle a mobile-sized touch target', async () => {
    render(
      <CropMobileSelectorDialog
        open
        onClose={vi.fn()}
        selectorControl={<div />}
        crops={[crop, secondVariety]}
        selectedCropId={crop.id}
        onSelect={vi.fn()}
        t={((key: string) => key) as never}
      />,
    );

    const rows = await screen.findAllByRole('option');
    expect(rows.length).toBeGreaterThan(1);
    rows.forEach((row) => {
      expect(pixelValue(row, 'minHeight')).toBeGreaterThanOrEqual(48);
    });

    const toggle = screen.getByRole('button', { name: /hierarchy\.(expand|collapse)Crop/ });
    expect(pixelValue(toggle, 'width')).toBeGreaterThanOrEqual(44);
    expect(pixelValue(toggle, 'height')).toBeGreaterThanOrEqual(44);
  });

  it('uses one list Tab stop and lets the keyboard open a group without choosing a variety', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <CropMobileSelectorDialog
        open
        onClose={vi.fn()}
        selectorControl={<input aria-label="Kulturen suchen" />}
        crops={[crop, secondVariety]}
        selectedCropId={undefined}
        onSelect={onSelect}
        t={((key: string) => key) as never}
      />,
    );

    await user.click(screen.getByRole('textbox'));
    await user.tab();
    const group = screen.getByRole('option', { name: 'Tomate', exact: true });
    expect(group).toHaveFocus();
    expect(screen.queryByRole('button', { name: /moreActions|Weitere Aktionen/ })).not.toBeInTheDocument();

    await user.keyboard('{ArrowLeft}');
    expect(group).toHaveAttribute('aria-expanded', 'false');
    await user.keyboard('{ArrowRight}');
    expect(group).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getAllByRole('option').filter(row => row.tabIndex === 0)).toEqual([group]);
    expect(onSelect).not.toHaveBeenCalled();

    await user.keyboard('{ArrowDown}');
    const variety = screen.getByRole('option', { name: 'Roma', exact: true });
    expect(variety).toHaveFocus();
    expect(screen.getAllByRole('option').filter(row => row.tabIndex === 0)).toEqual([variety]);
    expect(onSelect).not.toHaveBeenCalled();
    await user.keyboard(' ');
    expect(onSelect).toHaveBeenCalledWith(crop, 'variety', expect.any(String));
  });

  it.each([
    ['push', { source_public_crop: 1 }],
    ['pull', { source_public_crop: 1, public_update_available: true }],
    ['notAccepted', { source_public_crop: 1, public_publish_blocked_reason: 'values_not_accepted' as const }],
    ['upToDate', { source_public_crop: 1, public_publish_blocked_reason: 'no_changes' as const }],
    ['notLinked', {}],
  ])('shows the %s library status in the row and its name', async (visual, state) => {
    const onSelect = vi.fn();
    render(
      <CropMobileSelectorDialog
        open
        onClose={vi.fn()}
        selectorControl={<div />}
        crops={[{ ...crop, ...state }]}
        selectedCropId={undefined}
        onSelect={onSelect}
        showLibraryStatus
        t={((key: string) => key) as never}
      />,
    );

    // The heading has no entry of its own, so only the variety row has a symbol.
    await userEvent.click(await screen.findByRole('option', { name: 'Tomate' }));
    const symbol = await screen.findByTestId('crop-list-library-status');
    expect(symbol).toHaveAttribute('data-status', visual);
    expect(screen.getByRole('option', { name: /^Roma, library\./ })).toContainElement(symbol);
    onSelect.mockClear();
    await userEvent.click(symbol);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: crop.id }), 'variety', expect.any(String));
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });
});
