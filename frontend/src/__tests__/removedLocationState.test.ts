import { beforeEach, describe, expect, it } from 'vitest';
import {
  forgetRemovedLocation,
  graphicalCameraStorageKey,
  graphicalLocationStorageKey,
} from '../components/hierarchy/removedLocationState';

describe('forgetRemovedLocation', () => {
  beforeEach(() => sessionStorage.clear());

  it('drops every persisted reference to the removed location and keeps the others', () => {
    sessionStorage.setItem(graphicalLocationStorageKey(5), '11');
    sessionStorage.setItem(graphicalCameraStorageKey(5), JSON.stringify({
      viewports: { 11: { x: 1 }, 12: { x: 2 } }, rotations: { 11: 90, 12: 0 },
    }));
    sessionStorage.setItem('hierarchyExpanded.fieldsBedsHierarchy', JSON.stringify(['location-11', 'location-12']));
    sessionStorage.setItem('hierarchyExpanded.occupancyTree.5', JSON.stringify(['individual-location-11', 'field-3']));
    sessionStorage.setItem('growingAreaSearch.5', JSON.stringify({ query: 'a', filters: { locationIds: [11, 12], fieldIds: [] } }));
    sessionStorage.setItem('growingAreaDetailOrigin.5.key', JSON.stringify({ view: 'graphic', cropDate: null, locationId: 11 }));

    forgetRemovedLocation(5, 11);

    expect(sessionStorage.getItem(graphicalLocationStorageKey(5))).toBeNull();
    expect(JSON.parse(sessionStorage.getItem(graphicalCameraStorageKey(5)) ?? '')).toEqual({
      viewports: { 12: { x: 2 } }, rotations: { 12: 0 },
    });
    expect(JSON.parse(sessionStorage.getItem('hierarchyExpanded.fieldsBedsHierarchy') ?? '')).toEqual(['location-12']);
    expect(JSON.parse(sessionStorage.getItem('hierarchyExpanded.occupancyTree.5') ?? '')).toEqual(['field-3']);
    expect(JSON.parse(sessionStorage.getItem('growingAreaSearch.5') ?? '').filters.locationIds).toEqual([12]);
    expect(JSON.parse(sessionStorage.getItem('growingAreaDetailOrigin.5.key') ?? '')).toEqual({ view: 'graphic', cropDate: null });
  });

  it('leaves another selected location untouched', () => {
    sessionStorage.setItem(graphicalLocationStorageKey(5), '12');
    forgetRemovedLocation(5, 11);
    expect(sessionStorage.getItem(graphicalLocationStorageKey(5))).toBe('12');
  });

  it('survives unreadable stored values', () => {
    sessionStorage.setItem(graphicalCameraStorageKey(5), '{broken');
    expect(() => forgetRemovedLocation(5, 11)).not.toThrow();
  });
});
