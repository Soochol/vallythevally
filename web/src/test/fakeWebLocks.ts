export function fakeWebLocks() {
  const tails = new Map<string, Promise<unknown>>();
  const shared = new Map<string, number>();
  const refused = new Set<string>();
  const locks = {
    async request(name: string, first: unknown, second?: () => unknown): Promise<unknown> {
      if (refused.has(name)) throw new DOMException("refused", "AbortError");
      const run = (second ?? first) as () => unknown;
      if (second !== undefined) {
        shared.set(name, (shared.get(name) ?? 0) + 1);
        try {
          return await run();
        } finally {
          shared.set(name, shared.get(name)! - 1);
        }
      }
      const done = (tails.get(name) ?? Promise.resolve()).then(run);
      tails.set(name, done.catch(() => {}));
      return done;
    },
    async query() {
      return { held: [...shared].filter(([, holders]) => holders > 0).map(([name]) => ({ name })), pending: [] };
    },
  };
  return { locks: locks as unknown as LockManager, refuse: (name: string) => refused.add(name) };
}
