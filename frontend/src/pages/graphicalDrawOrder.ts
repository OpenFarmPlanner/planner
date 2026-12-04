/**
 * Draws raised items (selected growing areas, #2127) after their unselected peers. Both groups keep
 * their original relative order, so the result is deterministic and clearing the selection restores
 * the normal order. Konva hit testing follows the drawing order, so targeting matches what is shown.
 */
export function raiseSelected<T>(items: readonly T[], isRaised: (item: T) => boolean): readonly T[] {
  const raised = items.filter(isRaised);
  if (!raised.length || raised.length === items.length) return items;
  return [...items.filter(item => !isRaised(item)), ...raised];
}
