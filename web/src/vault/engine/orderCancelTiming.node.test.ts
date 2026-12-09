/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { OrderCommand } from "../../api/generated/OrderCommand";
import { EngineHandle, initSync } from "../../wasm/engine/engine.js";
import type { HttpAuditDeps } from "./orderAudit";
import { answerLedgerHttp, type FakeHttpPath, type FakeLedgerServer } from "./orderAuditFake";
import { workerOrderAudit } from "./orderBatch";
import { CROSS_REF, CROSS_START_MS, CrossRun, type CrossDeps } from "./orderCrossRig";

initSync({ module: readFileSync(new URL("../../wasm/engine/engine_bg.wasm", import.meta.url)) });

const BROKER_MS = 120;
const SERVER_MS = 60;
const PRICE = 70_000;
const STEP_MS = 5;

const engines: EngineHandle[] = [];
const runs: CrossRun[] = [];
const auditCalls: { readonly path: FakeHttpPath; readonly atMs: number }[] = [];

const auditOver = (server: FakeLedgerServer) => {
  const fetch: HttpAuditDeps["fetch"] = (url, request = {}) => {
    const parsed = new URL(url);
    const path = parsed.pathname.split("/").pop() as FakeHttpPath;
    auditCalls.push({ path, atMs: Date.now() });
    return new Promise((resolve) => {
      setTimeout(() => {
        server.nowMs = Date.now();
        void answerLedgerHttp(server, path, parsed.searchParams, request.body === undefined ? null : JSON.parse(request.body as string)).then((answer) => {
          resolve(new Response(answer.body === undefined ? null : JSON.stringify(answer.body), { status: answer.status }));
        });
      }, SERVER_MS);
    });
  };
  return workerOrderAudit({ baseUrl: "https://audit.synthetic.test", fetch, setTimer: (run, ms) => setTimeout(run, ms), clearTimer: (handle) => clearTimeout(handle as number) });
};

const deps: CrossDeps = {
  engine: (nowMs) => {
    const engine = new EngineHandle(nowMs, 5_000);
    engines.push(engine);
    return engine;
  },
  advance: (ms) => vi.advanceTimersByTimeAsync(ms).then(() => undefined),
  workerAudit: auditOver,
  brokerMs: BROKER_MS,
};

beforeEach(() => {
  vi.spyOn(crypto.subtle, "digest").mockImplementation(() => Promise.resolve(new Uint8Array(32).fill(3).buffer));
  vi.useFakeTimers({ now: CROSS_START_MS, toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
});

afterEach(() => {
  for (const run of runs.splice(0)) run.dispose();
  vi.clearAllTimers();
  for (const engine of engines.splice(0)) engine.free();
  auditCalls.splice(0);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function started(): Promise<CrossRun> {
  const run = new CrossRun(1, deps);
  runs.push(run);
  run.net.weather = "calm";
  run.kiwoom.weather = "calm";
  await deps.advance(2_000);
  return run;
}

function timed<T>(work: Promise<T>) {
  const seen: { atMs: number | null; value: T | null } = { atMs: null, value: null };
  void work.then((value) => {
    seen.atMs = Date.now();
    seen.value = value;
  });
  return seen;
}

async function until(done: () => boolean, limitMs: number): Promise<void> {
  for (let passed = 0; !done() && passed < limitMs; passed += STEP_MS) await deps.advance(STEP_MS);
}

async function resting(run: CrossRun, count: number): Promise<string[]> {
  const numbers = Array.from({ length: count }, (_, index) => run.kiwoom.create(null, index + 1).orderNo);
  await deps.advance(10_000);
  const listed = timed(run.tab.orders.openOrders(CROSS_REF));
  await until(() => listed.value !== null, 3_000);
  expect(listed.value?.orders).toHaveLength(count);
  await deps.advance(1_000);
  return numbers;
}

const acceptedCount = (commands: readonly { value: OrderCommand | null }[]): number => commands.filter((command) => command.value?.state === "accepted").length;

async function cancelAll(count: number) {
  const run = await started();
  const numbers = await resting(run, count);
  auditCalls.splice(0);
  run.kiwoom.writes.splice(0);
  const lookups = run.kiwoom.lookupCalls;
  const pressedAt = Date.now();
  const commands = numbers.map((orderNo, index) => timed(run.tab.orders.cancel({ account: CROSS_REF, commandId: "cancel-timing-" + String(index).padStart(4, "0") + "-pad", orderNo })));
  await until(() => commands.every((command) => command.atMs !== null), 20_000);
  const doneMs = Math.max(...commands.map((command) => command.atMs!)) - pressedAt;
  const writes = run.kiwoom.writes.map((write) => write.atMs - pressedAt);
  await deps.advance(2_000);
  const calls = (...paths: FakeHttpPath[]) => auditCalls.filter((call) => paths.includes(call.path)).length;
  const measured = { doneMs, accepted: acceptedCount(commands), writes, lookups: run.kiwoom.lookupCalls - lookups, intents: calls("intent", "intents"), results: calls("result", "results"), marks: calls("send-started"), total: auditCalls.length };
  return { run, measured };
}

describe("탭에서 엔진까지 취소 시간 (증권사 120ms·서버 60ms)", () => {
  test("걸린 주문 10건 모두 취소", async () => {
    const { run, measured } = await cancelAll(10);
    console.info("cancel10 " + JSON.stringify(measured));
    expect(measured.accepted).toBe(10);
    expect(measured.writes).toHaveLength(10);
    expect(measured.doneMs).toBeLessThanOrEqual(1_500);
    expect(measured.intents).toBeLessThanOrEqual(2);
    expect(measured.results).toBeLessThanOrEqual(4);
    expect(run.violations).toEqual([]);
  });

  test("걸린 주문 5건 모두 취소", async () => {
    const { measured } = await cancelAll(5);
    console.info("cancel5 " + JSON.stringify(measured));
    expect(measured.accepted).toBe(5);
    expect(measured.doneMs).toBeLessThanOrEqual(400);
  });

  test("주문 10건 뒤 1.0초에 거두기와 이어서 취소", async () => {
    const run = await started();
    const keys = Array.from({ length: 10 }, (_, index) => "burst-timing-" + String(index).padStart(4, "0") + "-pad");
    run.kiwoom.writes.splice(0);
    auditCalls.splice(0);
    const pressedAt = Date.now();
    const placed: { value: OrderCommand | null; atMs: number | null }[] = [];
    for (const [index, key] of keys.entries()) {
      run.kiwoom.keyOfQuantity.set(index + 1, key);
      placed.push(timed(run.tab.orders.place({ account: CROSS_REF, commandId: key, code: "005930", side: "buy", quantity: index + 1, price: PRICE, venue: "krx", confirmHighValue: false })));
      await deps.advance(100);
    }
    const cancelAt = Date.now();
    const withdraw = (key: string) => run.tab.withdraw(key);
    for (const [index, key] of keys.entries()) if (placed[index]!.value === null) withdraw(key);
    const cancels: { value: OrderCommand | null; atMs: number | null }[] = [];
    const chained = new Set<number>();
    await until(() => {
      for (const [index, order] of placed.entries()) {
        if (chained.has(index) || order.value?.state !== "accepted") continue;
        chained.add(index);
        cancels.push(timed(run.tab.orders.cancel({ account: CROSS_REF, commandId: "burst-cancel-" + String(index).padStart(4, "0") + "-pad", orderNo: order.value.orderNo! })));
      }
      return placed.every((order) => order.atMs !== null) && cancels.every((cancel) => cancel.atMs !== null);
    }, 20_000);
    const doneMs = Math.max(...[...placed, ...cancels].map((command) => command.atMs!)) - cancelAt;
    await deps.advance(2_000);
    const measured = {
      doneMs,
      sinceFirstPressMs: doneMs + (cancelAt - pressedAt),
      placed: acceptedCount(placed),
      withdrawn: placed.filter((order) => order.value?.state === "rejected").length,
      cancelled: acceptedCount(cancels),
      writes: run.kiwoom.writes.length,
      audit: auditCalls.filter((call) => call.path !== "ledger").length,
      open: run.server.snapshot().open.length,
    };
    console.info("burst " + JSON.stringify(measured));
    expect(measured.placed + measured.withdrawn).toBe(10);
    expect(measured.cancelled).toBe(measured.placed);
    expect(measured.writes).toBe(measured.placed + measured.cancelled);
    expect(measured.writes).toBeLessThanOrEqual(10);
    expect(measured.doneMs).toBeLessThanOrEqual(1_500);
    expect(measured.open).toBe(0);
    expect(run.violations).toEqual([]);
  });
});
