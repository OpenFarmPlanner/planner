import { describe, expect, it } from 'vitest';
import { moveSelectionObjects, resolveGraphicalSelectionInspector } from '../pages/graphicalSelectionInspector';
import type { MoveKind, MoveSelection, MoveSelectionGroup } from '../pages/useGraphicalMoveSelection';

const item = (id: number) => ({ id, x: 0, y: 0, width: 1, height: 1 });
const group = <Kind extends MoveKind>(kind: Kind, parentId: number, ids: number[],
  parentType?: MoveSelectionGroup['parentType']): MoveSelectionGroup<Kind> => ({
  locationId: 1, kind, parentId, parentType, bounds: { width: 10, height: 10 }, rotation: 0, items: ids.map(item),
});
const selection = <Kind extends MoveKind>(first: MoveSelectionGroup<Kind>, ...peers: MoveSelectionGroup<Kind>[]):
MoveSelection<Kind> => ({ ...first, peers, group: true, dx: 0, dy: 0 });

describe('moveSelectionObjects (#2336)', () => {
  it('names each selected crop layout by its parent and its own id', () => {
    expect(moveSelectionObjects(selection<MoveKind>(group('layout', 4, [12, 13]), group('layout', 7, [20], 'field'))))
      .toEqual([
        { key: 'bed:4', cropLayoutIds: [12] },
        { key: 'bed:4', cropLayoutIds: [13] },
        { key: 'field:7', cropLayoutIds: [20] },
      ]);
  });

  it('names selected beds and parcels by their own key', () => {
    expect(moveSelectionObjects(selection<MoveKind>(group('bed', 2, [5, 6]), group('field', 1, [2]))))
      .toEqual([{ key: 'bed:5' }, { key: 'bed:6' }, { key: 'field:2' }]);
  });

  it('holds nothing without a selection', () => {
    expect(moveSelectionObjects(null)).toEqual([]);
  });
});

describe('resolveGraphicalSelectionInspector (#2336)', () => {
  it('shows the default sidebar without a selection', () => {
    expect(resolveGraphicalSelectionInspector([])).toEqual({ kind: 'none' });
  });

  it('shows the same single object for a click and for a selection of exactly that object', () => {
    const layout = { key: 'bed:4', cropLayoutIds: [12] };
    const clicked = resolveGraphicalSelectionInspector([], layout);
    const boxed = resolveGraphicalSelectionInspector(moveSelectionObjects(selection<MoveKind>(group('layout', 4, [12]))));
    expect(clicked).toEqual({ kind: 'single', object: layout });
    expect(boxed).toEqual(clicked);
    expect(resolveGraphicalSelectionInspector([{ key: 'plant:9:a' }])).toEqual({ kind: 'single', object: { key: 'plant:9:a' } });
    expect(resolveGraphicalSelectionInspector([{ key: 'bed:5' }])).toEqual({ kind: 'single', object: { key: 'bed:5' } });
  });

  it('summarizes two or more selected objects of any kind', () => {
    expect(resolveGraphicalSelectionInspector([{ key: 'bed:4', cropLayoutIds: [12] }, { key: 'bed:4', cropLayoutIds: [13] }]))
      .toEqual({ kind: 'group', count: 2 });
    expect(resolveGraphicalSelectionInspector([{ key: 'bed:4', cropLayoutIds: [12] }, { key: 'plant:9:a' }, { key: 'plant:9:b' }]))
      .toEqual({ kind: 'group', count: 3 });
  });

  it('keeps a crop layout apart from its parent area and counts an identity once', () => {
    expect(resolveGraphicalSelectionInspector([{ key: 'bed:4' }, { key: 'bed:4', cropLayoutIds: [12] }]))
      .toEqual({ kind: 'group', count: 2 });
    expect(resolveGraphicalSelectionInspector([{ key: 'bed:5' }, { key: 'bed:5' }]))
      .toEqual({ kind: 'single', object: { key: 'bed:5' } });
    expect(resolveGraphicalSelectionInspector([{ key: 'bed:4', cropLayoutIds: [13, 12] }, { key: 'bed:4', cropLayoutIds: [12, 13] }]))
      .toMatchObject({ kind: 'single', object: { key: 'bed:4' } });
  });

  it('lets a held selection win over a stale clicked object', () => {
    expect(resolveGraphicalSelectionInspector([{ key: 'plant:9:a' }], { key: 'bed:4', cropLayoutIds: [12] }))
      .toEqual({ kind: 'single', object: { key: 'plant:9:a' } });
    expect(resolveGraphicalSelectionInspector([{ key: 'bed:5' }, { key: 'bed:6' }], { key: 'bed:5' }))
      .toEqual({ kind: 'group', count: 2 });
  });
});
