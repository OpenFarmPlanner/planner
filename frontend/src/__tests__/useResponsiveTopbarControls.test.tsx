import { render, screen } from '@testing-library/react';
import {
  naturalRowWidth,
  needsActionRow,
  useResponsiveTopbarControls,
  type TopbarRowWidths,
} from '../hooks/useResponsiveTopbarControls';

function sized<T extends HTMLElement>(node: T | null, width: number, contentWidth = width): void {
  if (!node) return;
  node.getBoundingClientRect = () => ({ width }) as DOMRect;
  Object.defineProperty(node, 'scrollWidth', { configurable: true, value: contentWidth });
}

function row(gap: number, children: Array<[width: number, contentWidth?: number]>): HTMLDivElement {
  const element = document.createElement('div');
  element.style.columnGap = `${gap}px`;
  for (const [width, contentWidth] of children) {
    const child = document.createElement('button');
    sized(child, width, contentWidth);
    element.append(child);
  }
  document.body.append(element);
  return element;
}

const fitting: TopbarRowWidths = {
  available: 900,
  gap: 8,
  navigation: 0,
  titleGroup: 120,
  titleControlsSpacing: 4,
  titleControls: 0,
  pageActions: 360,
  globalControls: 400,
};

describe('needsActionRow', () => {
  it('keeps page actions inline while every group fits with the toolbar gap', () => {
    // 120 + 8 + 360 + 400 = 888
    expect(needsActionRow(fitting)).toBe(false);
    expect(needsActionRow({ ...fitting, available: 888 })).toBe(false);
    expect(needsActionRow({ ...fitting, available: 887 })).toBe(true);
  });

  it('counts the navigation button, its gap and the spacing of inline title controls', () => {
    expect(needsActionRow({ ...fitting, navigation: 44 })).toBe(true);
    // 120 + 4 + 360 + 8 + 400 = 892
    expect(needsActionRow({ ...fitting, pageActions: 0, titleControls: 360 })).toBe(false);
    expect(needsActionRow({ ...fitting, pageActions: 0, titleControls: 360, titleControlsSpacing: 13 })).toBe(true);
  });

  it('never asks for a second row when nothing can move there', () => {
    expect(needsActionRow({ ...fitting, pageActions: 0, available: 100 })).toBe(false);
  });
});

describe('naturalRowWidth', () => {
  afterEach(() => document.body.replaceChildren());

  it('adds visible children, gaps, padding and margins at their natural width', () => {
    const element = row(10, [[100], [0], [80, 120]]);
    element.style.paddingRight = '4px';
    (element.lastElementChild as HTMLElement).style.marginLeft = '8px';
    // The squeezed child counts with its content width; the hidden one not at all.
    expect(naturalRowWidth(element)).toBe(100 + 10 + 8 + 120 + 4);
  });

  it('leaves out an excluded child and returns nothing for an empty row', () => {
    const element = row(4, [[82], [30], [200]]);
    expect(naturalRowWidth(element, undefined, element.lastElementChild)).toBe(82 + 4 + 30);
    expect(naturalRowWidth(row(4, []))).toBe(0);
    expect(naturalRowWidth(null)).toBe(0);
  });
});

function Topbar({ enabled = true, compact = false, viewSwitch = false, toolbarWidth, actionsWidth }: {
  enabled?: boolean;
  compact?: boolean;
  viewSwitch?: boolean;
  toolbarWidth: number;
  actionsWidth: number;
}) {
  const { wrapped, toolbarRef, titleGroupRef, titleRef, controlsRef, pageActionsRef, globalControlsRef } =
    useResponsiveTopbarControls(enabled, compact, 600);
  const controls = viewSwitch ? (
    <div ref={(node) => { controlsRef.current = node; sized(node?.firstElementChild as HTMLElement, 100); }}>
      <button type="button">Feldbelegung</button>
    </div>
  ) : null;
  const actions = (
    <div ref={(node) => { pageActionsRef.current = node; sized(node?.firstElementChild as HTMLElement, actionsWidth); }}>
      <button type="button">Import/Export</button>
    </div>
  );
  return (
    <>
      <div ref={(node) => {
        toolbarRef.current = node;
        if (node) Object.defineProperty(node, 'clientWidth', { configurable: true, value: toolbarWidth });
      }}>
        <div ref={titleGroupRef}>
          <h1 ref={(node) => { titleRef.current = node; sized(node, 120); }}>Kulturen</h1>
          {wrapped ? null : controls}
        </div>
        {wrapped ? null : actions}
        <div ref={(node) => { globalControlsRef.current = node; sized(node, 400); }} />
      </div>
      {wrapped ? <div data-testid="action-row">{controls}{actions}</div> : null}
    </>
  );
}

describe('useResponsiveTopbarControls', () => {
  it('moves the page actions into the second row only when they do not fit', () => {
    const { rerender } = render(<Topbar toolbarWidth={1000} actionsWidth={300} />);
    expect(screen.queryByTestId('action-row')).not.toBeInTheDocument();

    rerender(<Topbar toolbarWidth={700} actionsWidth={300} />);
    expect(screen.getByTestId('action-row')).toContainElement(screen.getByRole('button', { name: 'Import/Export' }));

    rerender(<Topbar toolbarWidth={1000} actionsWidth={300} />);
    expect(screen.queryByTestId('action-row')).not.toBeInTheDocument();
  });

  it('hands focus, or the focus of an open menu, to the moved page action', () => {
    const { rerender } = render(<Topbar toolbarWidth={1000} actionsWidth={300} />);
    screen.getByRole('button', { name: 'Import/Export' }).focus();

    rerender(<Topbar toolbarWidth={700} actionsWidth={300} />);
    const moved = screen.getByRole('button', { name: 'Import/Export' });
    expect(screen.getByTestId('action-row')).toContainElement(moved);
    expect(moved).toHaveFocus();

    // An open menu holds focus outside the group; its trigger is the expanded button.
    moved.setAttribute('aria-expanded', 'true');
    moved.blur();
    rerender(<Topbar toolbarWidth={1000} actionsWidth={300} />);
    expect(screen.queryByTestId('action-row')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import/Export' })).toHaveFocus();
  });

  it('hands focus to a moved title control such as a view switch', () => {
    const { rerender } = render(<Topbar viewSwitch toolbarWidth={1000} actionsWidth={300} />);
    screen.getByRole('button', { name: 'Feldbelegung' }).focus();

    rerender(<Topbar viewSwitch toolbarWidth={700} actionsWidth={300} />);
    const moved = screen.getByRole('button', { name: 'Feldbelegung' });
    expect(screen.getByTestId('action-row')).toContainElement(moved);
    expect(moved).toHaveFocus();
  });

  it('keeps a view without page actions on one row', () => {
    render(<Topbar toolbarWidth={300} actionsWidth={0} />);
    expect(screen.queryByTestId('action-row')).not.toBeInTheDocument();
  });

  it('always uses the second row on the compact topbar and never when disabled', () => {
    const { rerender } = render(<Topbar compact toolbarWidth={1000} actionsWidth={300} />);
    expect(screen.getByTestId('action-row')).toBeInTheDocument();

    rerender(<Topbar enabled={false} toolbarWidth={300} actionsWidth={300} />);
    expect(screen.queryByTestId('action-row')).not.toBeInTheDocument();
  });
});
