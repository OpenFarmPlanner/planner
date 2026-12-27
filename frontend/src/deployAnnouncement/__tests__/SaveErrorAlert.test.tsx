import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supplierAPI } from '../../api/api';
import { SupplierFormDialog } from '../../components/suppliers/SupplierFormDialog';
import {
  noteMaintenanceRefusal,
  publishDeployStatus,
  resetDeployStatusStore,
} from '../deployStatusStore';

function writeLockedError() {
  return new AxiosError(
    'Service Unavailable',
    '503',
    { method: 'post', headers: {} as never },
    undefined,
    {
      config: { method: 'post', headers: {} as never },
      status: 503,
      statusText: 'Service Unavailable',
      headers: {},
      data: { code: 'write_locked', detail: 'Locked', retry_after: 60 },
    },
  );
}

beforeEach(() => {
  resetDeployStatusStore();
});
afterEach(() => {
  vi.restoreAllMocks();
  resetDeployStatusStore();
});

describe('SaveErrorAlert recovery in dialogs', () => {
  it('switches a refused save to "Du kannst jetzt speichern." once the lock ends without replaying the save', async () => {
    const user = userEvent.setup();
    const createSpy = vi.spyOn(supplierAPI, 'create').mockImplementationOnce(async () => {
      noteMaintenanceRefusal();
      throw writeLockedError();
    });

    render(
      <SupplierFormDialog
        open
        title="Lieferant anlegen"
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    const nameInput = screen.getByRole('textbox', { name: /Name/i });
    await user.type(nameInput, 'Hof Sonnenschein');
    const saveButton = screen.getByRole('button', { name: /Speichern/i });
    await user.click(saveButton);

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'OpenFarmPlanner wird gerade aktualisiert. Du kannst gleich wieder speichern.',
      );
    });
    expect(screen.getByRole('alert')).toHaveClass('MuiAlert-colorError');
    expect(nameInput).toHaveValue('Hof Sonnenschein');
    expect(saveButton).toBeEnabled();
    expect(createSpy).toHaveBeenCalledTimes(1);

    // Backend unlocks writes.
    act(() => {
      publishDeployStatus({ phase: 'updated', maintenanceLocked: false });
    });

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Du kannst jetzt speichern.');
    expect(alert).toHaveClass('MuiAlert-colorInfo');
    expect(nameInput).toHaveValue('Hof Sonnenschein');
    expect(saveButton).toBeEnabled();
    // Never sends a save automatically.
    expect(createSpy).toHaveBeenCalledTimes(1);
  });
});
