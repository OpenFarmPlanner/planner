import { ThemeProvider } from '@mui/material/styles';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CropLoss } from '../api/types';
import { CropLossDialog } from '../planting-plans/CropLossDialog';
import theme from '../theme';
import { UsCustomaryProject } from './helpers/unitSystem';

const api = vi.hoisted(() => ({ patch: vi.fn(), create: vi.fn() }));
vi.mock('../api/api', () => ({ cropLossAPI: api }));

const loss = (area: string): CropLoss => ({
  id: 3, planting_plan: 7, date: '2026-05-01', loss_type: 'partial', cause: 'frost',
  extent_value: area, extent_unit: 'sqm', note: '',
} as CropLoss);

const dialog = (incident: CropLoss) => (
  <ThemeProvider theme={theme}>
    <CropLossDialog planId={7} initialDate="2026-05-01" incident={incident} onClose={vi.fn()} onSaved={vi.fn()} />
  </ThemeProvider>
);
const extent = () => screen.getByRole('textbox', { name: 'Ausmaß (optional)' });
const save = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(api.patch).toHaveBeenCalled());
  return (api.patch.mock.lastCall?.[1] as { extent_value: string }).extent_value;
};

beforeEach(() => {
  vi.resetAllMocks();
  api.patch.mockResolvedValue({ data: {} });
});

describe('the lost area of a plan (#3231)', () => {
  it('is entered in square feet and stored in square metres', async () => {
    render(<UsCustomaryProject>{dialog(loss('3.330'))}</UsCustomaryProject>);
    expect(extent()).toHaveValue('35,84');
    await userEvent.click(screen.getByRole('combobox', { name: 'Einheit' }));
    expect(screen.getByRole('option', { name: 'Fläche (ft²)' })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());

    fireEvent.change(extent(), { target: { value: '50' } });
    expect(await save()).toBe('4.645152');
  });

  it('keeps an unchanged value that is finer than its text or than an entry', async () => {
    const view = render(<UsCustomaryProject>{dialog(loss('3.330'))}</UsCustomaryProject>);
    expect(await save()).toBe('3.330');
    view.unmount();
    api.patch.mockClear();

    render(dialog(loss('4.645152')));
    expect(await save()).toBe('4.645152');
  });

  it('takes three decimals in a metric project as before', async () => {
    render(dialog(loss('3.330')));
    expect(extent()).toHaveValue('3,33');
    fireEvent.change(extent(), { target: { value: '1,2345' } });
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    expect(await screen.findByText(/drei Nachkommastellen/)).toBeInTheDocument();
    fireEvent.change(extent(), { target: { value: '1,234' } });
    expect(await save()).toBe('1.234');
  });

  it('reports a third decimal in square feet instead of rounding it', async () => {
    render(<UsCustomaryProject>{dialog(loss('3.330'))}</UsCustomaryProject>);
    fireEvent.change(extent(), { target: { value: '50,125' } });
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    expect(await screen.findByText(/zwei Nachkommastellen/)).toBeInTheDocument();
    expect(api.patch).not.toHaveBeenCalled();
    fireEvent.change(extent(), { target: { value: '50,12' } });
    expect(await save()).toBe('4.6563003648');
  });
});
