import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { RotationCheckResponse, RotationFinding } from '../api/types';
import { RotationCheckPanel } from '../components/planting-plans/rotation/RotationCheckPanel';

const { rotationCheckMock, siteCheckMock } = vi.hoisted(() => ({ rotationCheckMock: vi.fn(), siteCheckMock: vi.fn() }));
vi.mock('../api/api', () => ({
  plantingPlanAPI: { rotationCheck: rotationCheckMock, siteSuitabilityCheck: siteCheckMock },
}));

const conflictFinding: RotationFinding = {
  kind: 'family_conflict',
  crop_label: 'Brokkoli',
  family_key: 'Brassicaceae',
  family_name: 'Kreuzblütler',
  previous_plan_id: 7,
  previous_crop_label: 'Grünkohl',
  previous_family_name: 'Kreuzblütler',
  year: 2025,
  break_years: 4,
  earliest_year: 2030,
  break_source: 'family_default',
  settings_crop_id: 12,
  settings_crop_label: 'Brokkoli',
};

const respond = (data: Partial<RotationCheckResponse>): void => {
  rotationCheckMock.mockResolvedValue({
    data: { status: 'ok', findings: [], bed_history: [], ...data },
  });
};

const input = { cropId: 12, bedId: 3, plantingDate: '2026-04-01', planId: null };

const renderPanel = (props: Partial<Parameters<typeof RotationCheckPanel>[0]> = {}) => render(
  <MemoryRouter>
    <RotationCheckPanel input={input} bedLabel="Beet 3" cultureLabel="Brokkoli" {...props} />
  </MemoryRouter>,
);

describe('RotationCheckPanel', () => {
  beforeEach(() => {
    rotationCheckMock.mockReset();
    siteCheckMock.mockReset();
  });

  it('renders nothing without a crop and bed', () => {
    renderPanel({ input: { ...input, bedId: null } });

    expect(rotationCheckMock).not.toHaveBeenCalled();
    expect(siteCheckMock).not.toHaveBeenCalled();
    expect(screen.queryByText('Fruchtfolge wird geprüft …')).not.toBeInTheDocument();
  });

  it('shows site hints while a plan has no planting date', async () => {
    siteCheckMock.mockResolvedValue({ data: { site_suitability_findings: [{
      code: 'light_mismatch', crop_light: ['full_sun'],
      light: { value: 'shade', source: 'bed', source_id: 3, source_name: 'Beet 3' },
    }] } });
    renderPanel({ input: { ...input, plantingDate: null } });

    expect(await screen.findByTestId('site-suitability-hints')).toHaveTextContent(/Sonnig.*Schattig/);
    expect(siteCheckMock).toHaveBeenCalledWith({ crop_id: 12, bed_id: 3 });
    expect(rotationCheckMock).not.toHaveBeenCalled();
  });

  it('explains light and water mismatches with inherited sources and no acceptance requirement', async () => {
    respond({ site_suitability_findings: [
      {
        code: 'light_mismatch', crop_light: ['full_sun', 'partial_shade'],
        light: { value: 'shade', source: 'location', source_id: 1, source_name: 'Nordhang' },
      },
      {
        code: 'water_mismatch', crop_water: 'high',
        soil_moisture: { value: 'dry', source: 'field', source_id: 2, source_name: 'Westparzelle' },
        irrigation: { value: 'unavailable', source: 'bed', source_id: 3, source_name: 'Beet 3' },
      },
    ] });
    renderPanel();
    const hint = await screen.findByTestId('site-suitability-hints');
    expect(hint).toHaveTextContent(/Sonnig, Halbschattig.*Nordhang/);
    expect(hint).toHaveTextContent(/hohen Wasserbedarf.*Westparzelle.*Nicht verfügbar/i);
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(siteCheckMock).not.toHaveBeenCalled();
  });

  it('explains a conflict from the family default and offers acceptance', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    respond({
      status: 'conflict',
      findings: [conflictFinding],
      bed_history: [{ plan_id: 7, crop_label: 'Grünkohl', family_name: 'Kreuzblütler', first_year: 2025, last_year: 2025 }],
    });

    renderPanel({ acceptance: { accepted: false, persisted: null, onChange } });

    expect(await screen.findByText('Fruchtfolge: Kreuzblütler zu früh auf diesem Beet')).toBeInTheDocument();
    expect(screen.getByText(
      'Auf Beet 3 stand 2025 Grünkohl (Kreuzblütler). Für Kreuzblütler sind standardmäßig 4 Jahre Anbaupause hinterlegt, also frühestens wieder 2030.',
      { exact: false },
    )).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Anbaupause bei Brokkoli festlegen' })).toHaveAttribute(
      'href',
      '/app/crops?cropId=12&action=edit&focus=rotation_break_years',
    );
    expect(screen.getByText(
      'Gespeichert werden kann trotzdem. Akzeptierte Konflikte bleiben in der Tabelle als solche markiert.',
    )).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Belegung von Beet 3 ansehen' }));
    expect(screen.getByText('2025: Grünkohl (Kreuzblütler)')).toBeInTheDocument();

    await user.click(screen.getByLabelText('Bewusst so planen (Konflikt akzeptieren)'));
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('names the culture when the break is its own', async () => {
    respond({ status: 'conflict', findings: [{ ...conflictFinding, break_source: 'crop', break_years: 1, earliest_year: 2027 }] });

    renderPanel();

    expect(await screen.findByText(
      'Bei Brokkoli ist 1 Jahr Anbaupause hinterlegt, also frühestens wieder 2027.',
      { exact: false },
    )).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Anbaupause bei Brokkoli ändern' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Bewusst so planen (Konflikt akzeptieren)')).not.toBeInTheDocument();
  });

  it('shows a stored acceptance with who and when, and lets it be withdrawn', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    respond({ status: 'conflict', findings: [conflictFinding] });

    renderPanel({
      acceptance: {
        accepted: true,
        persisted: { userLabel: 'Alex', acceptedAt: '2026-03-02T10:00:00Z' },
        onChange,
      },
    });

    expect(await screen.findByText('Kreuzblütler zu früh, bewusst akzeptiert')).toBeInTheDocument();
    expect(screen.getByText(/Grünkohl 2025 auf diesem Beet\. Akzeptiert von Alex am/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Akzeptieren zurücknehmen' }));
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it('shows the nutrient hint', async () => {
    respond({
      status: 'hint',
      findings: [{ ...conflictFinding, kind: 'nutrient_hint', previous_crop_label: 'Tomate', year: 2025 }],
    });

    renderPanel();

    expect(await screen.findByText('Starkzehrer nach Starkzehrer')).toBeInTheDocument();
    expect(screen.getByText(
      '2025 stand hier Tomate. Plane ausreichend Kompost oder eine Gründüngung dazwischen ein.',
      { exact: false },
    )).toBeInTheDocument();
  });

  it('keeps "not checkable" apart from "fits"', async () => {
    respond({ status: 'info', findings: [{ ...conflictFinding, kind: 'no_family', family_name: null }] });

    renderPanel();

    expect(await screen.findByText('Fruchtfolge nicht prüfbar')).toBeInTheDocument();
    expect(screen.getByText(
      'Bei Brokkoli ist keine Pflanzenfamilie hinterlegt. Ohne Familie können wir keine Anbaupause prüfen.',
      { exact: false },
    )).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Familie bei Brokkoli ergänzen' })).toBeInTheDocument();
  });

  it('lists every missing value, including earlier cultures without a family', async () => {
    respond({
      status: 'info',
      findings: [
        { ...conflictFinding, kind: 'no_break', break_years: null, break_source: null },
        {
          ...conflictFinding,
          kind: 'previous_no_family',
          crop_label: null,
          family_key: null,
          family_name: null,
          previous_crop_label: 'Rhabarber',
          settings_crop_id: 31,
          settings_crop_label: 'Rhabarber',
        },
      ],
    });

    renderPanel();

    expect(await screen.findByText('Fruchtfolge nicht prüfbar')).toBeInTheDocument();
    expect(screen.getByText('Für die Vorkultur Rhabarber (2025) ist keine Pflanzenfamilie hinterlegt.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Familie bei Rhabarber ergänzen' })).toHaveAttribute(
      'href',
      '/app/crops?cropId=31&action=edit&focus=crop_family',
    );
    expect(screen.getByRole('link', { name: /Brokkoli/ })).toBeInTheDocument();
  });

  it('shows a one-line success note when the rotation fits', async () => {
    respond({
      status: 'ok',
      findings: [{ ...conflictFinding, kind: 'ok', year: 2020, previous_crop_label: 'Karotte' }],
    });

    renderPanel();

    expect(await screen.findByText('Fruchtfolge passt: letzte Kreuzblütler 2020, Vorkultur Karotte.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('treats a bed without earlier plans as fitting', async () => {
    respond({ status: 'ok', findings: [{ ...conflictFinding, kind: 'no_history', year: null }] });

    renderPanel();

    expect(await screen.findByText('Fruchtfolge passt: auf diesem Beet sind keine früheren Anbaupläne erfasst.')).toBeInTheDocument();
    expect(screen.queryByTestId('rotation-check-info')).not.toBeInTheDocument();
  });

  it('gives no reason when the only plans on the bed grow at the same time', async () => {
    respond({
      status: 'ok',
      findings: [{ ...conflictFinding, kind: 'no_history', year: null, has_concurrent_plans: true }],
    });

    renderPanel();

    expect(await screen.findByText('Fruchtfolge passt.')).toBeInTheDocument();
  });

  it('warns about bad neighbours on the bed next to the rotation result and notes good ones', async () => {
    respond({
      status: 'ok',
      findings: [{ ...conflictFinding, kind: 'ok' }],
      companion_findings: [
        {
          kind: 'bad', reason: 'shared_pests_diseases', note: 'Krautfäule', other_plan_id: 8,
          other_crop_id: 4, other_crop_label: 'Kartoffel', other_start: '2026-04-01', other_end: '2026-07-31',
          via_family_key: null,
        },
        {
          kind: 'good', reason: 'pest_control', note: '', other_plan_id: 9,
          other_crop_id: 5, other_crop_label: 'Basilikum', other_start: '2026-05-01', other_end: '2026-09-30',
          via_family_key: null,
        },
      ],
    });

    renderPanel();

    const bad = await screen.findByTestId('companion-check-bad');
    expect(bad).toHaveTextContent('Schlechte Nachbarn auf diesem Beet');
    expect(bad).toHaveTextContent('Kartoffel (1.4.2026 bis 31.7.2026) – Gleiche Schädlinge oder Krankheiten: Krautfäule');
    expect(screen.getByTestId('companion-check-good')).toHaveTextContent('Gute Nachbarn auf diesem Beet: Basilikum');
    expect(screen.getByTestId('rotation-check-ok')).toBeInTheDocument();
  });
});
