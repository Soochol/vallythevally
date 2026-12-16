const tails = new Map<string, Promise<void>>();

const aborted = (): DOMException => new DOMException("Aborted", "AbortError");

export function inLane<T>(lane: string, signal: AbortSignal | undefined, run: () => Promise<T>): Promise<T> {
  const result = (tails.get(lane) ?? Promise.resolve()).then(() => {
    if (signal?.aborted) throw aborted();
    return run();
  });
  const tail = result.then(
    () => undefined,
    () => undefined,
  );
  tails.set(lane, tail);
  void tail.then(() => {
    if (tails.get(lane) === tail) tails.delete(lane);
  });
  return result;
}
