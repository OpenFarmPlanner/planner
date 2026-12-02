import { isAxiosError } from 'axios';
import type { TFunction } from 'i18next';
import { getActiveFormattingLocale } from './numberLocalization';

const subjects = ['planting_plan', 'crop_layout', 'area_layout', 'location', 'field', 'bed'] as const;
const staleCodes = new Set([
  'individual_placement_changed', 'layout_preview_stale', 'crop_layout_move_changed',
  'graphic_area_move_changed', 'geometry_edit_stale',
]);
type Subject = (typeof subjects)[number];

export interface GraphicConflict {
  subject: Subject;
  actor: 'self' | 'other' | 'unknown';
  name?: string;
  occurred_at?: string;
}

type Recovery = 'move' | 'remove' | 'plantDraft' | 'layoutDraft' | 'measurements' | 'resizeHandle';

export function readGraphicConflict(error: unknown): GraphicConflict | null {
  if (!isAxiosError(error) || error.response?.status !== 409) return null;
  if (!staleCodes.has(error.response.data?.code)) return null;
  const value = error.response.data?.conflict as Partial<GraphicConflict> | undefined;
  if (!value || !value.subject || !subjects.includes(value.subject)) return null;
  if (value.actor !== 'self' && value.actor !== 'other' && value.actor !== 'unknown') return null;
  return {
    subject: value.subject, actor: value.actor,
    name: typeof value.name === 'string' ? value.name.trim() : undefined,
    occurred_at: typeof value.occurred_at === 'string' ? value.occurred_at : undefined,
  };
}

export function graphicConflictMessage(t: TFunction, conflict: GraphicConflict, recovery: Recovery): string {
  const subject = t(`fields:graphicConflict.subject.${conflict.subject}`);
  const time = conflict.occurred_at ? new Date(conflict.occurred_at) : null;
  const at = time && Number.isFinite(time.valueOf())
    ? new Intl.DateTimeFormat(getActiveFormattingLocale(), { hour: 'numeric', minute: '2-digit' }).format(time)
    : null;
  let change = t('fields:graphicConflict.unknown', { subject });
  if (conflict.actor === 'self') {
    change = t('fields:graphicConflict.self', { subject });
  } else if (conflict.actor === 'other') {
    const name = conflict.name || t('fields:graphicConflict.otherAccount');
    change = t(at ? 'fields:graphicConflict.otherAt' : 'fields:graphicConflict.other', { subject, name, time: at });
  }
  return `${change} ${t(`fields:graphicConflict.recovery.${recovery}`)}`;
}
