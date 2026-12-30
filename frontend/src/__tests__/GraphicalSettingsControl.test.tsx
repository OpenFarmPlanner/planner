import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Location } from '../api/types';
import { GraphicalSettingsControl } from '../pages/GraphicalSettingsControl';
import { UsCustomaryProject } from './helpers/unitSystem';

const baseLocation: Location = {
  id: 7,
  name: 'Hofgarten',
  bed_path_spacing_cm: 30,
  parcel_path_spacing_cm: 75,
  snap_to_path_spacing: true,
};

function openSettingsDialog(onSave = vi.fn().mockResolvedValue(undefined)) {
  render(<GraphicalSettingsControl location={baseLocation} onSave={onSave} compact={false} />);
  fireEvent.click(screen.getByRole('button', { name: 'Grafikeinstellungen' }));
  const dialog = screen.getByRole('dialog', { name: 'Grafikeinstellungen' });
  return {
    onSave,
    dialog,
    bed: within(dialog).getByRole('textbox', { name: 'Zwischen Beeten (cm)' }),
    parcel: within(dialog).getByRole('textbox', { name: 'Zwischen Parzellen (cm)' }),
    apply: within(dialog).getByRole('button', { name: 'Übernehmen' }),
  };
}

describe('GraphicalSettingsControl (#2711)', () => {
  it('opens cleanly with Apply enabled and noValidate on the form', () => {
    const { dialog, bed, parcel, apply } = openSettingsDialog();
    const form = dialog.querySelector('form');

    expect(form).toHaveAttribute('novalidate');
    expect(bed).toHaveAttribute('aria-invalid', 'false');
    expect(parcel).toHaveAttribute('aria-invalid', 'false');
    expect(apply).toBeEnabled();
  });

  it('keeps Apply enabled on invalid spacing, shows all errors, focuses first invalid field, and sends no request', () => {
    const { dialog, bed, parcel, apply, onSave } = openSettingsDialog();

    fireEvent.change(bed, { target: { value: '-1' } });
    fireEvent.change(parcel, { target: { value: 'abc' } });

    expect(apply).toBeEnabled();
    fireEvent.click(apply);

    expect(onSave).not.toHaveBeenCalled();
    expect(bed).toHaveValue('-1');
    expect(parcel).toHaveValue('abc');
    expect(bed).toHaveAttribute('aria-invalid', 'true');
    expect(parcel).toHaveAttribute('aria-invalid', 'true');
    expect(within(dialog).getAllByText('Gib eine Zahl größer oder gleich 0 ein.')).toHaveLength(2);
    expect(bed).toHaveFocus();
  });

  it('focuses the parcel spacing field when only parcel spacing is invalid and clears errors on fix', async () => {
    const { dialog, bed, parcel, apply, onSave } = openSettingsDialog();

    fireEvent.change(parcel, { target: { value: '' } });
    expect(apply).toBeEnabled();
    fireEvent.click(apply);

    expect(onSave).not.toHaveBeenCalled();
    expect(bed).toHaveAttribute('aria-invalid', 'false');
    expect(parcel).toHaveAttribute('aria-invalid', 'true');
    expect(parcel).toHaveFocus();

    fireEvent.change(parcel, { target: { value: '82,5' } });
    expect(parcel).toHaveAttribute('aria-invalid', 'false');
    expect(within(dialog).queryByText('Gib eine Zahl größer oder gleich 0 ein.')).not.toBeInTheDocument();

    fireEvent.click(apply);
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(7, {
      bed_path_spacing_cm: 30,
      parcel_path_spacing_cm: 82.5,
      snap_to_path_spacing: true,
    }));
  });

  it('prevents double submission while saving', async () => {
    let resolveSave!: () => void;
    const onSave = vi.fn(() => new Promise<void>(resolve => { resolveSave = resolve; }));
    const { dialog, apply } = openSettingsDialog(onSave);
    const form = dialog.querySelector('form')!;

    fireEvent.submit(form);
    fireEvent.submit(form);

    expect(onSave).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(apply).toBeDisabled());

    resolveSave();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Grafikeinstellungen' })).not.toBeInTheDocument());
  });

  it.each([
    [
      'offline',
      Object.assign(new Error('Network Error'), { isAxiosError: true, code: 'ERR_NETWORK' }),
      'Die Abstände konnten nicht gespeichert werden.',
      'Keine Verbindung zum Server.',
    ],
    [
      'timeout',
      Object.assign(new Error('timeout of 60000ms exceeded'), { isAxiosError: true, code: 'ECONNABORTED' }),
      'Das Speichern der Abstände wurde nicht bestätigt.',
      'Die Antwort hat zu lange gedauert.',
    ],
    [
      'server error',
      Object.assign(new Error('Server Error'), {
        isAxiosError: true,
        response: { status: 500, data: { detail: 'Internal traceback 500' } },
      }),
      'Die Abstände konnten nicht gespeichert werden.',
      'Auf dem Server ist ein Fehler aufgetreten.',
    ],
    [
      'missing permission',
      Object.assign(new Error('Forbidden'), {
        isAxiosError: true,
        response: { status: 403, data: { detail: 'Permission denied' } },
      }),
      'Die Abstände konnten nicht gespeichert werden.',
      'Dir fehlt die Berechtigung dafür.',
    ],
    [
      'deleted location',
      Object.assign(new Error('Not Found'), {
        isAxiosError: true,
        response: { status: 404, data: { detail: 'No Location matches.' } },
      }),
      'Die Abstände konnten nicht gespeichert werden.',
      'Der Eintrag existiert nicht mehr.',
    ],
    [
      'expired session',
      Object.assign(new Error('Unauthorized'), {
        isAxiosError: true,
        response: { status: 401, data: { detail: 'Not authenticated' } },
      }),
      'Die Abstände konnten nicht gespeichert werden.',
      'Deine Sitzung ist abgelaufen.',
    ],
    [
      'maintenance',
      Object.assign(new Error('Maintenance'), {
        isAxiosError: true,
        config: { method: 'patch' },
        response: { status: 503, data: { code: 'write_locked', detail: 'Updating' } },
      }),
      'Die Abstände konnten nicht gespeichert werden.',
      'OpenFarmPlanner wird gerade aktualisiert.',
    ],
  ])('explains %s when saving spacing fails without exposing raw server details (#2777)', async (_label, failure, headline, detail) => {
    const onSave = vi.fn().mockRejectedValueOnce(failure);
    const { dialog, apply } = openSettingsDialog(onSave);

    fireEvent.click(apply);

    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(headline);
    expect(alert).toHaveTextContent(detail);
    expect(alert.textContent).not.toMatch(/500|403|404|401|503|traceback|Permission denied|No Location/);
  });
});

describe('path spacing in a US project (#3231)', () => {
  it('shows inches, saves inches exactly and keeps an untouched spacing', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<GraphicalSettingsControl location={baseLocation} onSave={onSave} compact={false} />, { wrapper: UsCustomaryProject });
    fireEvent.click(screen.getByRole('button', { name: 'Grafikeinstellungen' }));
    const dialog = screen.getByRole('dialog', { name: 'Grafikeinstellungen' });
    const bed = within(dialog).getByRole('textbox', { name: 'Zwischen Beeten (in)' });
    expect(within(dialog).getByRole('textbox', { name: 'Zwischen Parzellen (in)' })).toHaveValue('29,53');
    fireEvent.change(bed, { target: { value: '18' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Übernehmen' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(7, {
      bed_path_spacing_cm: 45.72, parcel_path_spacing_cm: 75, snap_to_path_spacing: true,
    }));
  });
});
