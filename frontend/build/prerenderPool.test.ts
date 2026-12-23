import { describe, expect, it } from 'vitest';
import { mapWithConcurrency, resolveConcurrency } from './prerenderPool.ts';

const tick = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('resolveConcurrency', () => {
  it('defaults to the CPU count, capped and at least one', () => {
    expect(resolveConcurrency(undefined, 2)).toBe(2);
    expect(resolveConcurrency('', 16)).toBe(4);
    expect(resolveConcurrency(undefined, 0)).toBe(1);
  });

  it('takes a positive integer override beyond the default cap', () => {
    expect(resolveConcurrency('1', 8)).toBe(1);
    expect(resolveConcurrency(' 12 ', 2)).toBe(12);
  });

  it('clamps a large override', () => {
    expect(resolveConcurrency('16', 4)).toBe(16);
    expect(resolveConcurrency('500', 4)).toBe(16);
  });

  it.each(['0', '-1', '2.5', '1e1', '0x2', 'auto'])('rejects the override %s', (value) => {
    expect(() => resolveConcurrency(value, 4)).toThrow('PRERENDER_CONCURRENCY');
  });
});

describe('mapWithConcurrency', () => {
  it('keeps input order and never exceeds the limit', async () => {
    let running = 0;
    let peak = 0;
    const results = await mapWithConcurrency([30, 1, 15, 1, 1], 2, String, async (delay) => {
      running += 1;
      peak = Math.max(peak, running);
      await tick(delay);
      running -= 1;
      return delay * 2;
    });

    expect(results).toEqual([60, 2, 30, 2, 2]);
    expect(peak).toBe(2);
  });

  it('names the failed item, lets running items finish and starts no more', async () => {
    const started: string[] = [];
    const finished: string[] = [];
    const run = mapWithConcurrency(['/slow', '/broken', '/never'], 2, (route) => route, async (route) => {
      started.push(route);
      if (route === '/broken') {
        throw new Error('no h1');
      }
      await tick(10);
      finished.push(route);
    });

    await expect(run).rejects.toThrow('prerender: /broken failed: no h1');
    expect(started).toEqual(['/slow', '/broken']);
    expect(finished).toEqual(['/slow']);
  });
});
