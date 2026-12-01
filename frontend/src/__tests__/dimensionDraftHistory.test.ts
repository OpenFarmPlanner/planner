import { describe, expect, it } from 'vitest';
import {
  dimensionSnapshot, recordDimensionStep, revertedDimensionEdit, stepDimensionEdit, type DimensionEdit,
} from '../pages/graphicalAreaDraft';

const edit: DimensionEdit = {
  kind: 'bed', id: 1, locationId: 2, name: 'Beet', original: { lengthM: 5, widthM: 1.2 }, lengthM: 5, widthM: 1.2,
};

describe('size draft history', () => {
  it('records only real changes and steps back and forth through them', () => {
    expect(recordDimensionStep(edit, dimensionSnapshot(edit)).history).toBeUndefined();
    const longer = recordDimensionStep({ ...edit, lengthM: 6 }, dimensionSnapshot(edit));
    const moved = recordDimensionStep({ ...longer, position: { x: 3, y: 4 } }, dimensionSnapshot(longer));
    const undone = stepDimensionEdit(moved, 'undo')!;
    expect(undone).toMatchObject({ lengthM: 6, position: null });
    const first = stepDimensionEdit(undone, 'undo')!;
    expect(first).toMatchObject({ lengthM: 5, widthM: 1.2 });
    expect(stepDimensionEdit(first, 'undo')).toBeNull();
    expect(stepDimensionEdit(first, 'redo')).toMatchObject({ lengthM: 6 });
  });

  it('drops the history with the unsaved values on Escape', () => {
    const changed = recordDimensionStep({ ...edit, widthM: 2 }, dimensionSnapshot(edit));
    expect(revertedDimensionEdit(changed).history).toBeUndefined();
  });
});
