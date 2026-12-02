import { AxiosError, AxiosHeaders } from 'axios';
import { describe, expect, it } from 'vitest';
import i18n from '../i18n';
import { graphicConflictMessage, readGraphicConflict } from '../utils/graphicConflicts';

const t = i18n.getFixedT('de', 'fields');
const error = (status: number, data: object) => new AxiosError('error', undefined, undefined, undefined, {
  status, data, statusText: 'Error', headers: {}, config: { headers: new AxiosHeaders() },
});

describe('checked Graphic conflict messages', () => {
  it('names the confirmed other actor and formats the time using the current locale', () => {
    const conflict = readGraphicConflict(error(409, {
      code: 'individual_placement_changed',
      conflict: { subject: 'planting_plan', actor: 'other', name: 'Julia', occurred_at: '2026-08-12T14:32:00Z' },
    }));
    expect(graphicConflictMessage(t, conflict!, 'move')).toMatch(/um [\d:]+ Uhr von Julia geändert/);
    expect(graphicConflictMessage(t, conflict!, 'move')).toContain('Die Verschiebung wurde nicht gespeichert.');
    expect(graphicConflictMessage(t, conflict!, 'remove')).toContain('Das Entfernen wurde nicht gespeichert.');
    expect(graphicConflictMessage(t, conflict!, 'remove')).not.toContain('Entwurf');
    expect(graphicConflictMessage(t, conflict!, 'plantDraft')).toContain('Beim Neuladen gehen');
  });

  it('describes the same account without asserting which window was used', () => {
    const message = graphicConflictMessage(t, { subject: 'bed', actor: 'self' }, 'resizeHandle');
    expect(message).toContain('Das Beet wurde über dein Benutzerkonto geändert, möglicherweise in einem anderen Fenster.');
    expect(message).toContain('wird die ungespeicherte Position zurückgesetzt.');
  });

  it('keeps unknown actors neutral and ignores unrelated errors', () => {
    const details = { subject: 'crop_layout' as const, actor: 'unknown' as const, name: 'Julia' };
    expect(graphicConflictMessage(t, details, 'layoutDraft')).not.toContain('Julia');
    expect(readGraphicConflict(error(409, { code: 'individual_request_changed' }))).toBeNull();
    expect(readGraphicConflict(error(403, { conflict: details }))).toBeNull();
    expect(readGraphicConflict(error(409, { conflict: { ...details, subject: 'unknown' } }))).toBeNull();
  });
});
