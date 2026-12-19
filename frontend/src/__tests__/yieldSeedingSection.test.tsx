import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { YieldSection } from '../crops/sections/YieldSection';
import { SeedingSection } from '../crops/sections/SeedingSection';

import i18n from '../i18n/config';

const t = (key: string, options?: Record<string, unknown>) =>
  i18n.getFixedT('de', 'crops')(key, options) as string;

describe('YieldSection and SeedingSection', () => {
  it('changes yield unit via select', () => {
    const onChange = vi.fn();

    render(
      <YieldSection
        formData={{ harvest_method: '' }}
        errors={{ harvest_method: 'required' }}
        onChange={onChange}
        t={t}
      />
    );

    const harvestCombobox = screen.getAllByRole('combobox')[0];
    fireEvent.mouseDown(harvestCombobox);
    fireEvent.click(screen.getByRole('option', { name: 'Pro Pflanze' }));

    expect(onChange).toHaveBeenCalledWith('harvest_method', 'per_plant');
    expect(screen.getByLabelText('Erwarteter Ertrag')).toHaveAttribute('inputmode', 'decimal');
    expect(screen.getByText('Ertragseinheit ist bei angegebenem Ertrag erforderlich')).toBeInTheDocument();
  });

  it('is titled "Ertrag" and holds no harvest duration (it sits in the timing section)', () => {
    render(<YieldSection formData={{}} errors={{}} onChange={vi.fn()} t={t} />);

    expect(screen.getByRole('heading', { name: 'Ertrag' })).toBeInTheDocument();
    expect(screen.queryByLabelText(t('form.harvestDurationDays'))).not.toBeInTheDocument();
  });

  it('shows no hover tooltips on the seed rate and safety margin fields', async () => {
    const user = userEvent.setup();
    render(
      <SeedingSection
        formData={{ cultivation_types: ['direct_sowing'], seed_rate_direct_unit: 'g_per_m2', seed_rate_direct_value: 3 }}
        errors={{}}
        onChange={vi.fn()}
        t={t}
      />
    );

    for (const field of [screen.getByLabelText('Menge'), screen.getByLabelText('Sicherheitszuschlag für Saatgut (%)')]) {
      await user.hover(field);
      await user.click(field);
    }
    await user.hover(screen.getAllByRole('combobox')[0]);
    // MUI opens a tooltip after its enter delay; wait past it.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    // Only the thousand kernel weight keeps its help, behind an info button.
    expect(screen.getAllByRole('button', { name: /^Info zu / })).toHaveLength(1);
  });

  it('explains the thousand kernel weight through an info button inside the field', async () => {
    const user = userEvent.setup();
    render(<SeedingSection formData={{ cultivation_types: ['direct_sowing'] }} errors={{}} onChange={vi.fn()} t={t} />);

    const field = screen.getByLabelText('1000-Korn-Gewicht (g)');
    await user.hover(field);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    const infoButton = screen.getByRole('button', { name: 'Info zu 1000-Korn-Gewicht (g)' });
    expect(field.closest('.MuiInputBase-root')).toContainElement(infoButton);
    await user.click(infoButton);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(t('form.thousandKernelWeightHelp'));
    await user.click(document.body);
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
  });

  it('handles seeding unit select and blur callbacks', () => {
    const onChange = vi.fn();

    render(
      <SeedingSection
        formData={{ cultivation_types: ['direct_sowing'], seed_rate_direct_unit: 'g_per_m2', seed_rate_direct_value: 3 }}
        errors={{ seed_rate_direct_value: 'invalid' }}
        onChange={onChange}
        t={t}
      />
    );

    const amountInput = screen.getByLabelText('Menge');
    expect(amountInput).toHaveAttribute('min', '0.001');
    expect(amountInput).toHaveAttribute('step', '0.001');
    expect(amountInput).toHaveAttribute('inputmode', 'decimal');
    fireEvent.change(amountInput, { target: { value: '4' } });
    expect(onChange).toHaveBeenCalledWith('seed_rate_direct_value', 4);

    expect(screen.getByLabelText('Sicherheitszuschlag für Saatgut (%)')).toHaveAttribute('inputmode', 'decimal');
    expect(screen.getByLabelText('1000-Korn-Gewicht (g)')).toHaveAttribute('inputmode', 'decimal');

    const unitCombobox = screen.getAllByRole('combobox')[0];
    fireEvent.mouseDown(unitCombobox);
    fireEvent.click(screen.getByRole('option', { name: 'g / lfm' }));
    expect(onChange).toHaveBeenCalledWith('seed_rate_direct_unit', 'g_per_lfm');
    
    expect(screen.getByText('invalid')).toBeInTheDocument();
  });

  it('uses backend seed-rate constraints for seeds per plant inputs', () => {
    render(
      <SeedingSection
        formData={{
          cultivation_types: ['pre_cultivation'],
          seed_rate_pre_cultivation_unit: 'seeds_per_plant',
          seed_rate_pre_cultivation_value: 1,
        }}
        errors={{}}
        onChange={vi.fn()}
        t={t}
        seedRateUnitConstraints={{
          g_per_m2: { value_type: 'number', step: 0.001, minimum: 0.001 },
          g_per_lfm: { value_type: 'number', step: 0.001, minimum: 0.001 },
          seeds_per_m2: { value_type: 'number', step: 0.001, minimum: 0.001 },
          seeds_per_lfm: { value_type: 'number', step: 0.001, minimum: 0.001 },
          seeds_per_plant: { value_type: 'integer', step: 1, minimum: 1 },
        }}
      />
    );

    const amountInput = screen.getByLabelText('Menge');
    expect(amountInput).toHaveAttribute('min', '1');
    expect(amountInput).toHaveAttribute('step', '1');
    expect(amountInput).toHaveAttribute('inputmode', 'numeric');
  });

  it('displays inline errors on the pre-cultivation and direct-sowing seed-rate unit and value fields', () => {
    render(
      <SeedingSection
        formData={{
          cultivation_types: ['direct_sowing', 'pre_cultivation'],
          seed_rate_direct_value: 0,
          seed_rate_direct_unit: 'g_per_m2',
          seed_rate_pre_cultivation_value: 2,
          seed_rate_pre_cultivation_unit: null,
        }}
        errors={{
          seed_rate_direct_value: t('form.seedRateValueRequired'),
          seed_rate_pre_cultivation_unit: t('form.seedRateUnitRequired'),
        }}
        onChange={vi.fn()}
        t={t}
      />
    );

    const directValueContainer = document.querySelector('[data-demand-field="seed_rate_direct_value"]');
    expect(directValueContainer).toHaveTextContent(t('form.seedRateValueRequired'));

    const preUnitContainer = document.querySelector('[data-demand-field="seed_rate_pre_cultivation_unit"]');
    expect(preUnitContainer).toHaveTextContent(t('form.seedRateUnitRequired'));
    const preUnitError = document.getElementById('crop-seed_rate_pre_cultivation_unit-error');
    expect(preUnitError).toHaveTextContent(t('form.seedRateUnitRequired'));
  });

  it('preserves over-precision drafts without silent rounding on blur and exposes inline errors on expected yield and thousand-kernel weight', () => {
    const onYieldChange = vi.fn();
    const { rerender: rerenderYield } = render(
      <YieldSection
        formData={{ harvest_method: 'per_sqm', expected_yield: 1.2345678 }}
        errors={{ expected_yield: 'Gib höchstens 2 Nachkommastellen ein.' }}
        onChange={onYieldChange}
        t={t}
      />
    );

    const yieldInput = screen.getByLabelText('Erwarteter Ertrag (kg/m²)');
    expect(yieldInput).toHaveValue('1,2345678');
    expect(yieldInput).toHaveAttribute('aria-invalid', 'true');
    expect(yieldInput).toHaveAccessibleDescription('Gib höchstens 2 Nachkommastellen ein.');
    fireEvent.blur(yieldInput);
    expect(yieldInput).toHaveValue('1,2345678');

    rerenderYield(
      <YieldSection
        formData={{ harvest_method: 'per_sqm', expected_yield: 123456789 }}
        errors={{ expected_yield: 'Diese Zahl ist zu groß.' }}
        onChange={onYieldChange}
        t={t}
      />
    );
    expect(yieldInput).toHaveValue('123456789');
    expect(yieldInput).toHaveAttribute('aria-invalid', 'true');
    expect(yieldInput).toHaveAccessibleDescription('Diese Zahl ist zu groß.');

    const onWeightChange = vi.fn();
    render(
      <SeedingSection
        formData={{ cultivation_types: ['pre_cultivation'], thousand_kernel_weight_g: 4.2345678 }}
        errors={{ thousand_kernel_weight_g: 'Gib höchstens 2 Nachkommastellen ein.' }}
        onChange={onWeightChange}
        t={t}
      />
    );

    const weightInput = screen.getByLabelText('1000-Korn-Gewicht (g)');
    expect(weightInput).toHaveValue('4,2345678');
    expect(weightInput).toHaveAttribute('aria-invalid', 'true');
    expect(weightInput).toHaveAccessibleDescription('Gib höchstens 2 Nachkommastellen ein.');
    fireEvent.blur(weightInput);
    expect(weightInput).toHaveValue('4,2345678');

    fireEvent.change(weightInput, { target: { value: '4.23' } });
    expect(onWeightChange).toHaveBeenCalledWith('thousand_kernel_weight_g', 4.23);
    fireEvent.change(weightInput, { target: { value: '' } });
    expect(onWeightChange).toHaveBeenCalledWith('thousand_kernel_weight_g', undefined);
  });

});
