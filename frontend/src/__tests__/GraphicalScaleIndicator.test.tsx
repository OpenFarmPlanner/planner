import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { GraphicalScaleIndicator } from '../pages/GraphicalScaleIndicator';

describe('GraphicalScaleIndicator', () => {
  it('shows only the distance and the bar, named by the scale label', () => {
    render(<GraphicalScaleIndicator scale={1} compact={false} visible />);
    const indicator = screen.getByTestId('graphical-scale-indicator');
    expect(indicator.textContent).toMatch(/^\d[\d.,]*\s(cm|m)$/);
    expect(screen.getByRole('img')).toHaveAccessibleName(`Maßstab · ${indicator.textContent}`);
    expect(screen.getByTestId('graphical-metric-scale-bar')).toBeInTheDocument();
  });

  it('renders nothing when nothing is measured', () => {
    const { container } = render(<GraphicalScaleIndicator scale={1} compact={false} visible={false} />);
    expect(container).toBeEmptyDOMElement();
  });
});
