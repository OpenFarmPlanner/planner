import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { TFunction } from 'i18next';
import { useTranslation } from '../i18n';
import type { GeometryPreviewRequired } from '../api/types';
import {
  isGeometryChangeOpen, registerGeometryChangeHandler, requestGeometryChange, subscribeGeometryChangeOpen,
} from '../components/hierarchy/geometryChange/geometryChangeBridge';
import type { GeometryIssue } from '../components/hierarchy/utils/growingAreaGeometry';
import { GraphicalGeometryWarnings } from '../pages/GraphicalGeometryWarnings';
import { GraphicalModeSelector, type GraphicalWorkspaceMode } from '../pages/GraphicalModeSelector';
import { GraphicalSaveStatus } from '../pages/GraphicalSaveStatus';
import { GraphicalSidebar } from '../pages/GraphicalSidebar';
import type { analyzeGraphicalGeometry, GraphicalParcel } from '../pages/graphicalAreaGeometry';
import { graphicSaveStatus, useGraphicSaveStatus, type GraphicSaveState } from '../pages/graphicalSaveStatus';

const idle: GraphicSaveState = { acknowledgedWrites: 0, writing: false, failed: false, confirmation: false, draft: false };

describe('graphicSaveStatus (#1993)', () => {
  it('reports nothing before the session saved anything and never calls a draft saved', () => {
    expect(graphicSaveStatus(idle, null)).toBeNull();
    expect(graphicSaveStatus({ ...idle, draft: true }, 'saved')).toBe('draft');
    expect(graphicSaveStatus({ ...idle, confirmation: true, draft: true }, 'saved')).toBe('confirmation');
    expect(graphicSaveStatus({ ...idle, writing: true, draft: true }, 'failed')).toBe('saving');
    expect(graphicSaveStatus({ ...idle, failed: true }, 'failed')).toBe('failed');
    expect(graphicSaveStatus(idle, 'saved')).toBe('saved');
  });

  it('follows a write from saving to saved, or to failed while its error is shown', () => {
    const { result, rerender } = renderHook((state: GraphicSaveState) => useGraphicSaveStatus(state), { initialProps: idle });
    expect(result.current.session).toBeNull();
    rerender({ ...idle, writing: true });
    expect(result.current.session).toBe('saving');
    rerender(idle);
    expect(result.current.session).toBe('saved');
    rerender({ ...idle, writing: true });
    rerender({ ...idle, failed: true });
    expect(result.current.session).toBe('failed');
    // Dismissing or reloading the error leaves no failed change behind.
    rerender(idle);
    expect(result.current.session).toBeNull();
    // An undo or redo acknowledged with a batch counts as saved without a visible write flag.
    rerender({ ...idle, acknowledgedWrites: 1 });
    expect(result.current.session).toBe('saved');
  });

  it('claims saved for the Add plants form only after a write started in it (#3507)', () => {
    const { result, rerender } = renderHook((state: GraphicSaveState) => useGraphicSaveStatus(state), { initialProps: idle });
    const first = { ...idle, form: 'first' };
    const held = { ...first, formHoldsPlanting: true };
    rerender(first);
    rerender({ ...first, writing: true });
    rerender({ ...held, acknowledgedWrites: 1 });
    expect(result.current).toEqual({ session: 'saved', form: 'saved' });

    // Done, then a second form: nothing of it was saved yet, the session status stays.
    rerender({ ...idle, acknowledgedWrites: 1 });
    const second = { ...idle, acknowledgedWrites: 1, form: 'second' };
    rerender(second);
    expect(result.current).toEqual({ session: 'saved', form: null });
    rerender({ ...second, writing: true });
    expect(result.current.form).toBe('saving');
    rerender({ ...second, formHoldsPlanting: true, acknowledgedWrites: 2 });
    expect(result.current.form).toBe('saved');

    // Undo takes the first planting back, Redo restores it.
    rerender({ ...second, acknowledgedWrites: 2 });
    expect(result.current).toEqual({ session: 'saved', form: null });
    rerender({ ...second, formHoldsPlanting: true, acknowledgedWrites: 2 });
    expect(result.current.form).toBe('saved');
  });

  it('keeps a write that finishes late with the form that started it, and shows failures (#3507)', () => {
    const { result, rerender } = renderHook((state: GraphicSaveState) => useGraphicSaveStatus(state), { initialProps: idle });
    rerender({ ...idle, form: 'first', writing: true });
    const second = { ...idle, form: 'second', formHoldsPlanting: true };
    rerender({ ...second, writing: true });
    expect(result.current.form).toBe('saving');
    rerender({ ...second, acknowledgedWrites: 1 });
    expect(result.current).toEqual({ session: 'saved', form: null });
    rerender({ ...second, acknowledgedWrites: 1, writing: true });
    rerender({ ...second, acknowledgedWrites: 1, failed: true });
    expect(result.current).toEqual({ session: 'failed', form: 'failed' });
  });

  it('reports a write waiting in the consequence dialog until the user decides', async () => {
    let decide: (result: boolean) => void = () => {};
    const unregister = registerGeometryChangeHandler(() => new Promise<boolean>(resolve => { decide = resolve; }));
    const listener = vi.fn();
    const unsubscribe = subscribeGeometryChangeOpen(listener);
    const decision = requestGeometryChange({} as GeometryPreviewRequired);
    expect(isGeometryChangeOpen()).toBe(true);
    decide(true);
    await expect(decision).resolves.toBe(true);
    expect(isGeometryChangeOpen()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    unregister();
  });

  it('names the state in an accessible status without an action', () => {
    const { rerender } = render(<GraphicalSaveStatus status={null} />);
    expect(screen.getByRole('status')).toHaveTextContent('');
    rerender(<GraphicalSaveStatus status="saved" />);
    expect(screen.getByRole('status')).toHaveTextContent('Alle Änderungen gespeichert');
    expect(screen.getByRole('img', { name: 'Alle Änderungen gespeichert' })).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    // Failed writes are announced once by their specific error Alert, not repeated here (#2777).
    rerender(<GraphicalSaveStatus status="failed" />);
    expect(screen.getByRole('status')).toHaveTextContent('');
    expect(screen.getByRole('img', { name: 'Änderung nicht gespeichert' })).toBeInTheDocument();
  });

  it('confirms quietly beside the summary line without a live region or a row of its own (#2715)', () => {
    const { rerender, container } = render(<GraphicalSaveStatus status={null} labelled />);
    expect(container).toBeEmptyDOMElement();
    rerender(<GraphicalSaveStatus status="saved" labelled />);
    expect(screen.getByTestId('graphical-drawing-status')).toHaveTextContent('Gespeichert');
    expect(screen.getByTestId('graphical-drawing-status')).toHaveAttribute('data-status', 'saved');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    rerender(<GraphicalSaveStatus status="saving" labelled />);
    expect(screen.getByTestId('graphical-drawing-status')).toHaveTextContent('Wird gespeichert …');
  });
});

describe('GraphicalModeSelector (#1993)', () => {
  function Selector({ disabledReason }: { disabledReason?: string }) {
    const [mode, setMode] = useState<GraphicalWorkspaceMode>('planning');
    return <GraphicalModeSelector mode={mode} onChange={setMode} areasDisabledReason={disabledReason} />;
  }

  it('offers two mutually exclusive modes with Planning selected by default', () => {
    render(<Selector />);
    const group = screen.getByRole('group', { name: 'Modus' });
    const planning = within(group).getByRole('button', { name: 'Anbauplanung' });
    const areas = within(group).getByRole('button', { name: 'Flächen bearbeiten' });
    expect(planning).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(areas);
    expect(areas).toHaveAttribute('aria-pressed', 'true');
    expect(planning).toHaveAttribute('aria-pressed', 'false');
    // Pressing the selected option keeps the mode instead of clearing it.
    fireEvent.click(areas);
    expect(areas).toHaveAttribute('aria-pressed', 'true');
  });

  it('keeps Edit areas visible but disabled while a planting draft is open', () => {
    render(<Selector disabledReason="Schließe zuerst den offenen Pflanzenentwurf." />);
    expect(screen.getByRole('button', { name: 'Flächen bearbeiten' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Anbauplanung' })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('GraphicalSidebar (#1993)', () => {
  const action = (onClick = vi.fn()) => ({ id: 'add-plants', label: 'Pflanzen hinzufügen', icon: <span />, onClick });

  it('collapses to a rail that keeps the primary actions and keeps the content mounted', () => {
    const onClick = vi.fn();
    function Sidebar() {
      const [expanded, setExpanded] = useState(true);
      return (
        <GraphicalSidebar variant="side" expanded={expanded} onExpandedChange={setExpanded} actions={[action(onClick)]} hasContent>
          <label>Name <input defaultValue="Beet 1" /></label>
        </GraphicalSidebar>
      );
    }
    render(<Sidebar />);
    const sidebar = screen.getByRole('complementary', { name: 'Seitenleiste der Grafik' });
    expect(within(sidebar).queryByRole('heading')).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Beet 2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Seitenleiste einklappen' }));
    expect(sidebar).toHaveAttribute('data-expanded', 'false');
    expect(screen.queryByRole('textbox', { name: 'Name' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Pflanzen hinzufügen' }));
    expect(onClick).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Seitenleiste ausklappen' }));
    // Collapsing only hid the field; the typed value is still there.
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Beet 2');
  });

  it('keeps the collapse arrow leading and offers a header slot for the editor title and action (#2715)', () => {
    let target: HTMLDivElement | null = null;
    render(
      <GraphicalSidebar variant="side" expanded onExpandedChange={vi.fn()} actions={[]} hasContent
        onHeaderTarget={element => { target = element; }}>
        <p>Inhalt</p>
      </GraphicalSidebar>,
    );
    const toggle = screen.getByRole('button', { name: 'Seitenleiste einklappen' });
    const header = screen.getByTestId('graphical-sidebar-header');
    expect(target).toBe(header);
    expect(toggle.compareDocumentPosition(header) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(header.parentElement).not.toContainElement(screen.getByText('Inhalt'));
  });

  it('renders the narrow bottom sheet only when it has actions or content', () => {
    const { rerender } = render(
      <GraphicalSidebar variant="sheet" expanded={false} onExpandedChange={vi.fn()} actions={[]} hasContent={false} />,
    );
    expect(screen.queryByTestId('graphical-sidebar')).not.toBeInTheDocument();
    const onExpandedChange = vi.fn();
    rerender(
      <GraphicalSidebar variant="sheet" expanded={false} onExpandedChange={onExpandedChange} actions={[action()]} hasContent>
        <p>Inspektor</p>
      </GraphicalSidebar>,
    );
    expect(screen.getByTestId('graphical-sidebar')).toHaveAttribute('data-variant', 'sheet');
    expect(screen.getByRole('button', { name: 'Pflanzen hinzufügen' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Bereich vergrößern' }));
    expect(onExpandedChange).toHaveBeenCalledWith(true);
  });
});

describe('GraphicalGeometryWarnings (#1993)', () => {
  type Analysis = ReturnType<typeof analyzeGraphicalGeometry>;
  const report = (issues: GeometryIssue[], grossArea: number | null = 100) => ({
    issues, uncertainIds: [], coverage: { grossArea, footprintArea: null, remainingArea: null },
  }) as unknown as Analysis['locationReport'];
  const parcel = (id: number, name: string) => ({
    field: { id, name }, rect: { id, x: 0, y: 0, width: 1, height: 1 }, layout: { bedRects: [] },
  }) as unknown as GraphicalParcel;

  function Warnings({ analysis, outside = new Set<number>() }: { analysis: Analysis; outside?: ReadonlySet<number> }) {
    const { t } = useTranslation(['fields', 'common']);
    return (
      <GraphicalGeometryWarnings t={t as TFunction<['fields', 'common']>} parcels={[parcel(1, 'Nord'), parcel(2, 'Süd')]}
        analysis={analysis} outsideParcels={outside} focusArea={vi.fn()} />
    );
  }

  it('shows no indicator when the location only lacks measurements', () => {
    render(<Warnings analysis={{ locationReport: report([], null), parcelReports: new Map() }} />);
    expect(screen.queryByTestId('graphical-geometry-warnings')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('');
  });

  it('marks short gaps as warnings and overlaps as problems', async () => {
    const gap: GeometryIssue = { kind: 'shortGap', ids: [1, 2], gapM: 0.2, recommendedM: 0.5 };
    const { rerender } = render(<Warnings analysis={{ locationReport: report([gap]), parcelReports: new Map() }} />);
    const indicator = screen.getByTestId('graphical-geometry-warnings');
    expect(indicator).toHaveAttribute('data-severity', 'warning');
    expect(indicator).toHaveAccessibleName('1 Layoutwarnung');

    const overlap: GeometryIssue = { kind: 'overlap', ids: [1, 2] };
    rerender(<Warnings analysis={{ locationReport: report([gap, overlap]), parcelReports: new Map() }} />);
    expect(indicator).toHaveAttribute('data-severity', 'problem');
    expect(indicator).toHaveAccessibleName('2 Layoutprobleme');
    await act(async () => { fireEvent.click(indicator); });
    const dialog = await screen.findByRole('dialog', { name: 'Layoutprüfung' });
    expect(within(dialog).getByText('Nord überlappt Süd.').closest('li')).toHaveAttribute('data-severity', 'problem');
    expect(within(dialog).getByText(/Zwischen Nord und Süd liegen/).closest('li')).toHaveAttribute('data-severity', 'warning');
    expect(within(dialog).queryByText(/Standortmaße/)).not.toBeInTheDocument();
  });
});
