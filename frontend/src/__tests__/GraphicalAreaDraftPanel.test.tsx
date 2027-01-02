import { useState, type ComponentProps } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GraphicalAreaDraftPanel,
  GraphicalDimensionToolbar,
  type AreaMeasurements,
} from '../pages/GraphicalAreaDraftPanel';
import { UsCustomaryProject } from './helpers/unitSystem';

function ControlledDraftPanel({
  initialValues = { name: '', lengthM: null, widthM: null },
  blockedReason = null,
  placementIssue = null,
  canDraw = true,
  saving = false,
  onSave = vi.fn(),
}: {
  initialValues?: AreaMeasurements;
  blockedReason?: string | null;
  placementIssue?: string | null;
  canDraw?: boolean;
  saving?: boolean;
  onSave?: () => void;
}) {
  const [values, setValues] = useState<AreaMeasurements>(initialValues);
  const [issue, setIssue] = useState<string | null>(placementIssue);
  return (
    <GraphicalAreaDraftPanel
      title="Neue Parzelle"
      values={values}
      blockedReason={blockedReason}
      placementIssue={issue}
      canDraw={canDraw}
      saving={saving}
      error={null}
      onChange={next => {
        setValues(next);
        if (issue && next.lengthM !== null && next.lengthM <= 20) setIssue(null);
      }}
      onNudge={vi.fn()}
      onSave={onSave}
      onCancel={vi.fn()}
    />
  );
}

function ControlledDimensionToolbar({
  initialLength = 20 as number | null,
  initialWidth = 10 as number | null,
  initialDeclaredArea,
  allowPartial = false,
  correction = false,
  saving = false,
  reviewCurrent,
  onSave = vi.fn(),
  automatic = false,
  savedHistory,
}: {
  initialLength?: number | null;
  initialWidth?: number | null;
  initialDeclaredArea?: string;
  allowPartial?: boolean;
  correction?: boolean;
  saving?: boolean;
  reviewCurrent?: () => void;
  onSave?: () => void;
  automatic?: boolean;
  savedHistory?: ComponentProps<typeof GraphicalDimensionToolbar>['savedHistory'];
}) {
  const [lengthM, setLengthM] = useState<number | null>(initialLength);
  const [widthM, setWidthM] = useState<number | null>(initialWidth);
  const [declaredArea, setDeclaredArea] = useState<string | undefined>(initialDeclaredArea);
  const [stored, setStored] = useState({ lengthM: initialLength, widthM: initialWidth });
  const unchanged = lengthM === stored.lengthM && widthM === stored.widthM && declaredArea === initialDeclaredArea;
  return (
    <GraphicalDimensionToolbar
      name="Nordparzelle"
      correction={correction}
      automatic={automatic}
      savedHistory={savedHistory}
      allowPartial={allowPartial}
      values={{ lengthM, widthM, declaredArea }}
      notice={null}
      saving={saving}
      error={null}
      unchanged={unchanged}
      reviewCurrent={reviewCurrent}
      focusInputs={false}
      onChange={(nextLength, nextWidth) => {
        setLengthM(nextLength);
        setWidthM(nextWidth);
      }}
      onDeclaredAreaChange={initialDeclaredArea !== undefined ? setDeclaredArea : undefined}
      onSave={() => {
        // The automatic editor stores what it saves, so nothing is unsaved afterwards.
        if (automatic) setStored({ lengthM, widthM });
        onSave();
      }}
      onCancel={vi.fn()}
      onEscape={vi.fn()}
    />
  );
}

describe('GraphicalAreaDraftPanel (#2711)', () => {
  it('opens without red errors and shows all field errors and focuses Name on empty submit', async () => {
    const onSave = vi.fn();
    render(<ControlledDraftPanel onSave={onSave} />);
    const panel = screen.getByTestId('graphical-area-draft');
    const name = within(panel).getByRole('textbox', { name: 'Name' });
    const length = within(panel).getByRole('textbox', { name: 'Länge (m)' });
    const width = within(panel).getByRole('textbox', { name: 'Breite (m)' });
    const save = within(panel).getByRole('button', { name: 'Speichern' });

    expect(panel.querySelector('form')).toHaveAttribute('novalidate');
    expect(save).toBeEnabled();
    expect(name).toHaveAttribute('aria-invalid', 'false');
    expect(length).toHaveAttribute('aria-invalid', 'false');
    expect(width).toHaveAttribute('aria-invalid', 'false');

    fireEvent.click(save);

    expect(onSave).not.toHaveBeenCalled();
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(length).toHaveAttribute('aria-invalid', 'true');
    expect(width).toHaveAttribute('aria-invalid', 'true');
    expect(within(panel).getByText('Gib einen Namen ein.')).toBeInTheDocument();
    expect(within(panel).getByText('Gib eine Länge ein.')).toBeInTheDocument();
    expect(within(panel).getByText('Gib eine Breite ein.')).toBeInTheDocument();
    // Existing helper status stays visible alongside the field errors.
    expect(within(panel).getByRole('status')).toHaveTextContent(
      'Länge und Breite eingeben oder in der Grafik aufziehen.',
    );
    await waitFor(() => expect(name).toHaveFocus());

    // Fixing each field clears only its own error immediately.
    fireEvent.change(name, { target: { value: 'Parzelle A' } });
    expect(name).toHaveAttribute('aria-invalid', 'false');
    expect(length).toHaveAttribute('aria-invalid', 'true');

    fireEvent.change(length, { target: { value: '12' } });
    expect(length).toHaveAttribute('aria-invalid', 'false');
    expect(width).toHaveAttribute('aria-invalid', 'true');

    // Re-submitting with only Width missing focuses Width.
    fireEvent.click(save);
    expect(onSave).not.toHaveBeenCalled();
    await waitFor(() => expect(width).toHaveFocus());

    fireEvent.change(width, { target: { value: '4,5' } });
    expect(width).toHaveAttribute('aria-invalid', 'false');

    fireEvent.click(save);
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('rejects whitespace-only name and invalid numbers while preserving input', async () => {
    const onSave = vi.fn();
    render(<ControlledDraftPanel onSave={onSave} />);
    const panel = screen.getByTestId('graphical-area-draft');
    const name = within(panel).getByRole('textbox', { name: 'Name' });
    const length = within(panel).getByRole('textbox', { name: 'Länge (m)' });
    const width = within(panel).getByRole('textbox', { name: 'Breite (m)' });

    fireEvent.change(name, { target: { value: '   ' } });
    fireEvent.change(length, { target: { value: '-5' } });
    fireEvent.change(width, { target: { value: '0' } });
    fireEvent.submit(panel.querySelector('form')!);

    expect(onSave).not.toHaveBeenCalled();
    expect(name).toHaveValue('   ');
    expect(length).toHaveValue('-5');
    expect(width).toHaveValue('0');
    expect(within(panel).getByText('Gib einen Namen ein.')).toBeInTheDocument();
    expect(within(panel).getAllByText('Muss größer als 0 sein.')).toHaveLength(2);
    await waitFor(() => expect(name).toHaveFocus());
  });

  it('keeps Save enabled on placementIssue, links no-fit alert to dimensions on submit, and clears on fix', async () => {
    const onSave = vi.fn();
    render(
      <ControlledDraftPanel
        initialValues={{ name: 'Große Parzelle', lengthM: 25, widthM: 5 }}
        placementIssue="Passt nicht in den freien Bereich des Standorts. Maße anpassen oder freien Bereich aufziehen."
        onSave={onSave}
      />,
    );
    const panel = screen.getByTestId('graphical-area-draft');
    const length = within(panel).getByRole('textbox', { name: 'Länge (m)' });
    const width = within(panel).getByRole('textbox', { name: 'Breite (m)' });
    const save = within(panel).getByRole('button', { name: 'Speichern' });

    expect(save).toBeEnabled();
    expect(length).toHaveAttribute('aria-invalid', 'false');

    fireEvent.click(save);

    expect(onSave).not.toHaveBeenCalled();
    expect(length).toHaveAttribute('aria-invalid', 'true');
    expect(width).toHaveAttribute('aria-invalid', 'true');
    const alert = within(panel).getByTestId('graphical-area-draft-no-fit');
    expect(length.getAttribute('aria-describedby')).toBe(alert.id);
    expect(width.getAttribute('aria-describedby')).toBe(alert.id);
    await waitFor(() => expect(length).toHaveFocus());

    fireEvent.change(length, { target: { value: '12' } });
    expect(length).toHaveAttribute('aria-invalid', 'false');
    expect(width).toHaveAttribute('aria-invalid', 'false');
  });

  it('keeps Save disabled when blocked by an unmeasured parent or while saving', () => {
    const onSave = vi.fn();
    const { rerender } = render(
      <ControlledDraftPanel
        blockedReason="Trage zuerst Länge und Breite der Parzelle ein, um Beete maßstabsgetreu zu platzieren."
        onSave={onSave}
      />,
    );
    const panel = screen.getByTestId('graphical-area-draft');
    expect(within(panel).getByRole('button', { name: 'Speichern' })).toBeDisabled();
    fireEvent.submit(panel.querySelector('form')!);
    expect(onSave).not.toHaveBeenCalled();

    rerender(
      <GraphicalAreaDraftPanel
        title="Neue Parzelle"
        values={{ name: 'Parzelle A', lengthM: 10, widthM: 5 }}
        blockedReason={null}
        saving
        error={null}
        onChange={vi.fn()}
        onNudge={vi.fn()}
        onSave={onSave}
        onCancel={vi.fn()}
      />,
    );
    expect(within(panel).getByRole('button', { name: 'Speichern' })).toBeDisabled();
    fireEvent.submit(panel.querySelector('form')!);
    expect(onSave).not.toHaveBeenCalled();
  });
});

describe('GraphicalDimensionToolbar (#2711)', () => {
  it('keeps Save disabled while unchanged, then enables and validates missing or invalid dimensions on submit', async () => {
    const onSave = vi.fn();
    render(<ControlledDimensionToolbar onSave={onSave} />);
    const toolbar = screen.getByTestId('graphical-area-dimensions');
    const length = within(toolbar).getByRole('textbox', { name: 'Länge (m)' });
    const width = within(toolbar).getByRole('textbox', { name: 'Breite (m)' });
    const save = within(toolbar).getByRole('button', { name: 'Speichern' });

    // Unchanged stays disabled (out of scope per #2711).
    expect(save).toBeDisabled();

    fireEvent.change(length, { target: { value: '' } });
    fireEvent.change(width, { target: { value: '-2' } });
    expect(save).toBeEnabled();

    fireEvent.click(save);
    expect(onSave).not.toHaveBeenCalled();
    expect(length).toHaveAttribute('aria-invalid', 'true');
    expect(width).toHaveAttribute('aria-invalid', 'true');
    expect(within(toolbar).getByText('Gib eine Länge ein.')).toBeInTheDocument();
    expect(within(toolbar).getByText('Muss größer als 0 sein.')).toBeInTheDocument();
    expect(width).toHaveValue('-2');
    await waitFor(() => expect(length).toHaveFocus());

    fireEvent.change(length, { target: { value: '22' } });
    expect(length).toHaveAttribute('aria-invalid', 'false');
    expect(width).toHaveAttribute('aria-invalid', 'true');

    fireEvent.click(save);
    expect(onSave).not.toHaveBeenCalled();
    await waitFor(() => expect(width).toHaveFocus());

    fireEvent.change(width, { target: { value: '11' } });
    expect(width).toHaveAttribute('aria-invalid', 'false');
    fireEvent.click(save);
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('enables Save when typing invalid text into an initially unmeasured area', async () => {
    const onSave = vi.fn();
    render(<ControlledDimensionToolbar initialLength={null} initialWidth={null} onSave={onSave} />);
    const toolbar = screen.getByTestId('graphical-area-dimensions');
    const length = within(toolbar).getByRole('textbox', { name: 'Länge (m)' });
    const width = within(toolbar).getByRole('textbox', { name: 'Breite (m)' });
    const save = within(toolbar).getByRole('button', { name: 'Speichern' });

    expect(save).toBeDisabled();
    fireEvent.change(length, { target: { value: 'abc' } });
    expect(save).toBeEnabled();

    fireEvent.click(save);
    expect(onSave).not.toHaveBeenCalled();
    expect(length).toHaveAttribute('aria-invalid', 'true');
    expect(width).toHaveAttribute('aria-invalid', 'true');
    expect(within(toolbar).getByText('Muss größer als 0 sein.')).toBeInTheDocument();
    expect(within(toolbar).getByText('Gib eine Breite ein.')).toBeInTheDocument();
    await waitFor(() => expect(length).toHaveFocus());
  });

  it('validates partial corrections when a side is invalid or both sides are cleared', async () => {
    const onSave = vi.fn();
    render(
      <ControlledDimensionToolbar
        initialLength={9}
        initialWidth={null}
        allowPartial
        correction
        onSave={onSave}
      />,
    );
    const toolbar = screen.getByTestId('graphical-area-dimensions');
    const length = within(toolbar).getByRole('textbox', { name: 'Länge (m)' });
    const width = within(toolbar).getByRole('textbox', { name: 'Breite (m)' });
    const save = within(toolbar).getByRole('button', { name: 'Speichern' });

    fireEvent.change(length, { target: { value: '10' } });
    fireEvent.change(width, { target: { value: 'ungültig' } });
    expect(save).toBeEnabled();

    fireEvent.click(save);
    expect(onSave).not.toHaveBeenCalled();
    expect(length).toHaveAttribute('aria-invalid', 'false');
    expect(width).toHaveAttribute('aria-invalid', 'true');
    expect(within(toolbar).getByText('Muss größer als 0 sein.')).toBeInTheDocument();
    await waitFor(() => expect(width).toHaveFocus());

    // Clearing both sides requires at least one side.
    fireEvent.change(length, { target: { value: '' } });
    fireEvent.change(width, { target: { value: '' } });
    fireEvent.click(save);
    expect(onSave).not.toHaveBeenCalled();
    expect(length).toHaveAttribute('aria-invalid', 'true');
    expect(width).toHaveAttribute('aria-invalid', 'true');
    expect(within(toolbar).getByText('Gib mindestens Länge oder Breite ein.')).toBeInTheDocument();
    await waitFor(() => expect(length).toHaveFocus());

    fireEvent.change(length, { target: { value: '10' } });
    expect(length).toHaveAttribute('aria-invalid', 'false');
    expect(width).toHaveAttribute('aria-invalid', 'false');
  });

  it('validates declared area edits on submit and clears errors on fix', async () => {
    const onSave = vi.fn();
    render(
      <ControlledDimensionToolbar
        initialLength={null}
        initialWidth={null}
        initialDeclaredArea="50"
        correction
        onSave={onSave}
      />,
    );
    const toolbar = screen.getByTestId('graphical-area-dimensions');
    const area = within(toolbar).getByRole('textbox', { name: 'Fläche (m²)' });
    const save = within(toolbar).getByRole('button', { name: 'Speichern' });

    expect(save).toBeDisabled();
    fireEvent.change(area, { target: { value: '' } });
    expect(save).toBeEnabled();

    fireEvent.click(save);
    expect(onSave).not.toHaveBeenCalled();
    expect(area).toHaveAttribute('aria-invalid', 'true');
    expect(within(toolbar).getByText('Gib eine Fläche ein.')).toBeInTheDocument();
    await waitFor(() => expect(area).toHaveFocus());

    fireEvent.change(area, { target: { value: '0' } });
    expect(within(toolbar).getByText('Muss größer als 0 sein.')).toBeInTheDocument();

    fireEvent.change(area, { target: { value: '60' } });
    expect(area).toHaveAttribute('aria-invalid', 'false');
    fireEvent.click(save);
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('keeps Save disabled on stale conflict or while saving', () => {
    const onSave = vi.fn();
    const { rerender } = render(
      <ControlledDimensionToolbar reviewCurrent={vi.fn()} onSave={onSave} />,
    );
    const toolbar = screen.getByTestId('graphical-area-dimensions');
    fireEvent.change(within(toolbar).getByRole('textbox', { name: 'Länge (m)' }), { target: { value: '25' } });
    expect(within(toolbar).getByRole('button', { name: 'Speichern' })).toBeDisabled();

    rerender(
      <ControlledDimensionToolbar saving onSave={onSave} />,
    );
    expect(within(toolbar).getByRole('button', { name: 'Speichern' })).toBeDisabled();
  });
});

describe('area measurements in a US project (#3231)', () => {
  it('takes feet, shows square feet and names the steps of the arrow keys', () => {
    const save = vi.fn();
    render(<ControlledDraftPanel onSave={save} />, { wrapper: UsCustomaryProject });
    const panel = screen.getByTestId('graphical-area-draft');
    fireEvent.change(within(panel).getByRole('textbox', { name: 'Name' }), { target: { value: 'Bed' } });
    fireEvent.change(within(panel).getByRole('textbox', { name: 'Länge (ft)' }), { target: { value: '100' } });
    fireEvent.change(within(panel).getByRole('textbox', { name: 'Breite (ft)' }), { target: { value: '2,5' } });
    expect(within(panel).getByRole('status')).toHaveTextContent('Fläche: 250 ft²');
    expect(panel).toHaveTextContent('3-in-Schritten');
    expect(panel).not.toHaveTextContent(/cm|m²/);
  });

  it('keeps a metric side when its shown number is typed again', () => {
    render(<ControlledDimensionToolbar initialLength={6} initialWidth={1.2} />, { wrapper: UsCustomaryProject });
    const width = screen.getByRole('textbox', { name: 'Breite (ft)' });
    expect(width).toHaveValue('3,94');
    const save = screen.getByRole('button', { name: 'Speichern' });
    const unchanged = save.hasAttribute('disabled');
    fireEvent.change(width, { target: { value: '4' } });
    fireEvent.change(width, { target: { value: '3,94' } });
    expect(save.hasAttribute('disabled')).toBe(unchanged);
  });
});

describe('Undo and redo keys in the saved size fields (#3600)', () => {
  const renderFields = (props: { saving?: boolean; canRedo?: boolean } = {}) => {
    const history = { canUndo: true, canRedo: props.canRedo ?? true, onUndo: vi.fn(), onRedo: vi.fn() };
    render(<ControlledDimensionToolbar automatic saving={props.saving} savedHistory={history} />);
    return { history, length: screen.getByRole('textbox', { name: 'Länge (m)' }) };
  };
  const typeAndSave = (input: HTMLElement) => {
    fireEvent.change(input, { target: { value: '10' } });
    fireEvent.keyDown(input, { key: 'Enter' });
  };
  /** True when the browser's own handling of the key still runs. */
  const press = (target: HTMLElement, key: string, modifiers: Partial<KeyboardEventInit> = { ctrlKey: true }) =>
    fireEvent.keyDown(target, { key, ...modifiers });

  afterEach(() => { vi.restoreAllMocks(); });

  it('steps through the saved changes once the typed size is saved', () => {
    const { history, length } = renderFields();
    typeAndSave(length);
    expect(press(length, 'z')).toBe(false);
    expect(press(length, 'y')).toBe(false);
    expect(press(length, 'Z', { ctrlKey: true, shiftKey: true })).toBe(false);
    expect(history.onUndo).toHaveBeenCalledTimes(1);
    expect(history.onRedo).toHaveBeenCalledTimes(2);
  });

  it('leaves the keys to the field while the typed text is unsaved', () => {
    const { history, length } = renderFields();
    fireEvent.change(length, { target: { value: '10' } });
    expect(press(length, 'z')).toBe(true);
    expect(press(length, 'y')).toBe(true);
    expect(history.onUndo).not.toHaveBeenCalled();
    expect(history.onRedo).not.toHaveBeenCalled();
  });

  it('leaves the keys to a field nothing was typed into', () => {
    const { history, length } = renderFields();
    expect(press(length, 'z')).toBe(true);
    expect(history.onUndo).not.toHaveBeenCalled();
  });

  it('lets the field redo its own text when there is no saved change to redo', () => {
    const { history, length } = renderFields({ canRedo: false });
    typeAndSave(length);
    expect(press(length, 'y')).toBe(true);
    expect(history.onRedo).not.toHaveBeenCalled();
  });

  it('waits for a running save', () => {
    const { history, length } = renderFields({ saving: true });
    fireEvent.change(length, { target: { value: '10' } });
    expect(press(length, 'z')).toBe(false);
    expect(history.onUndo).not.toHaveBeenCalled();
  });

  it('uses Command on a Mac', () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
    const { history, length } = renderFields();
    typeAndSave(length);
    expect(press(length, 'z')).toBe(true);
    expect(press(length, 'z', { metaKey: true })).toBe(false);
    expect(history.onUndo).toHaveBeenCalledTimes(1);
  });
});
