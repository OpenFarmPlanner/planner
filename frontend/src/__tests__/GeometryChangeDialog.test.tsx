import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import { expect, it, vi } from 'vitest';
import type { GeometryChangePreview, GeometryPreviewRequired } from '../api/types';
import { GeometryChangeDialog } from '../components/hierarchy/geometryChange/GeometryChangeDialog';

const api = vi.hoisted(() => ({ preview: vi.fn(), confirm: vi.fn() }));
vi.mock('../api/api', () => ({ growingAreaGeometryAPI: api }));
vi.mock('../i18n', () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t, i18n: { language: 'de' } }) };
});

it.each([
  ['graphic_position_locked', 'fields:graphical.positionLock.blocked'],
  ['graphic_descendant_position_locked', 'fields:graphical.positionLock.descendantsBlocked'],
])('explains why a new %s blocks confirming a change', async (code, message) => {
  const facts = { length_m: 2, width_m: 1, area_sqm: 2, parent_id: 3, measurement_basis: 'dimensions' } as const;
  const request: GeometryPreviewRequired = {
    code: 'geometry_preview_required', kind: 'bed', id: 8, name: 'Bed',
    season: null, season_start: null, version_id: 9, revision: 1,
    version_effective_from: '2026-03-01', previous: facts, proposed: { ...facts, parent_id: 4 },
  };
  const preview: GeometryChangePreview = {
    kind: 'bed', id: request.id, name: 'Bed', action: 'correction',
    effective_from: '2026-03-01', interval_end: null, continues_after: null,
    target_version: { id: 9, revision: 1, origin: 'legacy_observation', effective_from: '2026-03-01' },
    previous: request.previous, proposed: request.proposed, descendant_count: 0,
    affected_plans: { count: 0, results: [] }, conflicts: [], warnings: [], can_confirm: true, token: 'preview-token',
  };
  api.preview.mockResolvedValue({ data: preview });
  api.confirm.mockRejectedValue(new AxiosError('conflict', '409', undefined, undefined, {
    status: 409, statusText: 'Conflict', data: { code }, headers: {}, config: { headers: new AxiosHeaders() },
  }));
  const onDone = vi.fn();
  render(<GeometryChangeDialog request={request} onDone={onDone} />);
  const confirm = screen.getByRole('button', { name: 'hierarchy:geometryChange.confirm' });
  await waitFor(() => expect(confirm).toBeEnabled());
  fireEvent.click(confirm);
  expect(await screen.findByRole('alert')).toHaveTextContent(message);
  expect(onDone).not.toHaveBeenCalled();
});
