import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { plantingPlanAPI } from '../api/api';
import type { HarvestWindowPage, HarvestWindowUpdate, Season } from '../api/types';
import i18n, { loadLanguages } from '../i18n/config';
import { PerennialHarvestWindows } from '../planting-plans/PerennialHarvestWindows';

vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return {
    ...actual,
    plantingPlanAPI: {
      ...actual.plantingPlanAPI,
      setHarvestWindow: vi.fn(),
      resetHarvestWindow: vi.fn(),
    },
  };
});

const season2026: Season = {
  id: 1,
  project: 1,
  label: '2026',
  start_date: '2026-01-01',
  end_date: '2026-12-31',
};

const samplePage: HarvestWindowPage = {
  occurrences: [
    {
      year: 2026,
      default: { start_date: '2026-06-01', end_date: '2026-07-15' },
      override: null,
      conflict: false,
      actual_start_date: null,
      actual_end_date: null,
    },
  ],
  previous_year: null,
  next_year: null,
};

const savedUpdate: HarvestWindowUpdate = {
  harvest_windows_by_year: {
    ...samplePage,
    occurrences: [
      {
        ...samplePage.occurrences[0],
        override: { start_date: '2026-06-05', end_date: '2026-07-20' },
      },
    ],
  },
};

describe('PerennialHarvestWindows (#2711)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await loadLanguages(['de']);
    await i18n.changeLanguage('de');
  });

  it('opens with nothing red and keeps Save disabled only while unchanged', async () => {
    const user = userEvent.setup();
    render(
      <PerennialHarvestWindows
        planId={12}
        page={samplePage}
        season={season2026}
        editable
        onSaved={vi.fn()}
        onPageChange={vi.fn()}
        onDirtyChange={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Dieses Jahr bearbeiten' }));

    const startInput = screen.getByLabelText('Erntebeginn');
    const endInput = screen.getByLabelText('Ernteende');
    const saveButton = screen.getByRole('button', { name: 'Speichern' });

    expect(startInput.closest('form')).toHaveAttribute('novalidate');
    expect(startInput).not.toHaveAttribute('aria-invalid', 'true');
    expect(endInput).not.toHaveAttribute('aria-invalid', 'true');
    expect(saveButton).toBeDisabled();
  });

  it('keeps Save enabled when dates are cleared, shows both field errors, focuses start, and clears on fix', async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    vi.mocked(plantingPlanAPI.setHarvestWindow).mockResolvedValue({ data: savedUpdate } as never);

    render(
      <PerennialHarvestWindows
        planId={12}
        page={samplePage}
        season={season2026}
        editable
        onSaved={onSaved}
        onPageChange={vi.fn()}
        onDirtyChange={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Dieses Jahr bearbeiten' }));

    const startInput = screen.getByLabelText('Erntebeginn') as HTMLInputElement;
    const endInput = screen.getByLabelText('Ernteende') as HTMLInputElement;
    const startScrollSpy = vi.fn();
    const endScrollSpy = vi.fn();
    startInput.closest('.MuiStack-root')!.scrollIntoView = startScrollSpy;
    endInput.closest('.MuiStack-root')!.scrollIntoView = endScrollSpy;

    fireEvent.change(startInput, { target: { value: '' } });
    fireEvent.change(endInput, { target: { value: '' } });

    const saveButton = screen.getByRole('button', { name: 'Speichern' });
    expect(saveButton).toBeEnabled();

    await user.click(saveButton);

    expect(plantingPlanAPI.setHarvestWindow).not.toHaveBeenCalled();
    expect(startInput).toHaveValue('');
    expect(endInput).toHaveValue('');
    expect(startInput).toHaveAttribute('aria-invalid', 'true');
    expect(endInput).toHaveAttribute('aria-invalid', 'true');
    expect(startInput).toHaveAccessibleDescription('Gib einen Erntebeginn ein.');
    expect(endInput).toHaveAccessibleDescription('Gib ein Ernteende ein.');
    await waitFor(() => expect(startInput).toHaveFocus());
    expect(startScrollSpy).toHaveBeenCalled();

    // Fixing start clears start's error immediately while end's error stays visible.
    fireEvent.change(startInput, { target: { value: '2026-06-05' } });
    expect(startInput).not.toHaveAttribute('aria-invalid', 'true');
    expect(endInput).toHaveAttribute('aria-invalid', 'true');

    // Submitting with Enter focuses the remaining invalid field (end).
    fireEvent.submit(startInput.closest('form')!);
    expect(plantingPlanAPI.setHarvestWindow).not.toHaveBeenCalled();
    await waitFor(() => expect(endInput).toHaveFocus());
    expect(endScrollSpy).toHaveBeenCalled();

    // Fixing end clears end's error and allows saving.
    fireEvent.change(endInput, { target: { value: '2026-07-20' } });
    expect(endInput).not.toHaveAttribute('aria-invalid', 'true');

    await user.click(saveButton);
    await waitFor(() => {
      expect(plantingPlanAPI.setHarvestWindow).toHaveBeenCalledWith(
        12,
        2026,
        { start_date: '2026-06-05', end_date: '2026-07-20' },
        undefined,
      );
    });
    expect(onSaved).toHaveBeenCalledWith(savedUpdate, 2026);
  });

  it('keeps Save enabled on reversed dates, marks end invalid, blocks submit and focuses end', async () => {
    const user = userEvent.setup();
    render(
      <PerennialHarvestWindows
        planId={12}
        page={samplePage}
        season={season2026}
        editable
        onSaved={vi.fn()}
        onPageChange={vi.fn()}
        onDirtyChange={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Dieses Jahr bearbeiten' }));

    const startInput = screen.getByLabelText('Erntebeginn');
    const endInput = screen.getByLabelText('Ernteende');

    fireEvent.change(startInput, { target: { value: '2026-08-10' } });
    fireEvent.change(endInput, { target: { value: '2026-08-01' } });

    const saveButton = screen.getByRole('button', { name: 'Speichern' });
    expect(saveButton).toBeEnabled();
    expect(endInput).toHaveAttribute('aria-invalid', 'true');
    expect(endInput).toHaveAccessibleDescription('Das Ernteende muss am oder nach dem Erntebeginn liegen.');

    await user.click(saveButton);
    expect(plantingPlanAPI.setHarvestWindow).not.toHaveBeenCalled();
    await waitFor(() => expect(endInput).toHaveFocus());

    fireEvent.change(endInput, { target: { value: '2026-08-15' } });
    expect(endInput).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('prevents double submission while a save request is in flight', async () => {
    const user = userEvent.setup();
    let resolveSave!: (value: { data: HarvestWindowUpdate }) => void;
    vi.mocked(plantingPlanAPI.setHarvestWindow).mockImplementation(
      () => new Promise(resolve => { resolveSave = resolve; }) as never,
    );

    render(
      <PerennialHarvestWindows
        planId={12}
        page={samplePage}
        season={season2026}
        editable
        onSaved={vi.fn()}
        onPageChange={vi.fn()}
        onDirtyChange={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Dieses Jahr bearbeiten' }));
    const startInput = screen.getByLabelText('Erntebeginn');
    fireEvent.change(startInput, { target: { value: '2026-06-05' } });

    const form = startInput.closest('form')!;
    const saveButton = screen.getByRole('button', { name: 'Speichern' });
    fireEvent.submit(form);
    fireEvent.submit(form);

    expect(plantingPlanAPI.setHarvestWindow).toHaveBeenCalledTimes(1);
    expect(saveButton).toBeDisabled();

    resolveSave({ data: savedUpdate });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Speichern' })).not.toBeInTheDocument());
  });
});
