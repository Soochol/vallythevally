// @vitest-environment happy-dom
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CROSS_REF, CROSS_START_MS, CrossRun, type CrossDeps } from "../../vault/engine/orderCrossRig";
import { EngineHandle, initSync } from "../../wasm/engine/engine.js";
import type { CurrentAccount } from "./orderAccount";
import { groupWithPending, planCancel } from "./orderRules";
import { pendingWrites } from "./pendingWrites";
import { useOrderWrites } from "./useOrderWrites";

const gatewayHolder = vi.hoisted(() => ({ orders: null as unknown }));
vi.mock("../../orders/start", () => ({ ordersRuntime: () => (gatewayHolder.orders === null ? null : { orders: gatewayHolder.orders }) }));

const BROKER_MS = 120;
const SERVER_LEG_MS = 30;
const RIG_BROKER_MS: Readonly<Record<string, number>> = { au10001: 5, ka00001: 5, kt10000: 15, kt10001: 15, ka10075: 20, kt10002: 5, kt10003: 5 };
const PRICE = 70_000;
const CODE = "005930";
const ACCOUNT_INFO: CurrentAccount = { keyId: "k1", broker: "kiwoom", brokerTag: null, state: "on", ref: CROSS_REF, tail: "00", message: "" };

initSync({ module: readFileSync("src/wasm/engine/engine_bg.wasm") });

function steadyDigest(data: BufferSource): ArrayBuffer {
  const bytes = new Uint8Array(data as ArrayBuffer);
  const out = new Uint32Array(8);
  out.forEach((_, lane) => {
    out[lane] = bytes.reduce((hash, byte) => Math.imul(hash ^ byte, 0x01000193) >>> 0, 0x811c9dc5 + lane);
  });
  return out.buffer;
}

const engines: EngineHandle[] = [];
const runs: CrossRun[] = [];
const deps: CrossDeps = {
  engine: (nowMs) => {
    const engine = new EngineHandle(nowMs, 5_000);
    engines.push(engine);
    return engine;
  },
  advance: (ms) => vi.advanceTimersByTimeAsync(ms).then(() => undefined),
};

beforeEach(() => {
  vi.spyOn(crypto.subtle, "digest").mockImplementation((_algorithm, data) => Promise.resolve(steadyDigest(data)));
  vi.useFakeTimers({ now: CROSS_START_MS, toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
});

afterEach(() => {
  for (const run of runs.splice(0)) run.dispose();
  vi.clearAllTimers();
  for (const engine of engines.splice(0)) engine.free();
  gatewayHolder.orders = null;
  pendingWrites.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const advance = (ms: number) => act(() => deps.advance(ms));

interface Sent {
  readonly api: string;
  readonly at: number;
}

async function rig() {
  const run = new CrossRun(1, deps);
  runs.push(run);
  const sent: Sent[] = [];
  const base = run.kiwoom.fetch;
  run.kiwoom.fetch = (url, init) => {
    const api = init.headers["api-id"] ?? "";
    sent.push({ api, at: Date.now() });
    return base(url, init).then(async (response) => {
      await sleep(BROKER_MS - (RIG_BROKER_MS[api] ?? 5));
      if (api === "kt10003") {
        const original = (JSON.parse(init.body ?? "{}") as { orig_ord_no?: string }).orig_ord_no;
        const index = run.kiwoom.orders.findIndex((order) => order.orderNo === original);
        if (index >= 0) run.kiwoom.orders.splice(index, 1);
      }
      return response;
    });
  };
  run.net.call = (async <T,>(_timeoutMs: number, effect: () => Promise<T>, _failed: T, delivered?: (value: T) => void) => {
    await sleep(SERVER_LEG_MS);
    const value = await effect();
    await sleep(SERVER_LEG_MS);
    delivered?.(value);
    return value;
  }) as typeof run.net.call;
  await run.start();
  run.net.weather = "calm";
  run.kiwoom.weather = "calm";
  gatewayHolder.orders = run.tab.orders;
  return { run, sent };
}

async function listed(run: CrossRun) {
  const reading = run.tab.orders.openOrders(CROSS_REF);
  await deps.advance(2_000);
  return (await reading).orders;
}

function mount(openOrders: Awaited<ReturnType<typeof listed>>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children);
  const view = renderHook(() => useOrderWrites(ACCOUNT_INFO, CODE, "krx", "order-timing"), { wrapper });
  return {
    writes: () => view.result.current,
    cancelAll: () => {
      const writes = pendingWrites.snapshot();
      const plan = planCancel({ groups: groupWithPending(openOrders, writes, CODE) }, writes, CODE, [{ side: "buy", price: PRICE }]);
      if (plan.kind === "ready") view.result.current.cancelPrices(plan.targets);
      return plan.kind;
    },
    done: () => {
      view.unmount();
      client.clear();
    },
  };
}

async function until(reached: () => boolean, limitMs = 20_000): Promise<number> {
  const from = Date.now();
  while (!reached() && Date.now() - from < limitMs) await advance(10);
  expect(reached()).toBe(true);
  return Date.now() - from;
}

async function cancelAllResting(count: number) {
  const { run, sent } = await rig();
  for (let index = 0; index < count; index += 1) run.kiwoom.create(null, 1);
  const open = await listed(run);
  expect(open).toHaveLength(count);
  await deps.advance(6_000);
  const view = mount(open);
  sent.length = 0;
  const startedAt = Date.now();
  act(() => void view.cancelAll());
  await until(() => view.writes().status?.text === `취소 접수 · ${count}건`);
  const doneMs = Date.now() - startedAt;
  const cancels = sent.filter((call) => call.api === "kt10003").map((call) => call.at - startedAt);
  const queries = sent.filter((call) => call.api === "ka10075").length;
  view.done();
  return { doneMs, cancels, queries };
}

test("걸린 주문 5건 모두 취소는 쓰기 창 하나 안에 끝난다", async () => {
  const measured = await cancelAllResting(5);
  console.info("[measure] cancel-all 5", JSON.stringify(measured));
  expect(measured.cancels).toHaveLength(5);
  expect(measured.doneMs).toBeLessThanOrEqual(700);
});

test("걸린 주문 10건 모두 취소는 쓰기 창 두 개로 끝난다", async () => {
  const measured = await cancelAllResting(10);
  console.info("[measure] cancel-all 10", JSON.stringify(measured));
  expect(measured.cancels).toHaveLength(10);
  expect(measured.doneMs).toBeLessThanOrEqual(1_800);
});

async function cancelAllWhilePlacing(count: number, pressAfterMs: number) {
  const { run, sent } = await rig();
  await deps.advance(6_000);
  const view = mount([]);
  sent.length = 0;
  const placedAt = Date.now();
  act(() => {
    for (let index = 0; index < count; index += 1) view.writes().place({ side: "buy", price: PRICE, quantity: 1, confirmHighValue: false, listedWhenIn: 0, requiredAmount: PRICE * 1 });
  });
  await advance(pressAfterMs);
  const pressedAt = Date.now();
  let accepted = false;
  await until(() => {
    if (!accepted) act(() => void (accepted = view.cancelAll() === "ready"));
    return accepted;
  });
  const refusedForMs = Date.now() - pressedAt;
  const writesAt = (api: string) => sent.filter((call) => call.api === api).map((call) => call.at - placedAt);
  await until(() => view.writes().queued === 0 && writesAt("kt10003").length > 0 && run.kiwoom.orders.every((order) => order.quantity === 0));
  const doneMs = Date.now() - pressedAt;
  const status = view.writes().status?.text;
  const measured = { doneMs, refusedForMs, places: writesAt("kt10000"), cancels: writesAt("kt10003"), status };
  view.done();
  return measured;
}

test("신규 10건을 보내고 1초 뒤의 모두 취소는 거절 없이 남는 주문을 없앤다", async () => {
  const measured = await cancelAllWhilePlacing(10, 1_000);
  console.info("[measure] place 10 then cancel-all", JSON.stringify(measured));
  expect(measured.refusedForMs).toBe(0);
  expect(measured.places).toHaveLength(5);
  expect(measured.cancels).toHaveLength(5);
  expect(measured.status).toContain("보내지 않음 · 5건");
});

