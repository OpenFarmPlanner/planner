import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { GraphicalScaleIndicator } from '../pages/GraphicalScaleIndicator';
import { UsCustomaryProject } from './helpers/unitSystem';

describe('GraphicalScaleIndicator', () => {
  it('shows only the distance and the bar, named by the scale label', () => {
    render(<GraphicalScaleIndicator scale={1} compact={false} visible />);
    const indicator = screen.getByTestId('graphical-scale-indicator');
    expect(indicator.textContent).toMatch(/^\d[\d.,]*\s(cm|m)$/);
    expect(screen.getByRole('img')).toHaveAccessibleName(`Maßstab · ${indicator.textContent}`);
    expect(screen.getByTestId('graphical-metric-scale-bar')).toBeInTheDocument();
  });

  it('keeps one width beside the legend button at every zoom level', () => {
    const { rerender } = render(<GraphicalScaleIndicator scale={1} compact={false} visible besideLegend />);
    for (const scale of [1, 1.2, 1.7, 3]) {
      rerender(<GraphicalScaleIndicator scale={scale} compact={false} visible besideLegend />);
      expect(screen.getByTestId('graphical-scale-indicator')).toHaveStyle({ width: '112px' });
    }
  });

  it('renders nothing when nothing is measured', () => {
    const { container } = render(<GraphicalScaleIndicator scale={1} compact={false} visible={false} />);
    expect(container).toBeEmptyDOMElement();
  });

  it.each([[0.05, '200 ft'], [1, '10 ft'], [6, '2 ft'], [15, '1 ft'], [20, '6 in'], [150, '1 in']])(
    'shows round feet or inches at scale %s in a US project', (scale, distance) => {
      render(<GraphicalScaleIndicator scale={scale} compact={false} visible />, { wrapper: UsCustomaryProject });
      expect(screen.getByTestId('graphical-scale-indicator')).toHaveTextContent(distance);
      expect(screen.getByRole('img')).toHaveAccessibleName(`Maßstab · ${distance}`);
    });
});
