import { beforeEach, describe, expect, it } from 'vitest';
import {
  forgetRemovedLocation,
  graphicalCameraStorageKey,
  graphicalLocationStorageKey,
  graphicalRotationStorageKey,
} from '../components/hierarchy/removedLocationState';

describe('forgetRemovedLocation', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('drops every persisted reference to the removed location and keeps the others', () => {
    localStorage.setItem(graphicalLocationStorageKey(5), JSON.stringify(11));
    localStorage.setItem(graphicalRotationStorageKey(5), JSON.stringify({ 11: 90, 12: 0 }));
    localStorage.setItem('hierarchyExpanded.fieldsBedsHierarchy.5', JSON.stringify(['location-11', 'location-12']));
    localStorage.setItem('hierarchyExpanded.occupancyTree.5', JSON.stringify(['individual-location-11', 'field-3']));
    sessionStorage.setItem(graphicalCameraStorageKey(5), JSON.stringify({
      viewports: { 11: { x: 1 }, 12: { x: 2 } }, rotations: { 11: 90, 12: 0 },
    }));
    sessionStorage.setItem('growingAreaSearch.5', JSON.stringify({ query: 'a', filters: { locationIds: [11, 12], fieldIds: [] } }));
    sessionStorage.setItem('growingAreaDetailOrigin.5.key', JSON.stringify({ view: 'graphic', cropDate: null, locationId: 11 }));

    forgetRemovedLocation(5, 11);

    expect(localStorage.getItem(graphicalLocationStorageKey(5))).toBeNull();
    expect(JSON.parse(localStorage.getItem(graphicalRotationStorageKey(5)) ?? '')).toEqual({ 12: 0 });
    expect(JSON.parse(localStorage.getItem('hierarchyExpanded.fieldsBedsHierarchy.5') ?? '')).toEqual(['location-12']);
    expect(JSON.parse(localStorage.getItem('hierarchyExpanded.occupancyTree.5') ?? '')).toEqual(['field-3']);
    expect(JSON.parse(sessionStorage.getItem(graphicalCameraStorageKey(5)) ?? '')).toEqual({
      viewports: { 12: { x: 2 } }, rotations: { 12: 0 },
    });
    expect(JSON.parse(sessionStorage.getItem('growingAreaSearch.5') ?? '').filters.locationIds).toEqual([12]);
    expect(JSON.parse(sessionStorage.getItem('growingAreaDetailOrigin.5.key') ?? '')).toEqual({ view: 'graphic', cropDate: null });
  });

  it('leaves another selected location untouched', () => {
    localStorage.setItem(graphicalLocationStorageKey(5), JSON.stringify(12));
    forgetRemovedLocation(5, 11);
    expect(JSON.parse(localStorage.getItem(graphicalLocationStorageKey(5)) ?? 'null')).toBe(12);
  });

  it('survives unreadable stored values', () => {
    localStorage.setItem(graphicalRotationStorageKey(5), '{broken');
    sessionStorage.setItem(graphicalCameraStorageKey(5), '{broken');
    expect(() => forgetRemovedLocation(5, 11)).not.toThrow();
  });
});
