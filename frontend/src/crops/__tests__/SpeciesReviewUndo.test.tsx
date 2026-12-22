import { act, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../i18n';
import { SpeciesReviewUndoConfirmDialog } from '../speciesReview/SpeciesReviewUndoConfirmDialog';
import { useSpeciesReviewUndo } from '../speciesReview/useSpeciesReviewUndo';

const api = vi.hoisted(() => ({ revertBatch: vi.fn() }));
vi.mock('../../api/api', () => ({ cropAPI: api }));

const warning = { code: 'inherited_values', object_type: 'crop', object_id: 7, object_display_name: 'Salat (Neu)' };
const target = { projectId: 3, batchId: 40, count: 2 };
const unconfirmed = {
  isAxiosError: true,
  response: { status: 409, data: { code: 'crop_import_undo_unconfirmed', warnings: [warning] } },
};

function setup() {
  const loadCrops = vi.fn().mockResolvedValue(true);
  const showSnackbar = vi.fn();
  const view = renderHook(() => useSpeciesReviewUndo({ activeProjectId: 3, loadCrops, showSnackbar }));
  act(() => { view.result.current.setSpeciesReviewUndo(target); });
  return { loadCrops, showSnackbar, ...view };
}

beforeEach(async () => {
  vi.clearAllMocks();
  window.localStorage.setItem('activeProjectId', '3');
  await i18n.changeLanguage('de');
});

describe('useSpeciesReviewUndo', () => {
  it('undoes the review right away when nothing needs confirming', async () => {
    api.revertBatch.mockResolvedValue({ data: {} });
    const { result, loadCrops, showSnackbar } = setup();

    await act(async () => { await result.current.undoSpeciesReview(); });

    expect(api.revertBatch).toHaveBeenCalledWith(40, []);
    expect(loadCrops).toHaveBeenCalledWith(undefined, 3);
    expect(showSnackbar).toHaveBeenCalledWith('Kulturart-Prüfung rückgängig gemacht', 'success');
    expect(result.current.speciesReviewUndo).toBeNull();
    expect(result.current.confirmation).toBeNull();
  });

  it('asks to confirm the varieties the server names and resends them', async () => {
    api.revertBatch.mockRejectedValueOnce(unconfirmed).mockResolvedValueOnce({ data: {} });
    const { result, showSnackbar } = setup();

    await act(async () => { await result.current.undoSpeciesReview(); });

    expect(result.current.confirmation).toEqual({ target, warnings: [warning] });
    expect(showSnackbar).not.toHaveBeenCalled();
    // The undo snackbar can close meanwhile; the dialog keeps its own target.
    act(() => { result.current.setSpeciesReviewUndo(null); });

    await act(async () => { await result.current.confirmUndo(); });

    expect(api.revertBatch).toHaveBeenLastCalledWith(40, [7]);
    expect(result.current.confirmation).toBeNull();
    expect(showSnackbar).toHaveBeenCalledWith('Kulturart-Prüfung rückgängig gemacht', 'success');
  });

  it('reports any other refusal as before', async () => {
    api.revertBatch.mockRejectedValue({ isAxiosError: true, response: { status: 409, data: { code: 'crop_import_undo_conflict' } } });
    const { result, showSnackbar } = setup();

    await act(async () => { await result.current.undoSpeciesReview(); });

    expect(result.current.confirmation).toBeNull();
    expect(showSnackbar).toHaveBeenCalledWith('Die Prüfung konnte nicht rückgängig gemacht werden.', 'error');
  });

  it('drops the confirmation when cancelled', async () => {
    api.revertBatch.mockRejectedValue(unconfirmed);
    const { result } = setup();
    await act(async () => { await result.current.undoSpeciesReview(); });

    act(() => { result.current.cancelConfirmation(); });

    expect(result.current.confirmation).toBeNull();
    expect(api.revertBatch).toHaveBeenCalledOnce();
  });
});

describe('SpeciesReviewUndoConfirmDialog', () => {
  it('names the varieties and confirms the undo', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(
      <I18nextProvider i18n={i18n}>
        <SpeciesReviewUndoConfirmDialog
          confirmation={{ target, warnings: [warning] }} busy={false} onConfirm={onConfirm} onCancel={vi.fn()}
        />
      </I18nextProvider>,
    );

    expect(screen.getByRole('heading', { name: 'Kulturart-Prüfung rückgängig machen' })).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent(/erben von einer Kultur/);
    expect(screen.getByText('Salat (Neu)')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Kulturart-Prüfung rückgängig machen' }));
    expect(onConfirm).toHaveBeenCalledOnce();
  });
});
