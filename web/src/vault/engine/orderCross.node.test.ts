/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { readFileSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { EngineHandle, initSync } from "../../wasm/engine/engine.js";
import { CROSS_START_MS, runCross, type CrossDeps } from "./orderCrossRig";

initSync({ module: readFileSync(new URL("../../wasm/engine/engine_bg.wasm", import.meta.url)) });

const engines: EngineHandle[] = [];
const deps: CrossDeps = {
  engine: (nowMs) => {
    const engine = new EngineHandle(nowMs, 5_000);
    engines.push(engine);
    return engine;
  },
  advance: (ms) => vi.advanceTimersByTimeAsync(ms).then(() => undefined),
};
const freeEngines = (): void => {
  vi.clearAllTimers();
  for (const engine of engines.splice(0)) engine.free();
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

const FOUND_BEFORE_FIX: readonly (readonly [number, number])[] = [
  [19, 80],
  [49, 80],
  [67, 80],
  [69, 80],
  [77, 80],
  [78, 80],
  [85, 80],
  [102, 80],
  [103, 80],
  [106, 80],
  [280, 80],
  [361, 80],
  [457, 80],
  [490, 80],
  [833, 80],
  [2562, 120],
];

const UNMARKED_NUMBERED_BEFORE_FIX: readonly (readonly [number, number])[] = [
  [7, 80],
  [11, 80],
  [17, 80],
  [20, 80],
  [25, 80],
];

const STALE_CLAIMED_BEFORE_FIX: readonly (readonly [number, number])[] = [
  [2, 80],
  [3, 80],
  [5, 80],
  [14, 80],
  [736, 80],
];

const LATE_NUMBER_UNSEEN_BEFORE_FIX: readonly (readonly [number, number])[] = [
  [55, 80],
  [184, 80],
  [222, 80],
  [2647, 80],
];

const ANNOUNCE_LOST_BEFORE_FIX: readonly (readonly [number, number])[] = [
  [816, 80],
  [986, 80],
  [1002, 80],
];

const violationsOf = async (seed: number, steps: number): Promise<string[]> => {
  const report = await runCross(seed, steps, deps);
  freeEngines();
  return report.violations.map((text) => "seed " + seed + ": " + text);
};

describe("주문 교차 실행", () => {
  test.each(FOUND_BEFORE_FIX)("고치기 전 불변식을 깼던 시드 %i(%i단계)가 이제 깨지 않는다", async (seed, steps) => {
    expect(await violationsOf(seed, steps)).toEqual([]);
  });

  test.each(UNMARKED_NUMBERED_BEFORE_FIX)("Q251 재기동 뒤 보냄 시작 표시 없는 행에 HTS 주문 번호를 붙였던 시드 %i(%i단계)가 이제 깨지 않는다", async (seed, steps) => {
    expect(await violationsOf(seed, steps)).toEqual([]);
  });

  test.each(STALE_CLAIMED_BEFORE_FIX)("F100 다른 기기의 주문번호를 엔진 claimed에서 빠뜨렸던 시드 %i(%i단계)가 이제 깨지 않는다", async (seed, steps) => {
    expect(await violationsOf(seed, steps)).toEqual([]);
  });

  test.each(LATE_NUMBER_UNSEEN_BEFORE_FIX)("F101 늦게 기록된 주문번호를 탭이 못 봤던 시드 %i(%i단계)가 이제 깨지 않는다", async (seed, steps) => {
    expect(await violationsOf(seed, steps)).toEqual([]);
  });

  test.each(ANNOUNCE_LOST_BEFORE_FIX)("F102 다시 연 데스크의 announce를 잃었던 시드 %i(%i단계)가 이제 깨지 않는다", async (seed, steps) => {
    expect(await violationsOf(seed, steps)).toEqual([]);
  });

  test("시드 1~300을 80단계씩 돌려도 불변식을 깨지 않는다", async () => {
    const found: string[] = [];
    for (let seed = 1; seed <= 300 && found.length < 5; seed += 1) found.push(...(await violationsOf(seed, 80)));
    expect(found).toEqual([]);
  }, 120_000);
});

describe("주문 교차 실행 탐색", () => {
  test.skipIf(SEEDS === 0)("시드 탐색", async () => {
    const found: string[] = [];
    for (let seed = FIRST; seed < FIRST + SEEDS; seed += 1) {
      const report = await runCross(seed, STEPS, deps);
      freeEngines();
      if (process.env.CROSS_TRACE === String(seed) && process.env.CROSS_OUT) writeFileSync(process.env.CROSS_OUT + ".trace", report.trace.join("\n"));
      if (report.violations.length > 0) {
        found.push("seed " + seed + ": " + [...new Set(report.violations.map((text) => text.replace(/^[^:]*: /, "").replace(/cross-\d+-\d+-pad|app-\d+-\d+-pad/g, "K").replace(/\d{7}/g, "N").replace(/v\d+/g, "v")))].join(" | "));
      }
    }
    if (process.env.CROSS_OUT) writeFileSync(process.env.CROSS_OUT, found.join("\n") || "violations none");
    expect(true).toBe(true);
  }, 600_000);
});
