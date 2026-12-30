import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { ThemeProvider } from '@mui/material/styles';
import type { PlantingPlan } from '../api/types';
import i18n from '../i18n';
import theme from '../theme';
import { GraphicalCropLayoutToolbar } from '../pages/GraphicalCropLayoutToolbar';
import { GraphicalCropLayoutValues } from '../pages/GraphicalCropLayoutValues';
import { cropLayoutPlantingValues, savedPlantingValues } from '../pages/cropLayoutPlantingValues';
import { useCropLayoutEdit } from '../pages/useCropLayoutEdit';
import { UsCustomaryProject } from './helpers/unitSystem';

vi.mock('../api/api', () => ({ plantingPlanAPI: {} }));

const carrot = {
  id: 7, crop_name: 'Karotte', updated_at: '2026-05-01T10:00:00Z', bed: 2,
  area_usage_sqm: 2, row_count: 4, row_length_m: '2.00', planned_row_metres: 8, plants_count: 80, plant_count_method: 'rows',
  layout_spacing: { in_row_m: 0.1, row_m: 0.25 },
  layout: { kind: 'rows', direction: 'along_length', x_m: 0, y_m: 0, width_m: 1, length_m: 2 },
} as unknown as PlantingPlan & { id: number };

afterEach(async () => {
  if (i18n.language !== 'de') await act(async () => { await i18n.changeLanguage('de'); });
});

describe('planting values of a crop layout draft (#2348, #2485)', () => {
  it('derives area, rows, row metres and plants from the draft like the canvas', () => {
    const { result } = renderHook(() => useCropLayoutEdit());
    act(() => { result.current.start(carrot, { widthM: 3, lengthM: 6 }, 1); });
    expect(cropLayoutPlantingValues(result.current.edit!)).toEqual(savedPlantingValues(carrot));
    act(() => { result.current.change({ ...result.current.edit!.values, widthM: 2, lengthM: 4 }); });
    expect(cropLayoutPlantingValues(result.current.edit!)).toEqual({
      areaSqm: 8, rowCount: 8, rowLengthM: 4, rowMetres: 32, plants: 320,
    });
    act(() => { result.current.change({ ...result.current.edit!.values, plantLimit: 100 }); });
    expect(cropLayoutPlantingValues(result.current.edit!)).toMatchObject({ rowCount: 3, rowLengthM: 4, rowMetres: 10, plants: 100 });
  });

  it('estimates the plants of a resized area without rows and keeps the saved count otherwise', () => {
    const area = { ...carrot, row_count: null, row_length_m: null, planned_row_metres: null, plant_count_method: 'area',
      plants_count: 30, layout: { kind: 'area', x_m: 0, y_m: 0, width_m: 1, length_m: 2 } } as unknown as typeof carrot;
    const { result } = renderHook(() => useCropLayoutEdit());
    act(() => { result.current.start(area, { widthM: 3, lengthM: 6 }, 1); });
    expect(cropLayoutPlantingValues(result.current.edit!, { plantsPerSqm: 12 })).toEqual({
      areaSqm: 2, rowCount: null, rowLengthM: null, rowMetres: null, plants: 30,
    });
    act(() => { result.current.change({ ...result.current.edit!.values, lengthM: 3 }); });
    expect(cropLayoutPlantingValues(result.current.edit!, { plantsPerSqm: 12 })).toMatchObject({ areaSqm: 3, plants: 36 });
    expect(cropLayoutPlantingValues(result.current.edit!)).toMatchObject({ areaSqm: 3, plants: null });
  });

  it('shows each changed value as saved → proposed with units and every unchanged value once', () => {
    render(<ThemeProvider theme={theme}>
      <GraphicalCropLayoutValues saved={savedPlantingValues(carrot)}
        current={{ areaSqm: 8, rowCount: 8, rowLengthM: 4, rowMetres: 32, plants: 80 }} />
    </ThemeProvider>);
    const section = screen.getByRole('region', { name: 'Anbauwerte' });
    const row = (key: string) => section.querySelector(`[data-value-key="${key}"]`) as HTMLElement;
    expect(row('areaSqm')).toHaveTextContent('Fläche2 → 8 m²');
    expect(row('areaSqm')).toHaveAttribute('data-changed', 'true');
    expect(row('rowCount')).toHaveTextContent('Reihen4 → 8');
    expect(row('rowCount')).toHaveAttribute('data-changed', 'true');
    expect(row('rowLengthM')).toHaveTextContent('Länge je Reihe2 → 4 m');
    expect(row('rowLengthM')).toHaveAttribute('data-changed', 'true');
    expect(row('rowMetres')).toHaveTextContent('Reihenmeter gesamt8 → 32 m');
    expect(row('rowMetres')).toHaveAttribute('data-changed', 'true');
    expect(row('plants')).toHaveTextContent('Geplante Pflanzen80');
    expect(row('plants')).not.toHaveAttribute('data-changed');
  });

  it('leaves out values that do not apply and a single row length that repeats its total', () => {
    const { rerender } = render(<ThemeProvider theme={theme}>
      <GraphicalCropLayoutValues saved={null}
        current={{ areaSqm: 1.5, rowCount: null, rowLengthM: null, rowMetres: null, plants: null }} />
    </ThemeProvider>);
    const section = screen.getByRole('region', { name: 'Anbauwerte' });
    expect(section.querySelectorAll('[data-value-key]')).toHaveLength(1);
    expect(section.querySelector('[data-value-key="areaSqm"]')).toHaveTextContent('Fläche1,5 m²');
    rerender(<ThemeProvider theme={theme}>
      <GraphicalCropLayoutValues saved={null}
        current={{ areaSqm: 0.6, rowCount: 1, rowLengthM: 3, rowMetres: 3, plants: 12 }} />
    </ThemeProvider>);
    expect(section.querySelector('[data-value-key="rowLengthM"]')).toBeNull();
    expect(section.querySelector('[data-value-key="rowMetres"]')).toHaveTextContent('Reihenmeter gesamt3 m');
  });

  it('names the multi-layout aggregate scope and renders long localized labels cleanly', async () => {
    await act(async () => { await i18n.changeLanguage('fr'); });
    render(<ThemeProvider theme={theme}>
      <GraphicalCropLayoutValues partCount={2} saved={{ areaSqm: 4, rowCount: 6, rowLengthM: null, rowMetres: 15, plants: 150 }}
        current={{ areaSqm: 6, rowCount: 8, rowLengthM: null, rowMetres: 20, plants: 200 }} />
    </ThemeProvider>);
    const section = screen.getByRole('region', { name: 'Valeurs de plantation' });
    expect(section).toHaveTextContent('Dispositions (2)');
    expect(section.querySelector('[data-value-key="rowLengthM"]')).toBeNull();
    expect(section.querySelector('[data-value-key="rowMetres"]')).toHaveTextContent('Longueur totale des rangs15 → 20 m');
    expect(section.querySelector('[data-value-key="plants"]')).toHaveTextContent('Plants prévus150 → 200');
  });

  it('pins the live summary above scrolling fields and secondary actions in desktop direct mode and updates on numeric edits', () => {
    const onCommit = vi.fn();
    function DirectInspector({ sticky }: { sticky: boolean }) {
      const hook = useCropLayoutEdit();
      if (!hook.edit) {
        hook.startDirect(carrot, { widthM: 3, lengthM: 6 }, 1);
        return null;
      }
      return (
        <ThemeProvider theme={theme}>
          <GraphicalCropLayoutToolbar
            edit={hook.edit}
            saving={false}
            error={null}
            problem={null}
            onChange={hook.change}
            onChangeDirection={hook.changeDirection}
            onSave={vi.fn()}
            onCancel={vi.fn()}
            onEscape={hook.escape}
            onCommit={onCommit}
            confirmation={null}
            onConfirm={vi.fn()}
            onDismissConfirmation={vi.fn()}
            stickySummary={sticky}
            afterFields={<button type="button">Anbauplan öffnen</button>}
          />
        </ThemeProvider>
      );
    }

    const { rerender } = render(<DirectInspector sticky />);
    const summaryContainer = screen.getByTestId('graphic-planting-summary');
    const scrollContainer = screen.getByTestId('graphic-planting-scroll');
    const values = within(summaryContainer).getByTestId('crop-layout-values');
    expect(scrollContainer.contains(summaryContainer)).toBe(false);
    expect(within(scrollContainer).getByTestId('crop-layout-direction-row-pair')).toBeInTheDocument();
    expect(within(scrollContainer).getByRole('button', { name: 'Position und Maße' })).toBeInTheDocument();
    expect(within(scrollContainer).getByRole('button', { name: 'Anbauplan öffnen' })).toBeInTheDocument();
    expect(values.querySelector('[data-value-key="plants"]')).toHaveTextContent('Geplante Pflanzen80');
    expect(values.querySelectorAll('[data-changed]')).toHaveLength(0);

    // Numeric edit previews live in the top summary without committing yet.
    const inRow = screen.getByRole('textbox', { name: 'Abstand in der Reihe (m)' });
    fireEvent.change(inRow, { target: { value: '0,2' } });
    expect(values.querySelector('[data-value-key="plants"]')).toHaveTextContent('Geplante Pflanzen80 → 40');
    expect(values.querySelector('[data-value-key="plants"]')).toHaveAttribute('data-changed', 'true');
    expect(onCommit).not.toHaveBeenCalled();

    // Non-sticky mobile/sheet variant keeps summary inline above fields without a split scroll wrapper.
    rerender(<DirectInspector sticky={false} />);
    expect(screen.queryByTestId('graphic-planting-scroll')).not.toBeInTheDocument();
    const inlineSummary = screen.getByTestId('graphic-planting-summary');
    const properties = screen.getByTestId('graphic-planting-properties');
    expect(inlineSummary.compareDocumentPosition(properties) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keeps Save/Cancel in explicit layout editor and places summary inside properties on non-sticky viewports', () => {
    function ExplicitEditor({ sticky }: { sticky: boolean }) {
      const hook = useCropLayoutEdit();
      if (!hook.edit) {
        hook.start(carrot, { widthM: 3, lengthM: 6 }, 1, false, false, undefined, undefined, true);
        return null;
      }
      return (
        <ThemeProvider theme={theme}>
          <GraphicalCropLayoutToolbar
            edit={hook.edit}
            saving={false}
            error={null}
            problem={null}
            onChange={hook.change}
            onChangeDirection={hook.changeDirection}
            onSave={vi.fn()}
            onCancel={vi.fn()}
            onEscape={hook.escape}
            confirmation={null}
            onConfirm={vi.fn()}
            onDismissConfirmation={vi.fn()}
            stickySummary={sticky}
          />
        </ThemeProvider>
      );
    }

    const { rerender } = render(<ExplicitEditor sticky />);
    expect(screen.getByRole('button', { name: 'Speichern' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Abbrechen' })).toBeInTheDocument();
    const properties = screen.getByTestId('graphic-planting-properties');
    const pinnedSummary = screen.getByTestId('graphic-planting-summary');
    expect(properties.contains(pinnedSummary)).toBe(false);

    rerender(<ExplicitEditor sticky={false} />);
    expect(screen.getByTestId('graphic-planting-properties').contains(screen.getByTestId('graphic-planting-summary'))).toBe(true);
  });

  it('shows drawing rejection notices as a prominent warning in graphic-planting-status without displacing Done or live values (#2500, #2670)', () => {
    const notice = 'Der Entwurf gehört zu Versuchsgarten. Speichere oder brich zuerst ab, um auf Salatbeet zu zeichnen.';
    function CreationEditor({ sticky }: { sticky: boolean }) {
      const hook = useCropLayoutEdit();
      if (!hook.edit) {
        hook.startCreation({
          input: { crop: 1, planting_date: '2026-05-15', cultivation_type: 'pre_cultivation', notes: '', bed: null, site: 1, placement_mode: 'area' },
          layout: { kind: 'rows', procedural: true, angle_deg: 0, direction: 'along_length', x_m: 1, y_m: 1, width_m: 0.3, length_m: 3 },
          name: 'Zeilenkultur',
          bed: { widthM: 20, lengthM: 20 },
          spacing: { in_row_m: 0.3, row_m: 0.3 },
        }, 1);
        return null;
      }
      return (
        <ThemeProvider theme={theme}>
          <GraphicalCropLayoutToolbar
            edit={hook.edit}
            targetName="Versuchsgarten"
            saving={false}
            error={null}
            problem={null}
            onChange={hook.change}
            onChangeDirection={hook.changeDirection}
            onSave={vi.fn()}
            onCancel={vi.fn()}
            onEscape={hook.escape}
            confirmation={null}
            onConfirm={vi.fn()}
            onDismissConfirmation={vi.fn()}
            stickySummary={sticky}
            parts={{ onSelect: hook.selectPart, onRemove: hook.removePart }}
            drawing={{ notice, status: null, unsaved: false, onDone: vi.fn(), onRetry: vi.fn(), onDiscard: vi.fn() }}
          />
        </ThemeProvider>
      );
    }

    const { rerender } = render(<CreationEditor sticky />);
    const status = screen.getByTestId('graphic-planting-status');
    const summary = screen.getByTestId('graphic-planting-summary');
    const properties = screen.getByTestId('graphic-planting-properties');
    const alert = within(status).getByRole('alert');
    expect(alert).toHaveTextContent(notice);
    expect(alert.className).toMatch(/MuiAlert-.*Warning/i);
    expect(within(properties).queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByTestId('planting-target')).toHaveTextContent('Ziel: Versuchsgarten');
    expect(screen.getByRole('button', { name: 'Fertig' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Speichern' })).not.toBeInTheDocument();
    expect(summary.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(status.compareDocumentPosition(properties) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    rerender(<CreationEditor sticky={false} />);
    const mobileStatus = screen.getByTestId('graphic-planting-status');
    expect(within(mobileStatus).getByRole('alert')).toHaveTextContent(notice);
    expect(screen.getByTestId('graphic-planting-properties').contains(mobileStatus)).toBe(false);
  });

  describe('drawing header, quiet status and failed write (#2715)', () => {
    function DrawingEditor({ error = null, unsaved = false, canRetry, headerTarget, status = <span data-testid="graphical-drawing-status">Gespeichert</span>,
      onDone = vi.fn(), onRetry = vi.fn(), onDiscard = vi.fn() }: {
      error?: string | null; unsaved?: boolean; canRetry?: boolean; headerTarget?: HTMLElement | null; status?: ReactNode;
      onDone?: () => void; onRetry?: () => void; onDiscard?: () => void;
    }) {
      const hook = useCropLayoutEdit();
      if (!hook.edit) {
        hook.start(carrot, { widthM: 3, lengthM: 6 }, 1);
        return null;
      }
      return (
        <ThemeProvider theme={theme}>
          <GraphicalCropLayoutToolbar edit={hook.edit} saving={false} error={error} problem={null}
            onChange={hook.change} onChangeDirection={hook.changeDirection} onSave={vi.fn()} onCancel={vi.fn()}
            onEscape={hook.escape} confirmation={null} onConfirm={vi.fn()} onDismissConfirmation={vi.fn()}
            drawing={{ status, headerTarget, unsaved, canRetry, onDone, onRetry, onDiscard }} />
        </ThemeProvider>
      );
    }

    it('offers one outlined Done, no Cancel, and the saved status beside the summary line', () => {
      const onDone = vi.fn();
      render(<DrawingEditor onDone={onDone} />);
      const done = screen.getByRole('button', { name: 'Fertig' });
      expect(done.className).toMatch(/MuiButton-outlined/);
      expect(screen.queryByRole('button', { name: 'Abbrechen' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Speichern' })).not.toBeInTheDocument();
      expect(screen.getByTestId('graphical-drawing-status').parentElement).toContainElement(screen.getByTestId('crop-layout-rows'));
      fireEvent.click(done);
      expect(onDone).toHaveBeenCalledTimes(1);
    });

    it('moves the title and Done into the sidebar header while the content keeps the status', () => {
      const target = document.createElement('div');
      document.body.appendChild(target);
      render(<DrawingEditor headerTarget={target} />);
      expect(within(target).getByRole('heading', { name: 'Karotte' })).toBeInTheDocument();
      expect(within(target).getByRole('button', { name: 'Fertig' })).toBeInTheDocument();
      expect(within(screen.getByTestId('graphical-crop-layout')).queryByRole('button', { name: 'Fertig' })).not.toBeInTheDocument();
      expect(screen.getByTestId('graphical-drawing-status')).toBeInTheDocument();
      target.remove();
    });

    it('replaces the status with an error box that retries or discards, and keeps Done disabled', () => {
      const onRetry = vi.fn();
      const onDiscard = vi.fn();
      render(<DrawingEditor error={'Die Anordnung konnte nicht gespeichert werden.\nKeine Verbindung zum Server. Prüfe deine Internetverbindung und versuche es erneut.'} unsaved
        onRetry={onRetry} onDiscard={onDiscard} />);
      expect(screen.queryByTestId('graphical-drawing-status')).not.toBeInTheDocument();
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('Die Anordnung konnte nicht gespeichert werden.');
      expect(alert).toHaveTextContent('Keine Verbindung zum Server.');
      fireEvent.click(within(alert).getByRole('button', { name: 'Erneut versuchen' }));
      fireEvent.click(within(alert).getByRole('button', { name: 'Verwerfen' }));
      expect(onRetry).toHaveBeenCalledTimes(1);
      expect(onDiscard).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', { name: 'Fertig' })).toBeDisabled();
    });

    it('offers only Discard when a retry cannot succeed (e.g. missing permission or deleted plan) (#2777)', () => {
      const onRetry = vi.fn();
      const onDiscard = vi.fn();
      render(<DrawingEditor
        error={'Die Anordnung konnte nicht gespeichert werden.\nDir fehlt die Berechtigung dafür. Wende dich an einen Projekt-Admin.'}
        unsaved canRetry={false} onRetry={onRetry} onDiscard={onDiscard} />);
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('Die Anordnung konnte nicht gespeichert werden.');
      expect(alert).toHaveTextContent('Dir fehlt die Berechtigung dafür.');
      expect(within(alert).queryByRole('button', { name: 'Erneut versuchen' })).not.toBeInTheDocument();
      fireEvent.click(within(alert).getByRole('button', { name: 'Verwerfen' }));
      expect(onDiscard).toHaveBeenCalledTimes(1);
    });
  });
});

describe('saving a crop layout with entries to correct (#2711)', () => {
  it('keeps Save enabled, focuses the invalid measurement on every attempt and does not save', () => {
    const onSave = vi.fn();
    function Editor() {
      const hook = useCropLayoutEdit();
      if (!hook.edit) {
        hook.start(carrot, { widthM: 3, lengthM: 6 }, 1);
        return null;
      }
      return <ThemeProvider theme={theme}>
        <GraphicalCropLayoutToolbar edit={hook.edit} saving={false} error={null} problem={null} onChange={hook.change}
          onChangeDirection={hook.changeDirection} onSave={onSave} onCancel={vi.fn()} onEscape={hook.escape}
          confirmation={null} onConfirm={vi.fn()} onDismissConfirmation={vi.fn()} />
      </ThemeProvider>;
    }
    render(<Editor />);
    const save = screen.getByRole('button', { name: 'Speichern' });
    expect(save).toBeDisabled();
    const width = screen.getByLabelText(/^Breite \(m\)/);
    fireEvent.change(width, { target: { value: '' } });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    expect(width).toHaveFocus();
    save.focus();
    fireEvent.click(save);
    expect(width).toHaveFocus();
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.change(width, { target: { value: '1,5' } });
    fireEvent.click(save);
    expect(onSave).toHaveBeenCalled();
  });

  it('names at the row-count field why a rejected save refused it, without repeating it above', () => {
    function Editor() {
      const hook = useCropLayoutEdit();
      if (!hook.edit) {
        hook.start(carrot, { widthM: 3, lengthM: 6 }, 1);
        return null;
      }
      return <ThemeProvider theme={theme}>
        <GraphicalCropLayoutToolbar edit={hook.edit} saving={false} error={null} problem={hook.problem} onChange={hook.change}
          onChangeDirection={hook.changeDirection} onSave={vi.fn()} onCancel={vi.fn()} onEscape={hook.escape}
          confirmation={null} onConfirm={vi.fn()} onDismissConfirmation={vi.fn()} />
      </ThemeProvider>;
    }
    render(<Editor />);
    const count = screen.getByLabelText(/^Reihenanzahl/);
    const misfit = 'Diese Reihenanzahl passt nicht in die Größe des Pflanzmusters.';
    const missing = 'Gib eine positive ganze Anzahl ein.';
    const save = screen.getByRole('button', { name: 'Speichern' });

    fireEvent.change(count, { target: { value: '3000' } });
    expect(screen.getAllByText(misfit)).toHaveLength(1);
    fireEvent.click(save);
    expect(count).toHaveFocus();
    expect(count).toHaveAccessibleDescription(misfit);
    expect(screen.getAllByText(misfit)).toHaveLength(1);
    expect(screen.queryByText(missing)).not.toBeInTheDocument();

    // Zero is no row count at all (an emptied field means "automatic" again).
    fireEvent.change(count, { target: { value: '0' } });
    expect(count).toHaveAccessibleDescription(missing);
    expect(screen.queryByText(misfit)).not.toBeInTheDocument();
  });
});

describe('crop layouts in a US project (#3231)', () => {
  const usPlan = { ...carrot, area_usage_sqm: '23.22576', row_count: 3, row_length_m: '30.48', planned_row_metres: 91.44,
    plants_count: 900, layout_spacing: { in_row_m: 0.1016, row_m: 0.254 },
    layout: { ...carrot.layout, width_m: '0.762', length_m: '30.48' } } as unknown as typeof carrot;

  it('calculates 250 ft² and 900 plants for a layout of 100 × 2.5 ft like the server', () => {
    const { result } = renderHook(() => useCropLayoutEdit(), { wrapper: UsCustomaryProject });
    act(() => { result.current.start(usPlan, { widthM: 0.762, lengthM: 30.48 }, 1); });
    expect(cropLayoutPlantingValues(result.current.edit!)).toEqual(savedPlantingValues(usPlan));
    expect(result.current.problem).toBeNull();
  });

  it('shows areas in ft² and row lengths in ft', () => {
    render(<UsCustomaryProject><ThemeProvider theme={theme}>
      <GraphicalCropLayoutValues saved={savedPlantingValues(carrot)} current={savedPlantingValues(usPlan)} />
    </ThemeProvider></UsCustomaryProject>);
    const section = screen.getByRole('region', { name: 'Anbauwerte' });
    expect(section.querySelector('[data-value-key="areaSqm"]')).toHaveTextContent('Fläche21,53 → 250 ft²');
    expect(section.querySelector('[data-value-key="rowMetres"]')).toHaveTextContent('Reihenlänge gesamt26,25 → 300 ft');
  });

  it('offers feet for sizes and inches for spacings, and takes a side that ends at the bed edge exactly', () => {
    let widthM: number | null = null;
    function Toolbar() {
      const hook = useCropLayoutEdit();
      if (!hook.edit) { hook.startDirect(carrot, { widthM: 1.2, lengthM: 6 }, 1); return null; }
      widthM = hook.edit.values.widthM;
      return <GraphicalCropLayoutToolbar edit={hook.edit} saving={false} error={null} problem={null} onChange={hook.change}
        onChangeDirection={hook.changeDirection} onSave={vi.fn()} onCancel={vi.fn()} onEscape={hook.escape} onCommit={vi.fn()}
        confirmation={null} onConfirm={vi.fn()} onDismissConfirmation={vi.fn()} />;
    }
    render(<UsCustomaryProject><ThemeProvider theme={theme}><Toolbar /></ThemeProvider></UsCustomaryProject>);
    const width = screen.getByLabelText(/^Breite \(ft\)/);
    expect(width).toHaveValue('3,28');
    fireEvent.change(width, { target: { value: '2,5' } });
    expect(widthM).toBe(0.762);
    fireEvent.change(width, { target: { value: '3,94' } });
    expect(widthM).toBe(1.2);
    expect(screen.getByLabelText(/^Reihenabstand \(in\)/)).toHaveValue('9,84');
  });
});
