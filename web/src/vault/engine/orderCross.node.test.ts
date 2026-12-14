import { ORDER_ANSWER_LATEST_MS } from "../../api/generated/orderAnswerLimit";
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { readFileSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { EngineHandle, initSync } from "../../wasm/engine/engine.js";
import { linesOf, useUnresolvedStore } from "../../orders/order/unresolved";
import { CROSS_ACCOUNT, CROSS_REF, CROSS_START_MS, CrossRun, runCross, type CrossDeps } from "./orderCrossRig";

initSync({ module: readFileSync(new URL("../../wasm/engine/engine_bg.wasm", import.meta.url)) });

const engines: EngineHandle[] = [];
const deps: CrossDeps = {
  engine: (nowMs) => {
    const engine = new EngineHandle(nowMs, 5_000);
    engines.push(engine);
    return engine;
  },
  advance: (ms) => vi.advanceTimersByTimeAsync(ms).then(() => undefined),
  jump: (ms) => {
    vi.setSystemTime(Date.now() + ms);
  },
  trace: Boolean(process.env.CROSS_TRACE),
};
const freeEngines = (): void => {
  vi.clearAllTimers();
  for (const engine of engines.splice(0)) engine.free();
};
const runs: CrossRun[] = [];

beforeEach(() => {
  vi.spyOn(crypto.subtle, "digest").mockImplementation(() => Promise.resolve(new Uint8Array(32).fill(3).buffer));
  vi.useFakeTimers({ now: CROSS_START_MS, toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
});

afterEach(() => {
  for (const run of runs.splice(0)) run.dispose();
  freeEngines();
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

const opening = <T,>(): { readonly promise: Promise<T>; readonly open: (value: T) => void } => {
  let open!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (open = resolve));
  return { promise, open };
};

async function placedRun(): Promise<{ run: CrossRun; orderNo: string }> {
  const run = new CrossRun(1, deps);
  runs.push(run);
  await run.start();
  run.net.weather = "calm";
  run.kiwoom.weather = "calm";
  const placing = run.tab.orders.place({ account: CROSS_REF, commandId: "f109-place-0001-pad", code: "005930", side: "buy", quantity: 1, price: 70_000, venue: "krx", confirmHighValue: false });
  await deps.advance(3_000);
  const placed = await placing;
  expect(placed.state).toBe("accepted");
  const listing = run.tab.orders.openOrders(CROSS_REF);
  await deps.advance(2_000);
  await listing;
  return { run, orderNo: placed.orderNo! };
}

const until = async (reached: () => boolean): Promise<void> => {
  for (let i = 0; i < 100 && !reached(); i += 1) await deps.advance(100);
  expect(reached()).toBe(true);
};

const PAST_THE_ORIGIN_SHELF_MS = 5_000;

const cancelWith = (run: CrossRun, commandId: string, orderNo: string) => run.tab.orders.cancel({ account: CROSS_REF, commandId, orderNo });
const amendWith = (run: CrossRun, commandId: string, orderNo: string) => run.tab.orders.modify({ account: CROSS_REF, commandId, orderNo, price: 69_900, confirmHighValue: false });

const unlockAndReissue = async (run: CrossRun): Promise<void> => {
  const tokens = run.kiwoom.tokenCalls;
  await run.step({ type: "unlock" });
  await until(() => run.kiwoom.tokenCalls > tokens);
  await deps.advance(1_000);
};

describe("F109 정정·취소 중 금고 잠금 (실제 WASM 엔진·EngineHost·OrderDesk)", () => {
  test("키움으로 이미 나간 취소 중에 잠기면 보내지 않음으로 확정하지 않고 결과 모름으로 넘긴다", async () => {
    const { run, orderNo } = await placedRun();
    const held = opening<void>();
    run.kiwoom.changeHold = held.promise;
    const cancelling = cancelWith(run, "f109-cancel-0001-pad", orderNo);
    await until(() => run.kiwoom.changeCalls.length === 1);
    run.lockVault();
    await deps.advance(500);
    const cancelled = await cancelling;
    held.open();
    await deps.advance(5_000);
    expect(run.kiwoom.changeCalls).toEqual(["kt10003"]);
    expect(cancelled.state).toBe("unknown");
    expect(cancelled.reason).toBeNull();
    expect(run.server.rows.get("f109-cancel-0001-pad")?.result).toMatchObject({ result: "accepted" });
  });

  test("미체결 조회를 기다리는 정정 중에 잠기면 잠금 뒤 정정 TR을 새로 보내지 않고, 답은 결과 모름이다", async () => {
    const { run, orderNo } = await placedRun();
    await deps.advance(PAST_THE_ORIGIN_SHELF_MS);
    const held = opening<void>();
    run.kiwoom.readHold = held.promise;
    const lookups = run.kiwoom.lookupCalls;
    const amending = amendWith(run, "f109-amend-0001-pad", orderNo);
    await until(() => run.kiwoom.lookupCalls > lookups);
    run.lockVault();
    await deps.advance(500);
    const amended = await amending;
    run.kiwoom.readHold = null;
    held.open();
    await deps.advance(10_000);
    expect(amended.state).toBe("unknown");
    expect(run.kiwoom.changeCalls).toEqual([]);
    expect(run.server.rows.get("f109-amend-0001-pad")?.result).toMatchObject({ result: "refused" });
  });
});

describe("F118 잠근 뒤 바로 다시 열어도 잠금 전 정정·취소는 TR을 새로 보내지 않는다", () => {
  test("미체결 조회 응답이 다시 연 뒤에 와도 정정 TR을 보내지 않는다", async () => {
    const { run, orderNo } = await placedRun();
    await deps.advance(PAST_THE_ORIGIN_SHELF_MS);
    const held = opening<void>();
    run.kiwoom.readHold = held.promise;
    const lookups = run.kiwoom.lookupCalls;
    const amending = amendWith(run, "f118-amend-0001-pad", orderNo);
    await until(() => run.kiwoom.lookupCalls > lookups);
    run.lockVault();
    await deps.advance(500);
    expect((await amending).state).toBe("unknown");
    run.kiwoom.readHold = null;
    await unlockAndReissue(run);
    held.open();
    await deps.advance(5_000);
    expect(run.kiwoom.changeCalls).toEqual([]);
    expect(run.server.rows.get("f118-amend-0001-pad")?.result).toEqual({ result: "refused", code: "not_connected" });
  });

  test("요청 한도 거절이 다시 연 뒤에 와도 취소 TR을 다시 보내지 않는다", async () => {
    const { run, orderNo } = await placedRun();
    const held = opening<void>();
    run.kiwoom.changeHold = held.promise;
    run.kiwoom.changeLimited = true;
    const cancelling = cancelWith(run, "f118-cancel-0001-pad", orderNo);
    await until(() => run.kiwoom.changeCalls.length === 1);
    run.lockVault();
    await deps.advance(500);
    expect((await cancelling).state).toBe("unknown");
    await unlockAndReissue(run);
    held.open();
    await deps.advance(5_000);
    expect(run.kiwoom.changeCalls).toEqual(["kt10003"]);
    expect(run.server.rows.get("f118-cancel-0001-pad")?.result).toEqual({ result: "refused", code: "not_connected" });
  });
});

describe("F117 회귀 키움이 거절한 신규 주문", () => {
  test("분류에 없는 거절(1511)은 결과 모름이 아니라 거절로 기록하고 다음 신규 주문을 막지 않는다", async () => {
    const run = new CrossRun(1, deps);
    runs.push(run);
    await run.start();
    run.net.weather = "calm";
    run.kiwoom.weather = "calm";
    const placeWith = (commandId: string) => run.tab.orders.place({ account: CROSS_REF, commandId, code: "005930", side: "buy", quantity: 1, price: 70_000, venue: "krx", confirmHighValue: false });
    run.kiwoom.placeAnswer = '{"return_code":2,"return_msg":"입력 값 오류입니다[1511:필수]"}';
    const refused = placeWith("f117-refused-0001-pad");
    await deps.advance(3_000);
    await refused;
    await deps.advance(2_000);
    expect(run.server.rows.get("f117-refused-0001-pad")?.result).toEqual({ result: "refused", code: "unknown" });
    expect(run.server.snapshot().open).toEqual([]);
    run.kiwoom.placeAnswer = null;
    const next = placeWith("f117-next-000001-pad");
    await deps.advance(3_000);
    expect((await next).state).toBe("accepted");
  });
});

describe("F117 키움 응답을 잃은 정정·취소", () => {
  test.each([
    ["취소", "f117-cancel-0001-pad", cancelWith],
    ["정정", "f117-amend-0001-pad", amendWith],
  ] as const)("%s 응답을 잃으면 서버에 거절이 아니라 결과 모름으로 기록하고 탭도 주문되지 않음으로 바꾸지 않는다", async (_name, commandId, change) => {
    const { run, orderNo } = await placedRun();
    run.kiwoom.changeSilent = true;
    const changing = change(run, commandId, orderNo);
    await until(() => run.kiwoom.changeCalls.length === 1);
    await deps.advance(15_000);
    expect((await changing).state).toBe("unknown");
    expect(run.server.rows.get(commandId)?.result).toEqual({ result: "unknown" });
    const listing = run.tab.orders.commands(CROSS_REF);
    await deps.advance(2_000);
    const shown = (await listing).commands.find((command) => command.commandId === commandId);
    expect(shown).toMatchObject({ state: "unknown", reconciled: false });
  });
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

describe("F111 늦게 도착한 보냄 시작 표시 (실제 WASM 엔진·OrderDesk·탭 장부 캐시)", () => {
  test("표시가 없어 수동 확정이던 줄은 표시가 오면 엔진 조회와 함께 확인 중으로 돌아간다", async () => {
    const { run } = await placedRun();
    const key = "f111-place-0001-pad";
    const command = { type: "place", target: { broker: "kiwoom", brokerAccount: CROSS_ACCOUNT }, symbol: "005930", side: "buy", venue: "krx", price: { kind: "limit", price: 70_000 }, quantity: 7 } as const;
    const stage = () => linesOf(useUnresolvedStore.getState(), CROSS_REF).find((line) => line.key === key)?.stage;
    run.server.sync();
    await run.server.intent({ order: { deviceKey: "A".repeat(43), command, idempotencyKey: key, signedAtMs: Date.now(), signature: "S".repeat(86) }, origin: "web" });
    await run.step({ type: "beat" });
    await deps.advance(ORDER_ANSWER_LATEST_MS);
    await until(() => stage() === "manual");
    const lookups = run.kiwoom.lookupCalls;
    await run.server.sendStarted(key);
    await run.step({ type: "beat" });
    await until(() => run.kiwoom.lookupCalls > lookups);
    expect(stage()).toBe("checking");
  });
});
