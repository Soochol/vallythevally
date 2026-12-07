/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { readFileSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { EngineHandle, initSync } from "../../wasm/engine/engine.js";
import { CROSS_START_MS, runCross, type CrossDeps } from "./orderCrossRig";

initSync({ module: readFileSync(new URL("../../wasm/engine/engine_bg.wasm", import.meta.url)) });

const deps: CrossDeps = {
  engine: (nowMs) => new EngineHandle(nowMs, 5_000),
  advance: (ms) => vi.advanceTimersByTimeAsync(ms).then(() => undefined),
};

beforeEach(() => {
  vi.spyOn(crypto.subtle, "digest").mockImplementation(() => Promise.resolve(new Uint8Array(32).fill(3).buffer));
  vi.useFakeTimers({ now: CROSS_START_MS, toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const SEEDS = Number(process.env.CROSS_SEEDS ?? "0");
const FIRST = Number(process.env.CROSS_FIRST ?? "1");
const STEPS = Number(process.env.CROSS_STEPS ?? "40");

describe("주문 교차 실행 탐색", () => {
  test.skipIf(SEEDS === 0)("시드 탐색", async () => {
    const found: string[] = [];
    for (let seed = FIRST; seed < FIRST + SEEDS; seed += 1) {
      const report = await runCross(seed, STEPS, deps);
      if (process.env.CROSS_TRACE === String(seed) && process.env.CROSS_OUT) writeFileSync(process.env.CROSS_OUT + ".trace", report.trace.join("\n"));
      if (report.violations.length > 0) {
        found.push("seed " + seed + ": " + [...new Set(report.violations.map((text) => text.replace(/^[^:]*: /, "").replace(/cross-\d+-\d+-pad|app-\d+-\d+-pad/g, "K").replace(/\d{7}/g, "N").replace(/v\d+/g, "v")))].join(" | "));
      }
    }
    if (process.env.CROSS_OUT) writeFileSync(process.env.CROSS_OUT, found.join("\n") || "violations none");
    expect(true).toBe(true);
  }, 600_000);
});
