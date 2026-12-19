// Runs async work over items with limited concurrency, stopping early when cancelled.

export interface Cancellation {
  readonly isCancellationRequested: boolean;
}

export async function runPool<T>(
  items: readonly T[],
  limit: number,
  work: (item: T, index: number) => Promise<void>,
  cancellation?: Cancellation,
): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length && !cancellation?.isCancellationRequested) {
      const index = next++;
      await work(items[index] as T, index);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
}
