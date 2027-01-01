import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TimingSection } from '../crops/sections/TimingSection';
import type { GetVarietyFieldHighlightSx } from '../crops/varietyValueAccent';

const translations: Record<string, string> = {
  'form.cultivationType': 'Anbauart',
  'form.cultivationTypeDirectSowing': 'Direktsaat',
  'form.cultivationTypePreCultivation': 'Pflanzung',
  'form.growthDurationDays': 'Wachstumsdauer (Tage)',
  'form.growthDurationDaysHelp': 'Zeit von Aussaat oder Pflanzdatum bis zum Erntebeginn.',
  'form.growthDurationPreCultivationDays': 'Pflanzung: Wachstumsdauer (Tage)',
  'form.growthDurationPreCultivationDaysHelp': 'Zeit vom Pflanzdatum bis zum Erntebeginn.',
  'form.growthDurationDirectSowingDays': 'Direktsaat: Wachstumsdauer (Tage)',
  'form.growthDurationDirectSowingDaysHelp': 'Zeit von der Aussaat bis zum Erntebeginn.',
  'form.propagationDurationDays': 'Anzuchtdauer (Tage)',
  'form.propagationDurationDaysHelp': 'Zeit vom Beginn der Anzucht bis zum Pflanzdatum.',
  'form.directSowingPropagationDisabledHelp': 'Bei Direktsaat ist keine Anzuchtdauer erforderlich.',
  'form.harvestDurationDays': 'Erntedauer (Tage)',
  'form.harvestDurationDaysHelp': 'Zeitraum vom Beginn bis zum Ende der Ernte.',
  'form.fieldInfoAriaLabel': 'Info zu {{field}}',
  'siteHealth.fields.planning_type': 'Planungsart',
  'siteHealth.fields.recommended_planning_type': 'Empfohlene Planungsart',
  'siteHealth.fields.standing_time_years': 'Standzeit (Jahre)',
  'siteHealth.standingTimeHelp': 'Bestimmt das vorgeschlagene Räumungsdatum.',
  'siteHealth.values.planning_type.single_cycle': 'Satzkultur',
  'siteHealth.values.planning_type.perennial': 'Dauerkultur',
  'timingTabs.singleCycleHint': 'Ein Anbauzyklus, danach wird das Beet frei.',
  'timingTabs.perennialHint': 'Bleibt mehrere Jahre auf dem Beet.',
  'annualHarvest.window': 'Jährliches Erntefenster',
  'timingTabs.defaultBadge': 'Standard',
  'timingTabs.recommendedBadge': 'Empfohlen',
  'timingTabs.defaultForNewPlans': 'Standard für neue Anbaupläne',
  'timingTabs.defaultInherited': 'Standard (von der Kultur)',
  'timingTabs.useAsDefault': 'Als Standard verwenden',
  'timingTabs.useInheritedDefault': 'Standard der Kultur verwenden',
  'timingTabs.recommendedForNewPlans': 'Empfohlen für neue Anbaupläne',
  'timingTabs.recommendedInherited': 'Empfohlen (von der Kultur)',
  'timingTabs.useAsRecommendation': 'Als Empfehlung verwenden',
  'timingTabs.useInheritedRecommendation': 'Empfehlung der Kultur verwenden',
  'timingTabs.removeRecommendation': 'Empfehlung entfernen',
};

const t = (key: string, options?: Record<string, unknown>) => (translations[key] ?? key)
  .replace('{{field}}', String(options?.field ?? ''));

const PRE_CULTIVATION = { cultivation_type: 'pre_cultivation', cultivation_types: ['pre_cultivation'] } as const;

describe('timing section', () => {
  it('parses growth, propagation and harvest duration inputs', () => {
    const onChange = vi.fn();

    render(<TimingSection formData={{ ...PRE_CULTIVATION, harvest_duration_days: 7 }} errors={{}} onChange={onChange} t={t} />);

    const growthInput = screen.getByLabelText('Wachstumsdauer (Tage)');
    const propagationInput = screen.getByLabelText('Anzuchtdauer (Tage)');
    const harvestInput = screen.getByLabelText('Erntedauer (Tage)');

    for (const input of [growthInput, propagationInput, harvestInput]) {
      expect(input).toHaveAttribute('inputmode', 'numeric');
    }

    fireEvent.change(growthInput, { target: { value: '30' } });
    fireEvent.change(propagationInput, { target: { value: '8' } });
    fireEvent.change(harvestInput, { target: { value: '12' } });
    fireEvent.change(harvestInput, { target: { value: '' } });

    expect(onChange).toHaveBeenCalledWith('growth_duration_pre_cultivation_days', 30);
    expect(onChange).toHaveBeenCalledWith('propagation_duration_days', 8);
    expect(onChange).toHaveBeenCalledWith('harvest_duration_days', 12);
    expect(onChange).toHaveBeenCalledWith('harvest_duration_days', null);
  });

  it('has one growth duration per cultivation type and names where each count starts (#3500)', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<TimingSection
      formData={{ cultivation_type: 'direct_sowing', cultivation_types: ['direct_sowing', 'pre_cultivation'], growth_duration_pre_cultivation_days: 52, growth_duration_direct_sowing_days: 66 }}
      errors={{}} onChange={onChange} t={t}
    />);

    for (const [label, value, help, field] of [
      ['Pflanzung: Wachstumsdauer (Tage)', 52, 'Zeit vom Pflanzdatum bis zum Erntebeginn.', 'growth_duration_pre_cultivation_days'],
      ['Direktsaat: Wachstumsdauer (Tage)', 66, 'Zeit von der Aussaat bis zum Erntebeginn.', 'growth_duration_direct_sowing_days'],
    ] as const) {
      const input = screen.getByLabelText(label);
      expect(input).toHaveValue(value);
      await user.click(screen.getByRole('button', { name: `Info zu ${label}` }));
      expect(await screen.findByRole('tooltip')).toHaveTextContent(help);
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
      fireEvent.change(input, { target: { value: '' } });
      expect(onChange).toHaveBeenLastCalledWith(field, null);
    }
  });

  it.each([
    ['direct_sowing', 'growth_duration_direct_sowing_days', 'Zeit von der Aussaat bis zum Erntebeginn.'],
    ['pre_cultivation', 'growth_duration_pre_cultivation_days', 'Zeit vom Pflanzdatum bis zum Erntebeginn.'],
  ] as const)('keeps one plain growth duration field for %s only', async (type, field, help) => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<TimingSection formData={{ cultivation_types: [type] }} errors={{}} onChange={onChange} t={t} />);

    expect(screen.getAllByLabelText(/Wachstumsdauer \(Tage\)$/, { selector: 'input' })).toHaveLength(1);
    fireEvent.change(screen.getByLabelText('Wachstumsdauer (Tage)'), { target: { value: '44' } });
    expect(onChange).toHaveBeenCalledWith(field, 44);
    await user.click(screen.getByRole('button', { name: 'Info zu Wachstumsdauer (Tage)' }));
    expect(await screen.findByRole('tooltip')).toHaveTextContent(help);
  });

  it('keeps the help for the propagation, growth and harvest durations inside their fields (#1342)', async () => {
    const user = userEvent.setup();
    render(<TimingSection formData={{ ...PRE_CULTIVATION }} errors={{}} onChange={vi.fn()} t={t} />);

    const assertions = [
      ['Anzuchtdauer (Tage)', 'Zeit vom Beginn der Anzucht bis zum Pflanzdatum.'],
      ['Wachstumsdauer (Tage)', 'Zeit vom Pflanzdatum bis zum Erntebeginn.'],
      ['Erntedauer (Tage)', 'Zeitraum vom Beginn bis zum Ende der Ernte.'],
    ] as const;

    for (const [label, explanation] of assertions) {
      const field = screen.getByLabelText(label);
      await user.hover(field);
      await user.click(field);
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

      const infoButton = screen.getByRole('button', { name: `Info zu ${label}` });
      // The button sits inside the field's outline, as its end adornment.
      expect(field.closest('.MuiInputBase-root')).toContainElement(infoButton);
      await user.click(infoButton);
      expect(await screen.findByRole('tooltip')).toHaveTextContent(explanation);
      expect(infoButton).toHaveAttribute('aria-expanded', 'true');
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
    }
    expect(screen.getAllByTestId('field-info-button')).toHaveLength(3);
  });

  it('opens the info tooltip from the keyboard', async () => {
    const user = userEvent.setup();
    render(<TimingSection formData={{ ...PRE_CULTIVATION }} errors={{}} onChange={vi.fn()} t={t} />);

    const infoButton = screen.getByRole('button', { name: 'Info zu Wachstumsdauer (Tage)' });
    infoButton.focus();
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Zeit vom Pflanzdatum bis zum Erntebeginn.');
    await user.tab();
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
  });

  it('keeps the info button active on the disabled propagation field and explains direct sowing', async () => {
    const user = userEvent.setup();
    render(
      <TimingSection
        formData={{ cultivation_type: 'direct_sowing', cultivation_types: ['direct_sowing'], propagation_duration_days: 28 }}
        errors={{}}
        onChange={vi.fn()}
        t={t}
      />,
    );

    const propagation = screen.getByLabelText('Anzuchtdauer (Tage)');
    expect(propagation).toBeDisabled();
    expect(propagation).toHaveValue(28);
    expect(screen.queryByText('form.propagationDurationDaysTooLong')).not.toBeInTheDocument();
    const infoButton = screen.getByRole('button', { name: 'Info zu Anzuchtdauer (Tage)' });
    expect(infoButton).toBeEnabled();
    await user.click(infoButton);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Bei Direktsaat ist keine Anzuchtdauer erforderlich.');
  });

  it.each([null, undefined])('does not call the propagation too long while the growth duration is not set (%s)', (growth) => {
    render(
      <TimingSection
        formData={{ ...PRE_CULTIVATION, growth_duration_pre_cultivation_days: growth, propagation_duration_days: 30 }}
        errors={{}}
        onChange={vi.fn()}
        t={t}
      />,
    );

    expect(screen.queryByText('form.propagationDurationDaysTooLong')).not.toBeInTheDocument();
  });

  it('uses fallback values and direct sowing behavior', () => {
    const onChange = vi.fn();

    const { rerender } = render(
      <TimingSection
        formData={{ ...PRE_CULTIVATION, growth_duration_pre_cultivation_days: 20, harvest_duration_days: 7, propagation_duration_days: 30 }}
        errors={{}}
        onChange={onChange}
        t={t}
      />
    );

    expect(screen.getByText('form.propagationDurationDaysTooLong')).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('form.growthDurationDaysPlaceholder'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Anzuchtdauer (Tage)'), { target: { value: '' } });

    expect(onChange).toHaveBeenCalledWith('growth_duration_pre_cultivation_days', null);
    expect(onChange).toHaveBeenCalledWith('propagation_duration_days', null);

    rerender(
      <TimingSection
        formData={{ cultivation_type: 'direct_sowing', cultivation_types: ['direct_sowing'] }}
        errors={{ propagation_duration_days: 'Fehler', harvest_duration_days: 'Erntefehler' }}
        onChange={onChange}
        t={t}
      />
    );

    const propagationField = screen.getByLabelText('Anzuchtdauer (Tage)');
    expect(propagationField).toBeDisabled();
    expect(screen.getByText('Fehler')).toBeInTheDocument();
    // The harvest duration keeps its validation in the timing section.
    expect(screen.getByLabelText('Erntedauer (Tage)')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Erntefehler')).toBeInTheDocument();
  });

  it('keeps propagation editable for crops supporting both cultivation types', () => {
    const onChange = vi.fn();

    render(<TimingSection formData={{
      cultivation_type: 'direct_sowing',
      cultivation_types: ['direct_sowing', 'pre_cultivation'],
      propagation_duration_days: 28,
    }} errors={{}} onChange={onChange} t={t} />);

    const propagation = screen.getByLabelText('Anzuchtdauer (Tage)');
    expect(propagation).toBeEnabled();
    expect(propagation).toHaveValue(28);
  });

  describe('variety override highlighting', () => {
    const highlightFor = (activeFields: Set<string>, color: string): GetVarietyFieldHighlightSx => (fields) => {
      const fieldList = Array.isArray(fields) ? fields : [fields];
      return fieldList.some((field) => activeFields.has(field)) ? { backgroundColor: color } : undefined;
    };

    it('highlights only overridden fields, the moved harvest duration included', () => {
      render(
        <TimingSection
          formData={{ ...PRE_CULTIVATION, growth_duration_pre_cultivation_days: 30, harvest_duration_days: 14, propagation_duration_days: 7 }}
          errors={{}}
          onChange={vi.fn()}
          t={t}
          getFieldHighlightSx={highlightFor(new Set(['growth_duration_pre_cultivation_days', 'harvest_duration_days']), 'rgb(1, 2, 3)')}
        />
      );

      const formControl = (label: string) => screen.getByLabelText(label).closest('.MuiFormControl-root');
      expect(formControl('Wachstumsdauer (Tage)')).toHaveStyle({ backgroundColor: 'rgb(1, 2, 3)' });
      expect(formControl('Erntedauer (Tage)')).toHaveStyle({ backgroundColor: 'rgb(1, 2, 3)' });
      expect(formControl('Anzuchtdauer (Tage)')).not.toHaveStyle({ backgroundColor: 'rgb(1, 2, 3)' });
    });

    it('keeps the highlight on a disabled field (direct sowing propagation)', () => {
      render(
        <TimingSection
          formData={{ cultivation_type: 'direct_sowing', cultivation_types: ['direct_sowing'] }}
          errors={{}}
          onChange={vi.fn()}
          t={t}
          getFieldHighlightSx={highlightFor(new Set(['propagation_duration_days']), 'rgb(9, 9, 9)')}
        />
      );

      const propagationField = screen.getByLabelText('Anzuchtdauer (Tage)');
      expect(propagationField).toBeDisabled();
      expect(propagationField.closest('.MuiFormControl-root')).toHaveStyle({ backgroundColor: 'rgb(9, 9, 9)' });
    });
  });

  it('keeps the library pin on harvest duration beside its info button', () => {
    render(
      <TimingSection
        formData={{ ...PRE_CULTIVATION, harvest_duration_days: 14 }}
        errors={{}}
        onChange={vi.fn()}
        t={t}
        getFieldPinProps={(field) => (field === 'harvest_duration_days'
          ? { pinned: true, fieldSx: {}, endAdornment: <button type="button">pin</button>, button: <button type="button">pin</button> }
          : null)}
      />
    );

    const fieldRoot = screen.getByLabelText('Erntedauer (Tage)').closest('.MuiInputBase-root');
    const pinButton = screen.getByRole('button', { name: 'pin' });
    expect(fieldRoot).toContainElement(pinButton);
    expect(fieldRoot).toContainElement(screen.getByRole('button', { name: 'Info zu Erntedauer (Tage)' }));
  });

  it('keeps pins on standing time, annual window and first-harvest delay with info icons only on propagation and standing time', () => {
    const standingPin = <button type="button">Standing pin</button>;
    const windowPin = <button type="button">Window pin</button>;
    const delayPin = <button type="button">Delay pin</button>;
    render(
      <TimingSection
        formData={{ standing_time_years: 10, annual_harvest_window: '11-15/02-29', first_harvest_delay_years: 0 }}
        errors={{}}
        onChange={vi.fn()}
        t={t}
        isPerennial
        getFieldPinProps={(field) => {
          const button = field === 'standing_time_years' ? standingPin
            : field === 'annual_harvest_window' ? windowPin
              : field === 'first_harvest_delay_years' ? delayPin : null;
          return button ? { pinned: true, fieldSx: {}, endAdornment: button, button } : null;
        }}
      />,
    );

    const standing = screen.getByRole('spinbutton', { name: 'Standzeit (Jahre)' });
    const start = screen.getByRole('textbox', { name: 'annualHarvest.start' });
    const delay = screen.getByRole('spinbutton', { name: 'annualHarvest.delay' });
    expect(standing.closest('.MuiInputBase-root')).toContainElement(screen.getByRole('button', { name: 'Standing pin' }));
    expect(start.closest('.MuiInputBase-root')).toContainElement(screen.getByRole('button', { name: 'Window pin' }));
    expect(delay.closest('.MuiInputBase-root')).toContainElement(screen.getByRole('button', { name: 'Delay pin' }));
    expect(screen.queryAllByTestId('field-info-button')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Info zu Anzuchtdauer (Tage)' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Info zu Standzeit (Jahre)' })).toBeEnabled();
    const annualGroup = screen.getByRole('group', { name: 'Jährliches Erntefenster' });
    expect(within(annualGroup).getByRole('textbox', { name: 'annualHarvest.start' })).toBeVisible();
    expect(within(annualGroup).getByRole('textbox', { name: 'annualHarvest.end' })).toBeVisible();
    expect(within(annualGroup).getByText('Jährliches Erntefenster').tagName).toBe('H6');
    expect(within(annualGroup).getByText('Jährliches Erntefenster')).toHaveClass('MuiTypography-subtitle2');
  });

  it('implements ARIA tabs above the fields with viewing separate from setting the default (#2797)', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <TimingSection
        formData={{ ...PRE_CULTIVATION, planning_type: '' }}
        errors={{}}
        onChange={onChange}
        t={t}
        harvestWindowsSection={<div data-testid="harvest-windows-slot">Ernte</div>}
      />,
    );

    const propagation = screen.getByLabelText('Anzuchtdauer (Tage)');
    const tablist = screen.getByRole('tablist', { name: 'Planungsart' });
    expect(propagation.compareDocumentPosition(tablist) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const singleTab = screen.getByRole('tab', { name: 'Satzkultur Standard' });
    const perennialTab = screen.getByRole('tab', { name: 'Dauerkultur' });
    expect(singleTab).toHaveAttribute('aria-selected', 'true');
    expect(perennialTab).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('tabpanel', { name: 'Satzkultur Standard' })).toContainElement(screen.getByTestId('harvest-windows-slot'));
    expect(screen.getByText('Ein Anbauzyklus, danach wird das Beet frei.')).toBeVisible();
    expect(screen.getByText('Standard für neue Anbaupläne')).toBeVisible();

    // Arrow key navigation switches the viewed tab without changing planning_type.
    singleTab.focus();
    await user.keyboard('{ArrowRight}');
    expect(perennialTab).toHaveFocus();
    expect(perennialTab).toHaveAttribute('aria-selected', 'true');
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText('Bleibt mehrere Jahre auf dem Beet.')).toBeVisible();
    expect(screen.getByRole('spinbutton', { name: 'Standzeit (Jahre)' })).toBeVisible();
    expect(screen.queryByTestId('harvest-windows-slot')).not.toBeInTheDocument();

    // Only the explicit button changes planning_type.
    const useDefault = screen.getByRole('button', { name: 'Als Standard verwenden' });
    expect(useDefault).toHaveAttribute('type', 'button');
    await user.click(useDefault);
    expect(onChange).toHaveBeenCalledWith('planning_type', 'perennial');
  });

  it('hides tabs and renders only single-cycle fields when showPlanningTypeTabs is false (#2797)', () => {
    render(
      <TimingSection
        formData={{ ...PRE_CULTIVATION, life_cycle: 'annual' }}
        errors={{}}
        onChange={vi.fn()}
        t={t}
        showPlanningTypeTabs={false}
        harvestWindowsSection={<div data-testid="harvest-windows-slot">Ernte</div>}
      />,
    );

    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Wachstumsdauer (Tage)')).toBeVisible();
    expect(screen.getByLabelText('Erntedauer (Tage)')).toBeVisible();
    expect(screen.getByTestId('harvest-windows-slot')).toBeVisible();
    expect(screen.queryByRole('spinbutton', { name: 'Standzeit (Jahre)' })).not.toBeInTheDocument();
  });
});
