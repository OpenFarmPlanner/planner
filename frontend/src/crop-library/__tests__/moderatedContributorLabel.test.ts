import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';
import { formatModeratedContributorLabel } from '../moderatedContributorLabel';

const t = ((key: string, options?: Record<string, unknown>) => {
  if (key === 'crops:library.moderation.anonymousAccount') return `Anonym #${options?.id}`;
  if (key === 'crops:library.moderation.moderators.record.deletedAccount') return 'Gelöschtes Konto';
  if (key === 'crops:library.anonymousAuthor') return 'Anonym';
  return key;
}) as unknown as TFunction;

describe('formatModeratedContributorLabel', () => {
  it('returns chosen public name unchanged', () => {
    expect(formatModeratedContributorLabel(t, 'Hof Sonnenschein', 412)).toBe('Hof Sonnenschein');
    expect(formatModeratedContributorLabel(t, '  Mara  ', 7)).toBe('Mara');
  });

  it('formats existing anonymous accounts with their stable account number', () => {
    expect(formatModeratedContributorLabel(t, '', 412)).toBe('Anonym #412');
    expect(formatModeratedContributorLabel(t, null, 412)).toBe('Anonym #412');
    expect(formatModeratedContributorLabel(t, '   ', 412)).toBe('Anonym #412');
  });

  it('labels deleted accounts distinctly', () => {
    expect(formatModeratedContributorLabel(t, '', null)).toBe('Gelöschtes Konto');
    expect(formatModeratedContributorLabel(t, null, null)).toBe('Gelöschtes Konto');
  });

  it('falls back to plain anonymous when id is absent', () => {
    expect(formatModeratedContributorLabel(t, undefined, undefined)).toBe('Anonym');
    expect(formatModeratedContributorLabel(t, '', undefined)).toBe('Anonym');
  });
});
