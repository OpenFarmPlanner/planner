import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import i18n from '../i18n';
import { createSiteConditionColumns } from '../components/hierarchy/SiteConditionColumns';
import type { HierarchyRow } from '../components/hierarchy/utils/types';
import { resolveEffectiveCultivationEnvironment } from '../components/hierarchy/utils/siteConditions';

describe('site-condition grid columns', () => {
  it('labels the moisture column briefly and explains it in the header tooltip', () => {
    const t = i18n.getFixedT('de');
    const columns = createSiteConditionColumns(t);
    const moisture = columns.find((column) => column.field === 'soil_moisture');

    expect(moisture?.headerName).toBe('Feuchtigkeit');
    expect(moisture?.description).toBe(
      'Wie feucht der Boden hier langfristig üblicherweise ist, nicht die aktuell gemessene Feuchtigkeit.',
    );
    // Only fields that need an explanation get a header tooltip.
    expect(columns.find((column) => column.field === 'light_condition')?.description).toBeUndefined();
    expect(columns.find((column) => column.field === 'cultivation_environment')?.description).toBeUndefined();
  });

  it('formats and renders parcel cultivation environment with inherited bed presentation (#2504)', () => {
    const t = i18n.getFixedT('de');
    const columns = createSiteConditionColumns(t);
    const column = columns.find((candidate) => candidate.field === 'cultivation_environment');
    expect(column?.headerName).toBe('Anbauumgebung');
    expect(column?.editable).toBe(true);

    const locationRow: HierarchyRow = { id: 'location-1', type: 'location', level: 0, name: 'Hofgarten' };
    const tunnelRow: HierarchyRow = {
      id: 'field-10',
      type: 'field',
      level: 1,
      name: 'Tunnel',
      cultivation_environment: 'polytunnel',
      effectiveCultivationEnvironment: resolveEffectiveCultivationEnvironment({
        id: 10, name: 'Tunnel', cultivation_environment: 'polytunnel',
      }),
    };
    const unnamedTunnelRow: HierarchyRow = {
      id: 'field-11',
      type: 'field',
      level: 1,
      name: 'Polytunnel',
      cultivation_environment: null,
      effectiveCultivationEnvironment: resolveEffectiveCultivationEnvironment({
        id: 11, name: 'Polytunnel', cultivation_environment: null,
      }),
    };
    const inheritedBedRow: HierarchyRow = {
      id: 100,
      type: 'bed',
      level: 2,
      name: 'Tomate 1',
      effectiveCultivationEnvironment: resolveEffectiveCultivationEnvironment({
        id: 10, name: 'Tunnel', cultivation_environment: 'polytunnel',
      }),
    };
    const unspecifiedBedRow: HierarchyRow = {
      id: 101,
      type: 'bed',
      level: 2,
      name: 'Salat 1',
      effectiveCultivationEnvironment: resolveEffectiveCultivationEnvironment({
        id: 11, name: 'Polytunnel', cultivation_environment: null,
      }),
    };

    const format = (row: HierarchyRow) => column?.valueFormatter?.(undefined as never, row, column as never, {} as never);
    expect(format(locationRow)).toBe('—');
    expect(format(tunnelRow)).toBe('Folientunnel');
    expect(format(unnamedTunnelRow)).toBe('—');
    expect(format(inheritedBedRow)).toBe('Folientunnel');
    expect(format(unspecifiedBedRow)).toBe('—');

    const renderRow = (row: HierarchyRow) => render(
      React.createElement(React.Fragment, null, column?.renderCell?.({ row, hasFocus: false } as never)),
    );

    const locView = renderRow(locationRow);
    expect(screen.getByTestId('site-condition-cultivation_environment')).toHaveTextContent('—');
    expect(screen.getByTestId('site-condition-cultivation_environment')).not.toHaveAttribute('data-inherited');
    locView.unmount();

    const parcelView = renderRow(tunnelRow);
    expect(screen.getByTestId('site-condition-cultivation_environment')).toHaveTextContent('Folientunnel');
    expect(screen.getByTestId('site-condition-cultivation_environment')).not.toHaveAttribute('data-inherited');
    parcelView.unmount();

    const bedView = renderRow(inheritedBedRow);
    expect(screen.getByTestId('site-condition-cultivation_environment')).toHaveTextContent('Folientunnel');
    expect(screen.getByTestId('site-condition-cultivation_environment')).toHaveAttribute('data-inherited', 'true');
    bedView.unmount();

    const emptyBedView = renderRow(unspecifiedBedRow);
    expect(screen.getByTestId('site-condition-cultivation_environment')).toHaveTextContent('—');
    expect(screen.getByTestId('site-condition-cultivation_environment')).not.toHaveAttribute('data-inherited');
    emptyBedView.unmount();
  });
});
