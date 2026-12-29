import { useRef, useState, type ReactNode } from 'react';
import type { GridRenderCellParams } from '@mui/x-data-grid';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import { createDialogEditCellRequests, DialogEditCellContext } from '../components/data-grid/DialogEditCellContext';
import { ActualPlanDateCell } from '../planting-plans/PlantingPlanDateCells';
import type { ActualPlanDateDrafts } from '../planting-plans/plantingPlanActualDates';
import type { PlantingPlanActivity } from '../planting-plans/plantingPlanActualDates';

const planned = '2026-07-01';
const transplantLabel = 'Ist-Pflanztermin';
const activities: [PlantingPlanActivity, string][] = [
  ['propagation', 'Ist-Anzuchtbeginn'],
  ['sowing', 'Ist-Aussaattermin'],
  ['transplanting', transplantLabel],
  ['harvestStart', 'Ist-Erntebeginn'],
  ['harvestEnd', 'Ist-Ernteende'],
];
const localizedLabels = [
  ['de', transplantLabel],
  ['en', 'Actual transplanting date'],
  ['fr', 'Date réelle de plantation'],
  ['es', 'Fecha real de trasplante'],
  ['it', 'Data effettiva di trapianto'],
  ['pt', 'Data efetiva de transplantação'],
  ['nl', 'Werkelijke uitplantdatum'],
];

function Harness({ activity = 'transplanting', actual = null, suggested = planned, save, applyPlanned }: {
  activity?: PlantingPlanActivity;
  actual?: string | null;
  suggested?: string | null;
  save: (value: string | null) => Promise<void>;
  /** Present where the Planned view has a date to take a refused one. */
  applyPlanned?: (value: string) => void;
}) {
  const [alert, setAlert] = useState<{ message: string; action: ReactNode } | null>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  const [requests] = useState(createDialogEditCellRequests);
  const [drafts] = useState<ActualPlanDateDrafts>(() => new Map());
  const cell = useRef<HTMLDivElement>(null);
  const api = { setCellFocus: vi.fn(), getCellElement: () => cell.current };
  const params = { id: 1, field: 'date', hasFocus: true, api } as unknown as GridRenderCellParams;
  return <DialogEditCellContext.Provider value={requests}>
    {alert && <div ref={alertRef} role="alert">{alert.message}{alert.action}</div>}
    <button onClick={() => requests.open(1, 'date')}>Edit cell</button>
    <div ref={cell} role="gridcell" tabIndex={-1}>
      <ActualPlanDateCell drafts={drafts} params={params} getEditDates={() => ({ activity, actual, planned: suggested })}
        onSaveActual={(_activity, value) => save(value)}
        getUseAsPlanned={(_dates, value) => applyPlanned ? () => applyPlanned(value) : null}
        futureAlert={{
          show: (message, action) => setAlert({ message, action }),
          clear: message => setAlert(current => current?.message === message ? null : current),
          focusAction: () => alertRef.current?.querySelector('button')?.focus(),
        }}>
        {actual ?? '—'}
      </ActualPlanDateCell>
    </div>
  </DialogEditCellContext.Provider>;
}

const openCell = async (user: ReturnType<typeof userEvent.setup>, name = transplantLabel) => {
  await user.click(screen.getByRole('button', { name: 'Edit cell' }));
  return screen.getByRole('textbox', { name });
};

describe('inline actual date editor', () => {
  it.each(activities)('suggests the plan for %s until explicit confirmation', async (activity, label) => {
    const user = userEvent.setup();
    const save = vi.fn().mockResolvedValue(undefined);
    render(<Harness activity={activity} save={save} />);
    const input = await openCell(user, label);
    expect(screen.getByRole('gridcell')).toContainElement(input);
    expect(input).toHaveValue('01.07.2026');
    expect(input).toHaveFocus();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();

    await user.keyboard('{Escape}');
    expect(input).not.toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
    await openCell(user, label);
    await user.keyboard('{Enter}');
    expect(save).toHaveBeenCalledExactlyOnceWith(planned);
  });

  it('clears the stored date and leaves untouched suggestions unrecorded on Tab', async () => {
    const user = userEvent.setup();
    const save = vi.fn().mockResolvedValue(undefined);
    const view = render(<Harness actual="2026-07-03" save={save} />);
    const input = await openCell(user);
    expect(input).toHaveValue('03.07.2026');
    await user.clear(input);
    await user.keyboard('{Tab}');
    expect(save).toHaveBeenCalledExactlyOnceWith(null);
    await waitFor(() => expect(input).not.toBeInTheDocument());

    view.rerender(<Harness save={save} />);
    await openCell(user);
    await user.keyboard('{Tab}');
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('keeps invalid and rejected input available for correction', async () => {
    const user = userEvent.setup();
    const save = vi.fn().mockRejectedValueOnce(new Error('Rejected')).mockResolvedValue(undefined);
    render(<Harness save={save} />);
    const input = await openCell(user);
    fireEvent.change(input, { target: { value: '31.02.2026' } });
    await user.keyboard('{Enter}');
    expect(input).toHaveValue('31.02.2026');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('Gib ein gültiges Datum ein.');
    expect(save).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '07.07.2026' } });
    await user.keyboard('{Enter}');
    expect(input).toHaveValue('07.07.2026');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    await user.keyboard('{Enter}');
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith('2026-07-07');
    await waitFor(() => expect(input).not.toBeInTheDocument());
  });

  it.each(activities)('refuses a future %s date and hands it to the planned one (#3205)', async (activity, label) => {
    const user = userEvent.setup();
    const save = vi.fn();
    const applyPlanned = vi.fn();
    render(<Harness activity={activity} save={save} applyPlanned={applyPlanned} />);
    const input = await openCell(user, label);
    fireEvent.change(input, { target: { value: '15.07.2099' } });
    await user.keyboard('{Enter}');

    expect(save).not.toHaveBeenCalled();
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription(`${label}: Dieses Datum liegt in der Zukunft.`);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent(`${label}: Dieses Datum liegt in der Zukunft.`);

    await user.keyboard('{Tab}');
    const action = screen.getByRole('button', { name: 'Als Plandatum übernehmen' });
    await waitFor(() => expect(action).toHaveFocus());
    await user.keyboard('{Enter}');
    expect(applyPlanned).toHaveBeenCalledExactlyOnceWith('2099-07-15');
    expect(save).not.toHaveBeenCalled();
    expect(input).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('refuses a future date without a button where no planned date can take it', async () => {
    const user = userEvent.setup();
    const save = vi.fn().mockResolvedValue(undefined);
    render(<Harness activity="harvestStart" save={save} />);
    const input = await openCell(user, 'Ist-Erntebeginn');
    fireEvent.change(input, { target: { value: '15.07.2099' } });
    await user.keyboard('{Tab}');

    expect(screen.getByRole('alert')).toHaveTextContent('Ist-Erntebeginn: Dieses Datum liegt in der Zukunft.');
    expect(screen.queryByRole('button', { name: 'Als Plandatum übernehmen' })).not.toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();

    // Correcting the date withdraws the refusal.
    fireEvent.change(input, { target: { value: '15.07.2026' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.keyboard('{Enter}');
    expect(save).toHaveBeenCalledExactlyOnceWith('2026-07-15');
  });

  it('offers the button for an already stored future date and keeps it on an unchanged save', async () => {
    const user = userEvent.setup();
    const save = vi.fn();
    render(<Harness actual="2099-07-15" save={save} applyPlanned={vi.fn()} />);
    const input = await openCell(user);
    expect(screen.getByRole('button', { name: 'Als Plandatum übernehmen' })).toBeInTheDocument();
    await user.keyboard('{Enter}');
    expect(save).not.toHaveBeenCalled();
    expect(input).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it("saves the user's own today", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      // Shortly after local midnight, when UTC may still be on the day before.
      vi.setSystemTime(new Date(2026, 6, 15, 0, 5));
      const user = userEvent.setup();
      const save = vi.fn().mockResolvedValue(undefined);
      render(<Harness save={save} />);
      const input = await openCell(user);
      fireEvent.change(input, { target: { value: '15.07.2026' } });
      await user.keyboard('{Enter}');
      expect(save).toHaveBeenCalledExactlyOnceWith('2026-07-15');
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts blank without stored or planned data and confirms the native picker selection', async () => {
    const user = userEvent.setup();
    const save = vi.fn().mockResolvedValue(undefined);
    render(<Harness suggested={null} save={save} />);
    expect(await openCell(user)).toHaveValue('');
    const picker = screen.getByRole('gridcell').querySelector<HTMLInputElement>('input[type="date"]')!;
    fireEvent.change(picker, { target: { value: '2026-07-15' } });
    expect(save).toHaveBeenCalledExactlyOnceWith('2026-07-15');
  });

  it('keeps focus in an editor reopened before the previous focus restoration runs', () => {
    const frames: FrameRequestCallback[] = [];
    const requestFrame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => frames.push(callback));
    const save = vi.fn();
    try {
      render(<Harness save={save} />);
      const edit = screen.getByRole('button', { name: 'Edit cell' });
      fireEvent.click(edit);
      fireEvent.keyDown(screen.getByRole('textbox', { name: transplantLabel }), { key: 'Escape' });
      expect(screen.queryByRole('textbox', { name: transplantLabel })).not.toBeInTheDocument();

      fireEvent.click(edit);
      const input = screen.getByRole('textbox', { name: transplantLabel });
      expect(input).toHaveFocus();
      act(() => frames.forEach(frame => frame(0)));
      expect(input).toHaveFocus();
      expect(save).not.toHaveBeenCalled();
    } finally {
      requestFrame.mockRestore();
    }
  });

  it.each(localizedLabels)('labels the actual input in %s', async (language, label, expectedValue) => {
    await i18n.changeLanguage(language);
    const view = render(<Harness save={vi.fn()} />);
    try {
      expect(await openCell(userEvent.setup(), label)).toHaveValue(expectedValue);
    } finally {
      view.unmount();
      await i18n.changeLanguage('de');
    }
  });
});
