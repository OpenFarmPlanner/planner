import { render, screen, within } from '@testing-library/react';
import { getContrastRatio, ThemeProvider } from '@mui/material/styles';
import { describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { GraphicalSelectionLayer, type GraphicalSelectionTarget } from '../pages/GraphicalSelectionLayer';
import theme from '../theme';

vi.mock('react-konva', () => {
  const Shape = (props: {
    'data-testid'?: string; radius?: number; width?: number; strokeWidth?: number;
    stroke?: string; strokeScaleEnabled?: boolean; dash?: number[]; listening?: boolean; children?: ReactNode;
  }) => (
    <div data-testid={props['data-testid']} data-width={props.width} data-radius={props.radius}
      data-stroke={props.stroke} data-stroke-width={props.strokeWidth} data-stroke-scale={String(props.strokeScaleEnabled)}
      data-dash={props.dash?.join(',')} data-listening={String(props.listening)}>
      {props.children}
    </div>
  );
  return { Circle: Shape, Group: Shape, Rect: Shape };
});

const tinyLayout: GraphicalSelectionTarget = {
  key: 'layout:8', kind: 'layout', testId: 'layout-outline', rect: { x: 2, y: 3, width: 0.1, height: 0.2 },
};
const exactStem: GraphicalSelectionTarget = {
  key: 'stem:first', kind: 'stem', testId: 'stem-outline', rect: { x: 40, y: 30, width: 0, height: 0 },
};

const AppTheme = ({ children }: { children: ReactNode }) => <ThemeProvider theme={theme}>{children}</ThemeProvider>;

describe('GraphicalSelectionLayer', () => {
  it('uses fixed screen strokes and minimum sizes for small footprints and exact stems', () => {
    const targets = [tinyLayout, exactStem];
    const view = render(<GraphicalSelectionLayer targets={targets} scale={0.25} />, { wrapper: AppTheme });

    for (const scale of [0.25, 30]) {
      view.rerender(<GraphicalSelectionLayer targets={targets} scale={scale} />);
      const layout = screen.getByTestId('layout-outline');
      const stem = screen.getByTestId('stem-outline');
      expect(Number(layout.getAttribute('data-width')) * scale).toBeCloseTo(16);
      expect(Number(stem.getAttribute('data-radius')) * scale).toBeCloseTo(8);
      for (const edge of [layout, stem]) {
        expect(edge).toHaveAttribute('data-stroke', theme.palette.graphicSelection);
        expect(edge).toHaveAttribute('data-stroke-scale', 'false');
        expect(edge).toHaveAttribute('data-stroke-width', '3');
        expect(edge).not.toHaveAttribute('data-dash');
      }
    }

    expect(screen.getByTestId('graphical-selection-layer')).toHaveAttribute('data-listening', 'false');
    expect(screen.getByTestId('graphical-selection-group-outline')).toBeInTheDocument();
    expect(getContrastRatio(theme.palette.graphicSelection, theme.palette.common.white)).toBeGreaterThan(3);
    expect(tinyLayout.rect).toEqual({ x: 2, y: 3, width: 0.1, height: 0.2 });
  });

  it('draws ancestors below descendants and keeps invalid feedback separate', () => {
    const parent: GraphicalSelectionTarget = {
      key: 'field:1', kind: 'field', testId: 'parcel-outline', rect: { x: 0, y: 0, width: 100, height: 100 },
    };
    const view = render(<GraphicalSelectionLayer targets={[exactStem, { ...tinyLayout, invalid: true }, parent]} scale={10} />,
      { wrapper: AppTheme });
    const layer = within(screen.getByTestId('graphical-selection-layer'));
    expect(layer.queryByTestId('graphical-selection-group-outline')).not.toBeInTheDocument();
    expect(layer.getAllByTestId(/^(parcel|layout|stem)-outline$/).map(shape => shape.getAttribute('data-testid')))
      .toEqual(['parcel-outline', 'layout-outline', 'stem-outline']);
    expect(layer.getByTestId('graphical-selection-invalid-outline')).toHaveAttribute('data-dash', '0.4,0.4');
    expect(layer.getByTestId('layout-outline')).not.toHaveAttribute('data-dash');

    view.rerender(<GraphicalSelectionLayer targets={[]} scale={10} />);
    expect(screen.queryByTestId('graphical-selection-layer')).not.toBeInTheDocument();
  });

  it('omits a redundant group outline at a fractional position and zoom', () => {
    const parent: GraphicalSelectionTarget = {
      key: 'field:2', kind: 'field', testId: 'parcel-outline', rect: { x: 345.45, y: 0, width: 100, height: 100 },
    };
    const child = { ...tinyLayout, rect: { ...tinyLayout.rect, x: 375, y: 30 } };
    render(<GraphicalSelectionLayer targets={[parent, child]} scale={0.37} />, { wrapper: AppTheme });
    expect(screen.queryByTestId('graphical-selection-group-outline')).not.toBeInTheDocument();
  });
});
