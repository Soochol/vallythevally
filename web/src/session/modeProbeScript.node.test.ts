import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, expect, test, vi } from "vitest";

const NOW_MS = 1_800_000_000_000;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("server-mode-probe.js는 Response 프로미스를 그대로 보존한다", async () => {
  const script = readFileSync(resolve(import.meta.dirname, "../../public/server-mode-probe.js"), "utf8");
  const earlyResponse = Response.json({ code: "rate_limited", retryAt: NOW_MS / 1000 + 1 }, { status: 429 });
  const fakeWindow: { __serverModeProbe?: Promise<unknown> } = {};
  vi.stubGlobal("window", fakeWindow);
  vi.stubGlobal("fetch", vi.fn(async () => earlyResponse));
  const run = new Function(script) as () => void;
  run();
  expect(await fakeWindow.__serverModeProbe).toBe(earlyResponse);
});
