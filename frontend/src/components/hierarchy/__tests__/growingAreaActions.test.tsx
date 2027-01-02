import { describe, expect, it, vi } from 'vitest';
import type { TFunction } from 'i18next';
import { growingAreaActions } from '../growingAreaActions';

const t = ((key: string, options?: { ns?: string }) => (options?.ns ? `${options.ns}:${key}` : key)) as unknown as TFunction;
const all = () => ({
  openDetails: vi.fn(), addChild: vi.fn(), bulkCreateBeds: vi.fn(), addIndividualPlants: vi.fn(),
  duplicate: vi.fn(), createPlantingPlan: vi.fn(), remove: vi.fn(),
});

describe('growingAreaActions', () => {
  it('orders each kind like the List: details, creation, destructive last', () => {
    expect(growingAreaActions('location', all(), t).map(action => action.id))
      .toEqual(['details', 'add-field', 'add-individual-plants', 'delete']);
    expect(growingAreaActions('field', all(), t).map(action => action.id))
      .toEqual(['details', 'add-bed', 'bulk-create-beds', 'add-individual-plants', 'duplicate-field', 'delete']);
    expect(growingAreaActions('bed', all(), t).map(action => action.id))
      .toEqual(['details', 'duplicate-bed', 'create-planting-plan', 'add-individual-plants', 'delete']);
  });

  it('offers one Add plants entry for each growing area when the surface passes it', () => {
    const handlers = { ...all(), addPlants: vi.fn() };
    const actions = growingAreaActions('bed', handlers, t);
    expect(actions.map(action => action.id)).toEqual(['details', 'duplicate-bed', 'add-plants', 'delete']);
    actions.find(action => action.id === 'add-plants')!.onClick();
    expect(handlers.addPlants).toHaveBeenCalledOnce();
    for (const kind of ['field', 'location'] as const) {
      const actions = growingAreaActions(kind, handlers, t).map(action => action.id);
      expect(actions.filter(id => id === 'add-plants')).toHaveLength(1);
      expect(actions).not.toContain('add-individual-plants');
      expect(growingAreaActions(kind, all(), t).map(action => action.id)).toContain('add-individual-plants');
    }
  });

  it('omits actions a surface does not offer and places its own after details', () => {
    const zoom = { id: 'zoom', group: 'details' as const, label: 'Zoom', onClick: vi.fn() };
    const actions = growingAreaActions('field', { openDetails: vi.fn(), bulkCreateBeds: vi.fn(), extraDetails: [zoom] }, t);
    expect(actions.map(action => action.id)).toEqual(['details', 'zoom', 'bulk-create-beds']);
  });

  it('labels from the hierarchy namespace and marks deletion destructive', () => {
    const handlers = all();
    const actions = growingAreaActions('bed', handlers, t);
    expect(actions[0].label).toBe('hierarchy:details.open.bed');
    const remove = actions.at(-1)!;
    expect(remove).toMatchObject({ group: 'destructive', color: 'error', label: 'hierarchy:removal.confirm' });
    remove.onClick();
    expect(handlers.remove).toHaveBeenCalledOnce();
  });

  it('says in the label that removing takes several selected areas along', () => {
    const remove = growingAreaActions('bed', { ...all(), removesSelection: true }, t).at(-1)!;
    expect(remove).toMatchObject({ id: 'delete', label: 'fields:graphical.areaSelection.remove' });
  });
});
