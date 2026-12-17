import { afterEach, expect, test, vi } from "vitest";

const savedSetTimeout = globalThis.setTimeout;
const savedClearTimeout = globalThis.clearTimeout;
const pendingTimeouts: ReturnType<typeof globalThis.setTimeout>[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllTimers();
  vi.useRealTimers();
  for (const id of pendingTimeouts) savedClearTimeout(id);
  pendingTimeouts.length = 0;
  vi.doUnmock("vitest");
});

test("appApiSession의 afterAll은 남아 있는 실제 setTimeout을 취소한다", async () => {
  const hooks: Array<() => void> = [];
  vi.resetModules();
  vi.doMock("vitest", async (importOriginal) => {
    const actual = await importOriginal<typeof import("vitest")>();
    return {
      ...actual,
      afterAll: (hook: () => void) => {
        hooks.push(hook);
      },
    };
  });
  await import("./appApiSession");

  let calls = 0;
  pendingTimeouts.push(globalThis.setTimeout(() => { calls += 1; }, 10));
  for (const hook of hooks) hook();

  await new Promise<void>((resolve) => {
    savedSetTimeout(resolve, 30);
  });
  expect(calls).toBe(0);
});
