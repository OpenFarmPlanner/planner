import { graphicalObjectKey } from './useGraphicalObjectInteraction';
import { selectionGroups, type MoveKind, type MoveSelection } from './useGraphicalMoveSelection';

/** An object the Graphic inspector can show: an area or plant, or crop layouts on their bed or parcel (#2305). */
export interface GraphicalSelectedObject {
  key: string;
  /** The selected crop layouts of `key`; the area itself is then only their context. */
  cropLayoutIds?: readonly number[];
}

/**
 * What the contextual inspector shows (#2336): nothing, the full details of exactly one object,
 * or the summary of a multi-selection. It follows the selected identities alone, never the
 * gesture (click, box, modifier, keyboard or touch) that selected them.
 */
export type GraphicalSelectionInspector =
  | { kind: 'none' }
  | { kind: 'single'; object: GraphicalSelectedObject }
  | { kind: 'group'; count: number };

/** The objects held by a Graphic move selection: crop layouts with their parent, or beds and parcels. */
export function moveSelectionObjects(selection: MoveSelection<MoveKind> | null): GraphicalSelectedObject[] {
  return selectionGroups(selection).flatMap(group => group.items.map(item => (group.kind === 'layout'
    ? { key: graphicalObjectKey(group.parentType ?? 'bed', group.parentId), cropLayoutIds: [item.id] }
    : { key: graphicalObjectKey(group.kind, item.id) })));
}

const identity = ({ key, cropLayoutIds }: GraphicalSelectedObject) => (cropLayoutIds?.length
  ? `${key}#${[...cropLayoutIds].sort((a, b) => a - b).join(',')}` : key);

/**
 * Resolves the inspector from the held selection members (move, plant and area selections) and the
 * clicked object. Held members win: the clicked object is shown only while nothing is held.
 */
export function resolveGraphicalSelectionInspector(
  members: readonly GraphicalSelectedObject[], clicked: GraphicalSelectedObject | null = null,
): GraphicalSelectionInspector {
  const unique = new Map(members.map(member => [identity(member), member]));
  if (unique.size > 1) return { kind: 'group', count: unique.size };
  const [held] = unique.values();
  const object = held ?? clicked;
  return object ? { kind: 'single', object } : { kind: 'none' };
}
