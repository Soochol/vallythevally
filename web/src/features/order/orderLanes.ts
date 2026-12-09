export interface OrderLanes {
  run(keys: readonly string[], task: () => Promise<void>): void;
}

export function createOrderLanes(): OrderLanes {
  const tails = new Map<string, Promise<void>>();
  return {
    run(keys, task) {
      const done = Promise.all(keys.flatMap((key) => tails.get(key) ?? [])).then(task);
      const settled = done.then(() => undefined, () => undefined);
      for (const key of keys) tails.set(key, settled);
      void settled.then(() => {
        for (const key of keys) if (tails.get(key) === settled) tails.delete(key);
      });
    },
  };
}

export interface Holds {
  held(key: string): boolean;
  hold(key: string): () => void;
}

export function createHolds(): Holds {
  const counts = new Map<string, number>();
  return {
    held: (key) => counts.has(key),
    hold(key) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const left = counts.get(key)! - 1;
        if (left === 0) counts.delete(key);
        else counts.set(key, left);
      };
    },
  };
}

export const cancelHolds: Holds = createHolds();
