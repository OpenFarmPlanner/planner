import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { MeasurementField } from '../components/inputs/MeasurementField';
import { metricUnit } from '../utils/measurements';
import type { MeasurementKind } from '../utils/measurementConversion';
import { testMeasurements } from './helpers/measurements';
import { UsCustomaryProject } from './helpers/unitSystem';

describe('createMeasurements', () => {
  it('formats and parses US customary values with their symbol', () => {
    const measurements = testMeasurements('us_customary', 'en-US');
    expect(measurements.text(23.22576, 'area')).toBe('250 ft²');
    expect(measurements.text(30.48, 'length', { maximumFractionDigits: 0 })).toBe('100 ft');
    expect(measurements.input(1000, 'area')).toBe('10763.91');
    expect(measurements.parse('2.5', 'smallLength')).toBe(6.35);
    expect(measurements.parse('wide', 'smallLength')).toBeNull();
  });

  it('keeps the stored value while the entered number reads the same', () => {
    const measurements = testMeasurements('us_customary', 'en-US');
    expect(measurements.parse('9.84', 'smallLength', 25)).toBe(25);
    expect(measurements.toMetric(9.84, 'smallLength', 25)).toBe(25);
    expect(measurements.toMetric(10, 'smallLength', 25)).toBe(25.4);
  });

  it('leaves metric values and number options as they are', () => {
    const measurements = testMeasurements('metric', 'de-DE');
    expect(measurements.text(1234.5, 'area', { minimumFractionDigits: 2 })).toBe('1.234,50 m²');
    expect(measurements.parse('1,239', 'length', 1.24)).toBe(1.239);
  });

  it('names the metric unit for files', () => {
    expect(metricUnit('area', (key) => key)).toBe('common:units.squareMeters');
  });
});

function Field({ initial, kind, onChange }: { initial: number; kind: MeasurementKind; onChange: (value: number | null) => void }) {
  const [value, setValue] = useState<number | null>(initial);
  return <MeasurementField label="Value" kind={kind} value={value}
    onValueChange={(next) => { onChange(next); setValue(next); }} />;
}

describe('MeasurementField', () => {
  it('shows and accepts US customary numbers and restores the opened value', () => {
    const onChange = vi.fn();
    render(<UsCustomaryProject><Field initial={25} kind="smallLength" onChange={onChange} /></UsCustomaryProject>);
    const input = screen.getByRole('textbox', { name: 'Value' });
    expect(input).toHaveValue('9,84');

    fireEvent.change(input, { target: { value: '2,5' } });
    expect(onChange).toHaveBeenLastCalledWith(6.35);
    fireEvent.change(input, { target: { value: '9,84' } });
    expect(onChange).toHaveBeenLastCalledWith(25);
    fireEvent.change(input, { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it('is a plain decimal field in a metric project', () => {
    const onChange = vi.fn();
    render(<Field initial={25.125} kind="smallLength" onChange={onChange} />);
    const input = screen.getByRole('textbox', { name: 'Value' });
    expect(input).toHaveValue('25,125');
    fireEvent.change(input, { target: { value: '2,5' } });
    expect(onChange).toHaveBeenLastCalledWith(2.5);
  });
});
