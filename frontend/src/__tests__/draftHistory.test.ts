import { describe, expect, it } from 'vitest';
import { emptyDraftHistory, recordDraftStep, redoDraftStep, undoDraftStep } from '../pages/draftHistory';

describe('draft history', () => {
  it('undoes and redoes one step at a time', () => {
    let history = recordDraftStep(emptyDraftHistory<number>(), 0);
    history = recordDraftStep(history, 1);
    const undone = undoDraftStep(history, 2)!;
    expect(undone.value).toBe(1);
    const again = undoDraftStep(undone.history, 1)!;
    expect(again.value).toBe(0);
    expect(undoDraftStep(again.history, 0)).toBeNull();
    const redone = redoDraftStep(again.history, 0)!;
    expect(redone.value).toBe(1);
    expect(redoDraftStep(redone.history, 1)!.value).toBe(2);
  });

  it('clears the redo branch on a new step and stays bounded', () => {
    const undone = undoDraftStep(recordDraftStep(emptyDraftHistory<number>(), 0), 1)!;
    expect(recordDraftStep(undone.history, 0).future).toEqual([]);
    let history = emptyDraftHistory<number>();
    for (let step = 0; step < 5; step += 1) history = recordDraftStep(history, step, 3);
    expect(history.past).toEqual([2, 3, 4]);
  });
});
