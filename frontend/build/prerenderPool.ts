/** Each page is a browser context of its own, so more than this mostly competes for memory and CPU. */
export const MAX_DEFAULT_CONCURRENCY = 4;
export const MAX_CONCURRENCY = 16;

export function resolveConcurrency(override: string | undefined, availableCpus: number): number {
  const value = override?.trim();
  if (!value) {
    return Math.max(1, Math.min(availableCpus, MAX_DEFAULT_CONCURRENCY));
  }
  const parsed = /^\d+$/.test(value) ? Number(value) : 0;
  if (parsed < 1) {
    throw new Error(`prerender: PRERENDER_CONCURRENCY must be a positive integer, got "${value}".`);
  }
  return Math.min(parsed, MAX_CONCURRENCY);
}

/**
 * Run `run` over `items` with at most `limit` in flight and return the results
 * in input order. The first failure stops new items from starting and is
 * rethrown, prefixed with its label, once the running ones have settled.
 */
export async function mapWithConcurrency<Item, Result>(
  items: readonly Item[],
  limit: number,
  labelFor: (item: Item) => string,
  run: (item: Item) => Promise<Result>,
): Promise<Result[]> {
  const results = new Array<Result>(items.length);
  const failures: Error[] = [];
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (failures.length === 0 && nextIndex < items.length) {
      const index = nextIndex++;
      try {
        results[index] = await run(items[index]);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        failures.push(new Error(`prerender: ${labelFor(items[index])} failed: ${message}`, { cause: error }));
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failures.length > 0) {
    throw failures[0];
  }
  return results;
}
