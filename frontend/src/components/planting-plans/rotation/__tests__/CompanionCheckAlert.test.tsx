import { render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { beforeEach, describe, expect, it } from 'vitest';

import type { CompanionFinding } from '../../../../api/types';
import i18n from '../../../../i18n/config';
import { CompanionCheckAlert } from '../CompanionCheckAlert';

const makeFinding = (overrides: Partial<CompanionFinding> = {}): CompanionFinding => ({
  kind: 'good',
  reason: 'pest_control',
  note: '',
  other_plan_id: 42,
  other_crop_id: 10,
  other_crop_label: 'Fleischtomate',
  other_start: '2026-05-01',
  other_end: '2026-09-01',
  via_family_key: null,
  via_species_group_id: 79,
  via_species_group_name: 'Tomate',
  ...overrides,
});

describe('CompanionCheckAlert', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('de');
  });

  it('names the flagged species group on a group-matched finding in German and English', async () => {
    const { rerender } = render(
      <I18nextProvider i18n={i18n}>
        <CompanionCheckAlert findings={[makeFinding()]} />
      </I18nextProvider>,
    );

    expect(screen.getByText(/gehört zu: Tomate \(alle Kulturarten\)/)).toBeInTheDocument();

    await i18n.changeLanguage('en');
    rerender(
      <I18nextProvider i18n={i18n}>
        <CompanionCheckAlert findings={[makeFinding({ via_species_group_name: 'Tomato' })]} />
      </I18nextProvider>,
    );
    expect(screen.getByText(/belongs to: Tomato \(all crop species\)/)).toBeInTheDocument();
  });
});
