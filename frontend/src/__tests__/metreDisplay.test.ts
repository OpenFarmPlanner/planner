import { describe, expect, it } from 'vitest';
import { shortcutLabelValues } from '../commands/shortcutReference';
import { bedAreaText, generationLimits, smallestCanopyText } from '../pages/graphicalMeasurementTexts';
import { metreDisplay } from '../utils/metreDisplay';
import { metreGrid, trimMetres } from '../utils/metreGrid';
import { testMeasurements } from './helpers/measurements';

const us = testMeasurements('us_customary', 'en-US');
const metric = testMeasurements('metric', 'en-US');

describe('metres of Graphic', () => {
  it('shows sizes in feet and spacings in inches in a US project only', () => {
    expect(metreDisplay(us, 'extent').text(0.762)).toBe('2.5 ft');
    expect(metreDisplay(us, 'spacing').text(0.1016)).toBe('4 in');
    expect(metreDisplay(us, 'spacing').text(0.104775)).toBe('4.125 in');
    expect(metreDisplay(metric, 'extent').text(0.762, { maximumFractionDigits: 2 })).toBe('0.76 m');
    expect(metreDisplay(metric, 'spacing').text(0.125, { maximumFractionDigits: 3 })).toBe('0.125 m');
  });

  it('reads every typed 0.01 ft and 1/8 in back as typed', () => {
    const extents = metreDisplay(us, 'extent');
    const spacings = metreDisplay(us, 'spacing');
    for (let step = 1; step <= 2000; step += 1) {
      const feet = step / 100;
      expect(extents.toDisplay(extents.fromDisplay(feet, 2)!)).toBe(feet);
      const inches = step / 8;
      expect(spacings.toDisplay(spacings.fromDisplay(inches, 3)!)).toBe(inches);
    }
  });

  it('uses a known value that reads the same, and refuses what it cannot keep', () => {
    const extents = metreDisplay(us, 'extent');
    expect(extents.parse('3.94', 2, [1.2])).toBe(1.2);
    expect(extents.parse('3.94', 2)).toBe(1.200912);
    expect(extents.parse('3.945', 2, [1.2])).toBeNull();
    expect(extents.parse('', 2)).toBeNull();
    expect(metreDisplay(metric, 'extent').parse('1.21', 2, [1.2])).toBe(1.21);
    expect(metreDisplay(metric, 'extent').parse('1.215', 2)).toBeNull();
    // A layout measured in feet keeps its sides when it is opened in a metric project.
    expect(metreDisplay(metric, 'extent').parse('0.762', 2, [0.762])).toBe(0.762);
  });

  it('names limits in the units of the project', () => {
    expect(smallestCanopyText(metric)).toBe('0.01 m');
    expect(smallestCanopyText(us)).toBe('0.04 ft');
    expect(generationLimits(metric)).toEqual({ minSpacing: '0.01 m', minMargin: '0 m' });
    expect(generationLimits(us)).toEqual({ minSpacing: '0.01 in', minMargin: '0 in' });
    expect(shortcutLabelValues(metric).step).toBe('1 m');
    expect(shortcutLabelValues(us).step).toBe('1 ft');
  });
});

describe('bed area on the canvas', () => {
  it('shows ft² or the stored m² without the extra decimals of an area in feet', () => {
    expect(bedAreaText(23.22576, us)).toBe('250 ft²');
    expect([7.2, 0, 23.22576].map(area => bedAreaText(area, metric))).toEqual(['7.2 m²', '- m²', '23.23 m²']);
    expect(bedAreaText(0, us)).toBe('- ft²');
  });
});

describe('steps of Graphic', () => {
  it('keeps the metric steps', () => {
    const grid = metreGrid('metric');
    expect([grid.drawStep, grid.snappedStep, grid.nudge.small, grid.nudge.large, grid.cursorStep])
      .toEqual([0.1, 0.01, 0.1, 1, 0.5]);
    expect(grid.request).toEqual({});
    expect([grid.round(0.762), grid.roundPoint(0.0508), grid.trim(1.234), grid.floor(0.769)]).toEqual([0.76, 0.05, 1.23, 0.76]);
  });

  it('draws and moves in 3 in and 1 ft in a US project', () => {
    const grid = metreGrid('us_customary');
    const feet = (metres: number) => us.text(metres, 'length');
    expect([grid.drawStep, grid.snappedStep, grid.nudge.small, grid.nudge.large, grid.cursorStep].map(feet))
      .toEqual(['0.25 ft', '0.01 ft', '0.25 ft', '1 ft', '1 ft']);
    expect(grid.request).toEqual({ coordinate_places: 6 });
    expect([grid.round(0.7615), grid.roundPoint(0.0508), grid.roundPoint(0.104775)]).toEqual([0.762, 0.0508, 0.104775]);
    // A stored metric value is not moved to the grid.
    expect([grid.trim(1.2), grid.floor(1.2), grid.ceil(1.2)]).toEqual([1.2, 1.2, 1.2]);
  });

  it('trims floating-point noise without losing metric or US customary precision (#3404)', () => {
    expect([
      trimMetres(1.1999999999999997),
      trimMetres(1.2000000000000002),
      trimMetres(0.7999999999999998),
      trimMetres(14.999999999999998),
      trimMetres(0.7500000000000009),
      trimMetres(0.7619999999999996),
      trimMetres(30.480000000000004),
      trimMetres(2.2402800000000003),
      trimMetres(0.00012700000000000002),
    ]).toEqual([1.2, 1.2, 0.8, 15, 0.75, 0.762, 30.48, 2.24028, 0.000127]);
    expect(Object.is(trimMetres(-2.220446049250313e-16), 0)).toBe(true);
    expect(Object.is(trimMetres(4.440892098500626e-16), 0)).toBe(true);
  });
});
