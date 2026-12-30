import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AreaRemovalPreview,
  GeometryChangePreview,
  GeometryPreviewRequired,
} from '../api/types';
import { AreaRemovalDialog } from '../components/hierarchy/geometryChange/AreaRemovalDialog';
import { GeometryChangeDialog } from '../components/hierarchy/geometryChange/GeometryChangeDialog';
import { UsCustomaryProject } from './helpers/unitSystem';
import i18n, { loadLanguages } from '../i18n/config';

const {
  geometryPreviewMock,
  geometryConfirmMock,
  removalPreviewMock,
  removalConfirmMock,
} = vi.hoisted(() => ({
  geometryPreviewMock: vi.fn(),
  geometryConfirmMock: vi.fn(),
  removalPreviewMock: vi.fn(),
  removalConfirmMock: vi.fn(),
}));

vi.mock('../api/api', () => ({
  growingAreaGeometryAPI: {
    preview: geometryPreviewMock,
    confirm: geometryConfirmMock,
  },
  growingAreaRemovalAPI: {
    preview: removalPreviewMock,
    confirm: removalConfirmMock,
  },
}));

const axiosResponseError = (status: number, data: Record<string, unknown>, method = 'post') => new AxiosError(
  `HTTP ${status}`,
  status >= 500 ? 'ERR_BAD_RESPONSE' : 'ERR_BAD_REQUEST',
  { method } as never,
  undefined,
  { status, statusText: '', headers: {}, config: { headers: new AxiosHeaders(), method } as never, data },
);

const geometryRequest: GeometryPreviewRequired = {
  kind: 'bed',
  id: 10,
  name: 'Beet 1',
  season: 1,
  version_id: 5,
  revision: 1,
  measurement_action: 'correction',
  previous: { length_m: 5, width_m: 1, area_sqm: 5, measurement_basis: 'dimensions', parent_id: 2 },
  proposed: { length_m: 6, width_m: 1, area_sqm: 6, measurement_basis: 'dimensions', parent_id: 2 },
};

const geometryPreview: GeometryChangePreview = {
  can_confirm: true,
  token: 'signed-token',
  action: 'correction',
  effective_from: '2026-01-01',
  interval_end: null,
  target_version: { id: 5, revision: 1, origin: 'measurement' },
  previous: geometryRequest.previous,
  proposed: geometryRequest.proposed,
  conflicts: [],
  warnings: [],
  affected_plans: { count: 0, results: [] },
} as unknown as GeometryChangePreview;

const removalPreview: AreaRemovalPreview = {
  kind: 'bed',
  season: 1,
  season_label: '2026',
  can_confirm: true,
  token: 'remove-token',
  conflicts: [],
  suggested_season: null,
  targets: [{
    id: 10,
    name: 'Beet 1',
    outcome: 'delete',
    descendants: {},
    effective_from: null,
    suggested_season: null,
    conflicts: [],
  }],
};

describe('GeometryChangeDialog and AreaRemovalDialog save error explanations (#2777)', () => {
  beforeAll(async () => {
    await loadLanguages(['de']);
    await i18n.changeLanguage('de');
  });

  beforeEach(() => {
    geometryPreviewMock.mockReset();
    geometryConfirmMock.mockReset();
    removalPreviewMock.mockReset();
    removalConfirmMock.mockReset();
  });

  it('uses unconfirmed headline on commit timeout and keeps Confirm enabled for retry', async () => {
    geometryPreviewMock.mockResolvedValueOnce({ data: geometryPreview });
    geometryConfirmMock.mockRejectedValueOnce(new AxiosError('timeout of 10000ms exceeded', 'ECONNABORTED'));

    render(<GeometryChangeDialog request={geometryRequest} onDone={vi.fn()} />);
    const confirm = await screen.findByRole('button', { name: 'Maße speichern' });
    await waitFor(() => expect(confirm).toBeEnabled());

    fireEvent.click(confirm);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Das Speichern der Abmessungen wurde nicht bestätigt.');
    expect(alert).toHaveTextContent('Die Antwort hat zu lange gedauert.');
    expect(confirm).toBeEnabled();
  });

  it('names old and new dimensions in the units of the project (#3231)', async () => {
    geometryPreviewMock.mockResolvedValue({ data: geometryPreview });
    const metric = render(<GeometryChangeDialog request={geometryRequest} onDone={vi.fn()} />);
    expect(await screen.findByText(/5 × 1 m .*5 m²/)).toBeInTheDocument();
    metric.unmount();

    render(<UsCustomaryProject><GeometryChangeDialog request={geometryRequest} onDone={vi.fn()} /></UsCustomaryProject>);
    expect(await screen.findByText(/16,4 × 3,28 ft .*53,82 ft²/)).toBeInTheDocument();
  });

  it('explains missing permission (403) on commit and disables Confirm (non-retryable)', async () => {
    geometryPreviewMock.mockResolvedValueOnce({ data: geometryPreview });
    geometryConfirmMock.mockRejectedValueOnce(
      axiosResponseError(403, { code: 'permission_denied', detail: 'You do not have permission.' }),
    );

    render(<GeometryChangeDialog request={geometryRequest} onDone={vi.fn()} />);
    const confirm = await screen.findByRole('button', { name: 'Maße speichern' });
    await waitFor(() => expect(confirm).toBeEnabled());

    fireEvent.click(confirm);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Die Abmessungen konnten nicht gespeichert werden.');
    expect(alert).toHaveTextContent('Dir fehlt die Berechtigung dafür.');
    expect(alert).not.toHaveTextContent('403');
    expect(alert).not.toHaveTextContent('You do not have permission');
    expect(confirm).toBeDisabled();
  });

  it('explains offline preview failure with retry and hides retry on 404 deleted record', async () => {
    geometryPreviewMock
      .mockRejectedValueOnce(new AxiosError('Network Error', 'ERR_NETWORK'))
      .mockRejectedValueOnce(axiosResponseError(404, { detail: 'Not found.' }));

    render(<GeometryChangeDialog request={geometryRequest} onDone={vi.fn()} />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Keine Verbindung zum Server.');
    const retry = screen.getByRole('button', { name: 'Erneut prüfen' });

    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Der Eintrag existiert nicht mehr.'));
    expect(screen.queryByRole('button', { name: 'Erneut prüfen' })).not.toBeInTheDocument();
  });

  it('preserves known position conflict domain message in GeometryChangeDialog', async () => {
    geometryPreviewMock.mockRejectedValueOnce(
      axiosResponseError(409, { code: 'graphic_area_move_layout_overlap', detail: 'Overlap' }),
    );

    render(<GeometryChangeDialog request={geometryRequest} onDone={vi.fn()} />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(i18n.getFixedT('de', 'fields')('graphical.moveSelection.layoutOverlap'));
    expect(screen.queryByRole('button', { name: 'Erneut prüfen' })).not.toBeInTheDocument();
  });

  it('delegates unmapped DRF error codes on 403/500 in AreaRemovalDialog to explainGraphicSaveError', async () => {
    removalPreviewMock.mockResolvedValueOnce({ data: removalPreview });
    removalConfirmMock.mockRejectedValueOnce(
      axiosResponseError(403, { code: 'permission_denied', detail: 'Forbidden' }),
    );

    render(
      <AreaRemovalDialog
        request={{ kind: 'bed', targets: [{ id: 10, name: 'Beet 1' }], season: 1 }}
        onDone={vi.fn()}
      />,
    );
    const confirm = await screen.findByRole('button', { name: 'Entfernen' });
    await waitFor(() => expect(confirm).toBeEnabled());

    fireEvent.click(confirm);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Dir fehlt die Berechtigung dafür.');
    expect(alert).not.toHaveTextContent('403');
    expect(screen.queryByRole('button', { name: 'Erneut prüfen' })).not.toBeInTheDocument();
    expect(confirm).toBeDisabled();
  });

  it('explains timeout on AreaRemovalDialog confirm without claiming nothing was saved', async () => {
    removalPreviewMock.mockResolvedValueOnce({ data: removalPreview });
    removalConfirmMock.mockRejectedValueOnce(new AxiosError('timeout', 'ECONNABORTED'));

    render(
      <AreaRemovalDialog
        request={{ kind: 'bed', targets: [{ id: 10, name: 'Beet 1' }], season: 1 }}
        onDone={vi.fn()}
      />,
    );
    const confirm = await screen.findByRole('button', { name: 'Entfernen' });
    await waitFor(() => expect(confirm).toBeEnabled());

    fireEvent.click(confirm);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Das Entfernen der Fläche wurde nicht bestätigt.');
    expect(alert).toHaveTextContent('Die Antwort hat zu lange gedauert.');
    expect(screen.getByRole('button', { name: 'Erneut prüfen' })).toBeInTheDocument();
  });
});
