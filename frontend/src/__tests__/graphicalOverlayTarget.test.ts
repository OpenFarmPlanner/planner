import { describe, expect, it } from 'vitest';
import { graphicalOverlayTarget } from '../pages/useGraphicalObjectInteraction';

const menu = (key: string, cropLayoutIds?: number[]) => ({ key, point: { x: 0, y: 0 }, cropLayoutIds });

describe('graphicalOverlayTarget (#2305)', () => {
  it('outlines a selected area itself', () => {
    expect(graphicalOverlayTarget({ menu: null, selection: 'bed:3', selectedCropLayoutIds: undefined }))
      .toEqual({ key: 'bed:3', areaKey: 'bed:3', cropLayoutIds: [] });
  });

  it('keeps the parent of a selected layout as context without outlining it', () => {
    expect(graphicalOverlayTarget({ menu: null, selection: 'field:5', selectedCropLayoutIds: [12] }))
      .toEqual({ key: 'field:5', areaKey: null, cropLayoutIds: [12] });
  });

  it('follows an open menu over the selection', () => {
    expect(graphicalOverlayTarget({ menu: menu('bed:3', [12]), selection: 'bed:3', selectedCropLayoutIds: [12] }))
      .toMatchObject({ areaKey: null, cropLayoutIds: [12] });
    expect(graphicalOverlayTarget({ menu: menu('location:1'), selection: null, selectedCropLayoutIds: undefined }))
      .toMatchObject({ key: 'location:1', areaKey: 'location:1', cropLayoutIds: [] });
  });

  it('outlines nothing without a selection or menu', () => {
    expect(graphicalOverlayTarget({ menu: null, selection: null, selectedCropLayoutIds: undefined }))
      .toEqual({ key: null, areaKey: null, cropLayoutIds: [] });
  });
});
