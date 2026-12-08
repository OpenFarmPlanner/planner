import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import { describe, expect, it, vi } from 'vitest';
import { GraphicalCanvasTools } from '../pages/GraphicalCanvasTools';

const labels = {
  more: 'Weitere Grafikwerkzeuge',
  plants: 'Einzelpflanzen',
  zoom: 'Hineinzoomen',
  rotation: 'Ansicht um 90° nach rechts drehen',
};

describe('GraphicalCanvasTools', () => {
  it.each(['light', 'dark'] as const)('keeps the core and warning tools when there is no eligible overflow action (%s)', mode => {
    const onZoom = vi.fn();
    render(<ThemeProvider theme={createTheme({ palette: { mode } })}>
      <GraphicalCanvasTools width={1500} height={900} fullscreen onZoom={onZoom}
        onFit={vi.fn()} onFullscreen={vi.fn()} onRotate={vi.fn()}
        onTriggerChange={vi.fn()} warnings={<button aria-label="Layoutwarnung" />} />
    </ThemeProvider>);
    expect(screen.queryByRole('button', { name: labels.more })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: labels.plants })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: labels.rotation })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Layoutwarnung' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: labels.zoom }));
    expect(onZoom).toHaveBeenCalledWith(1);
  });

  it('marks only the view tools, Undo, Redo and the compact disclosure as keeping the selection (#2300, #2349)', () => {
    const props = { height: 900, fullscreen: false, onZoom: vi.fn(), onFit: vi.fn(), onFullscreen: vi.fn(),
      onRotate: vi.fn(), onTriggerChange: vi.fn(), warnings: null,
      history: { canUndo: true, canRedo: true, onUndo: vi.fn(), onRedo: vi.fn() } };
    const camera = () => screen.getAllByRole('button').filter(button => button.hasAttribute('data-graphical-camera'))
      .map(button => button.getAttribute('aria-label'));
    const { rerender } = render(<GraphicalCanvasTools width={1500} {...props} />);
    expect(camera()).toEqual(['Rückgängig', 'Wiederholen', 'Hineinzoomen', 'Herauszoomen', 'Alles einpassen', 'Vollbild öffnen']);
    rerender(<GraphicalCanvasTools width={320} {...props} />);
    expect(camera()).toEqual([labels.more]);
    fireEvent.click(screen.getByRole('button', { name: labels.more }));
    expect(camera()).toEqual([labels.more, 'Hineinzoomen', 'Herauszoomen', 'Alles einpassen', 'Vollbild öffnen',
      'Rückgängig', 'Wiederholen']);
  });

  it('adds the touch box tool to the workspace toolbar only when it is offered (#2115)', () => {
    const toolbar = document.createElement('div');
    document.body.appendChild(toolbar);
    const toggle = vi.fn();
    const props = {
      width: 1500, height: 900, fullscreen: false, onZoom: vi.fn(), onFit: vi.fn(), onFullscreen: vi.fn(),
      onRotate: vi.fn(), onTriggerChange: vi.fn(), warnings: null, wideHistoryTarget: toolbar,
      history: { canUndo: true, canRedo: false, onUndo: vi.fn(), onRedo: vi.fn() },
    };
    const labels = () => [...toolbar.querySelectorAll('button')].map(button => button.getAttribute('aria-label'));
    try {
      const { rerender } = render(<GraphicalCanvasTools {...props} />);
      expect(labels()).toEqual(['Rückgängig', 'Wiederholen']);
      rerender(<GraphicalCanvasTools {...props} selectionBox={{ active: false, toggle }} />);
      expect(labels()).toEqual(['Rückgängig', 'Wiederholen', 'Mit Rahmen auswählen']);
      fireEvent.click(within(toolbar).getByRole('button', { name: 'Mit Rahmen auswählen' }));
      expect(toggle).toHaveBeenCalledOnce();
    } finally {
      toolbar.remove();
    }
  });

  it('offers selecting and panning as one exclusive choice in the wide and compact strips (#2345)', () => {
    const toggle = vi.fn();
    const props = { height: 900, fullscreen: false, onZoom: vi.fn(), onFit: vi.fn(), onFullscreen: vi.fn(),
      onRotate: vi.fn(), onTriggerChange: vi.fn(), warnings: null };
    const select = () => screen.getByRole('button', { name: 'Auswählen', exact: true });
    const pan = () => screen.getByRole('button', { name: 'Ansicht verschieben', exact: true });
    const { rerender } = render(<GraphicalCanvasTools width={1500} {...props} />);
    expect(screen.queryByRole('group', { name: 'Zeigerwerkzeug' })).not.toBeInTheDocument();

    rerender(<GraphicalCanvasTools width={1500} {...props} handTool={{ active: false, toggle }} />);
    expect(within(screen.getByRole('group', { name: 'Zeigerwerkzeug' })).getAllByRole('button')).toEqual([select(), pan()]);
    expect(select()).toHaveAttribute('aria-pressed', 'true');
    expect(pan()).toHaveAttribute('aria-pressed', 'false');
    expect(pan()).toHaveAttribute('aria-keyshortcuts', 'H');
    expect(pan()).toHaveAttribute('data-graphical-camera');
    fireEvent.click(select());
    expect(toggle).not.toHaveBeenCalled();
    fireEvent.click(pan());
    expect(toggle).toHaveBeenCalledOnce();

    rerender(<GraphicalCanvasTools width={1500} {...props} handTool={{ active: true, toggle }} />);
    expect(pan()).toHaveAttribute('aria-pressed', 'true');
    expect(select()).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(pan());
    expect(toggle).toHaveBeenCalledOnce();
    fireEvent.click(select());
    expect(toggle).toHaveBeenCalledTimes(2);

    // A collapsed compact strip shows the hand on its trigger; the pair sits in the disclosed tools.
    rerender(<GraphicalCanvasTools width={320} {...props} handTool={{ active: true, toggle }} />);
    const trigger = screen.getByRole('button', { name: labels.more, expanded: false });
    expect(trigger.querySelector('[data-testid="PanToolOutlinedIcon"]')).not.toBeNull();
    expect(trigger).toHaveAttribute('aria-description', 'Ansicht verschieben · Aktiv');
    expect(screen.queryByRole('button', { name: 'Ansicht verschieben', exact: true })).not.toBeInTheDocument();
    fireEvent.click(trigger);
    expect(pan()).toHaveAttribute('aria-pressed', 'true');
    expect(trigger.querySelector('[data-testid="MoreVertIcon"]')).not.toBeNull();
    expect(trigger).not.toHaveAttribute('aria-description');
  });

  it('discloses compact camera tools without pan and returns focus on Escape', () => {
    const onZoom = vi.fn();
    const onFit = vi.fn();
    const onFullscreen = vi.fn();
    const onRotate = vi.fn();
      const { rerender } = render(<GraphicalCanvasTools width={320} height={240} fullscreen={false}
      {...{ onZoom, onFit, onFullscreen, onRotate }} atZoomLimit={{ in: false, out: true }}
      onTriggerChange={vi.fn()} warnings={null} layers={<button>Ebenen</button>} />);
    const trigger = screen.getByRole('button', { name: labels.more, expanded: false });
    expect(screen.getAllByRole('button')).toEqual([screen.getByRole('button', { name: 'Ebenen' }), trigger]);
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getAllByRole('button')).toHaveLength(8);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Ansicht nach .+ verschieben$/ })).not.toBeInTheDocument();

    const press = (name: string) => fireEvent.click(screen.getByRole('button', { name, exact: true }));
    press(labels.zoom);
    press('Herauszoomen');
    press('Alles einpassen');
    press('Vollbild öffnen');
    press('Ansicht um 90° nach links drehen');
    press(labels.rotation);
    expect(onZoom.mock.calls).toEqual([[1]]);
    expect(onFit).toHaveBeenCalledOnce();
    expect(onFullscreen).toHaveBeenCalledOnce();
    expect(onRotate.mock.calls).toEqual([[-1], [1]]);

    const rotate = screen.getByRole('button', { name: labels.rotation });
    rotate.focus();
    fireEvent.keyDown(rotate, { key: 'Escape' });
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(trigger);
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Ebenen' }));
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    rerender(<GraphicalCanvasTools width={1500} height={900} fullscreen
      {...{ onZoom, onFit, onFullscreen, onRotate }} onTriggerChange={vi.fn()} warnings={null} />);
    expect(screen.queryByRole('button', { name: /^Ansicht nach .+ verschieben$/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button')).toHaveLength(6);
    expect(screen.getByRole('button', { name: 'Alles einpassen' })).toHaveAttribute('aria-keyshortcuts', '0');
    expect(screen.getByRole('button', { name: 'Vollbild schließen' })).toHaveAttribute('aria-keyshortcuts', 'F');
  });

  it('keeps focus on the fullscreen action when fullscreen changes the layout', async () => {
    const shared = { height: 900, onZoom: vi.fn(), onFit: vi.fn(), onFullscreen: vi.fn(),
      onRotate: vi.fn(), onTriggerChange: vi.fn(), warnings: null };
    const { rerender } = render(<GraphicalCanvasTools {...shared} width={1100} fullscreen={false} />);
    fireEvent.click(screen.getByRole('button', { name: labels.more }));
    screen.getByRole('button', { name: 'Vollbild öffnen' }).focus();
    rerender(<GraphicalCanvasTools {...shared} width={1500} fullscreen />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Vollbild schließen' })).toHaveFocus());

    rerender(<GraphicalCanvasTools {...shared} width={1100} fullscreen={false} />);
    await waitFor(() => expect(screen.getByRole('button', { name: labels.more, expanded: false })).toHaveFocus());
  });

  it('keeps the compact plant action mounted while the planting dialog changes its label', () => {
    const toggle = vi.fn();
    const add = vi.fn();
    const shared = { width: 375, height: 600, fullscreen: false, onZoom: vi.fn(), onFit: vi.fn(),
      onFullscreen: vi.fn(), onRotate: vi.fn(), onTriggerChange: vi.fn(), warnings: null };
    const { rerender } = render(<GraphicalCanvasTools {...shared} individualPlants={{ active: false, toggle, add }} />);
    fireEvent.click(screen.getByRole('button', { name: labels.more }));
    const button = screen.getByRole('button', { name: 'Pflanzen hinzufügen' });
    button.focus();
    fireEvent.click(button);
    expect(add).toHaveBeenCalledOnce();

    rerender(<GraphicalCanvasTools {...shared} individualPlants={{ active: false, toggle }} />);
    expect(screen.getByRole('button', { name: labels.plants })).toBe(button);
    expect(button).toHaveFocus();
  });

  it('promotes the only eligible action and retains the trigger node as actions regroup', () => {
    const toggle = vi.fn();
    const onTriggerChange = vi.fn();
    const shared = { height: 900, fullscreen: false, onZoom: vi.fn(), onFit: vi.fn(),
      onFullscreen: vi.fn(), onRotate: vi.fn(), onTriggerChange, warnings: null };
    const { rerender } = render(<GraphicalCanvasTools {...shared} width={1500}
      individualPlants={{ active: true, toggle }} />);
    const direct = screen.getByRole('button', { name: labels.plants, pressed: true });
    expect(onTriggerChange).toHaveBeenLastCalledWith(direct);
    expect(screen.queryByRole('button', { name: labels.more })).not.toBeInTheDocument();
    fireEvent.click(direct);
    expect(toggle).toHaveBeenCalledTimes(1);

    direct.focus();
    rerender(<GraphicalCanvasTools {...shared} width={800} individualPlants={{ active: true, toggle }} />);
    const more = screen.getByRole('button', { name: labels.more, expanded: false });
    expect(more).toBe(direct);
    expect(more).toHaveFocus();
    expect(screen.queryByRole('button', { name: labels.plants })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: labels.rotation })).not.toBeInTheDocument();
  });
});
