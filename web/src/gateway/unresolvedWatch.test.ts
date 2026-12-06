import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OrderUnresolvedList } from "../api/generated/contract/OrderUnresolvedList";
import { useUnresolvedStore } from "../features/order/unresolved";
import type { EngineOrderEvent } from "../vault/engine/types";
import { fetchUnresolvedList, type OpenOrdersPayload, postOrderResult, watchUnresolved } from "./unresolvedWatch";

const KEY = "order-key-0000000001";
const target = { broker: "kiwoom", brokerAccount: "5000000100" } as const;
const place = { type: "place", target, symbol: "005930", side: "buy", venue: "krx", price: { kind: "limit", price: 71_500 }, quantity: 3 } as const;
const listing = (...keys: string[]): OrderUnresolvedList => ({ orders: keys.map((key) => ({ idempotencyKey: key, command: place, atMs: 1 })), claimed: [] });

function rig(lists: (OpenOrdersPayload | null)[]) {
  let handler: (event: EngineOrderEvent) => void = () => undefined;
  const fetchList = vi.fn(() => Promise.resolve(lists.shift() ?? null));
  const watch = watchUnresolved({ events: (next) => ((handler = next), () => undefined), fetchList });
  return { watch, fetchList, emit: (event: EngineOrderEvent) => handler(event) };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const stage = (key = KEY) => useUnresolvedStore.getState().lines[key]?.stage;

beforeEach(() => useUnresolvedStore.getState().reset());
afterEach(() => useUnresolvedStore.getState().reset());

test("시작할 때 서버 목록을 한 번 읽어 다른 탭·기기·재기동의 결과 모름 주문을 줄로 만든다", async () => {
  const r = rig([listing(KEY)]);
  await flush();
  expect(r.fetchList).toHaveBeenCalledTimes(1);
  expect(stage()).toBe("checking");
});

test("모르는 키의 결과 모름 사건은 목록을 다시 읽고 이미 아는 키는 읽지 않는다", async () => {
  const r = rig([null, listing(KEY)]);
  await flush();
  r.emit({ type: "order_unresolved", key: KEY });
  await flush();
  expect(r.fetchList).toHaveBeenCalledTimes(2);
  expect(stage()).toBe("checking");
  r.emit({ type: "order_unresolved", key: KEY });
  await flush();
  expect(r.fetchList).toHaveBeenCalledTimes(2);
});

test("워커가 서버에서 풀린 줄을 알리면 결과를 지어내지 않고 줄을 걷어 울타리를 풀며, 늦게 온 목록으로 되살리지 않는다", async () => {
  const r = rig([listing(KEY), listing(KEY)]);
  await flush();
  r.emit({ type: "order_outside_engine", key: KEY });
  expect(stage()).toBe("outside");
  r.emit({ type: "order_cleared", key: KEY });
  expect(useUnresolvedStore.getState().lines[KEY]).toBeUndefined();
  await r.watch.refresh();
  expect(useUnresolvedStore.getState().lines[KEY]).toBeUndefined();
});

test("읽는 동안의 요청은 하나로 합친다", async () => {
  const r = rig([null, listing(KEY)]);
  await flush();
  r.emit({ type: "order_unresolved", key: KEY });
  r.emit({ type: "order_unresolved", key: "order-key-0000000002" });
  await flush();
  expect(r.fetchList).toHaveBeenCalledTimes(2);
});

test("수동 사건과 확정 사건이 줄의 단계를 바꾸고, 확정한 키는 늦게 온 목록으로 되살아나지 않는다", async () => {
  const r = rig([listing(KEY), listing(KEY)]);
  await flush();
  r.emit({ type: "order_manual", key: KEY });
  expect(stage()).toBe("manual");
  r.emit({ type: "order_resolved", key: KEY, orderNo: "0000555", by: "user" });
  expect(useUnresolvedStore.getState().lines[KEY]).toMatchObject({ stage: "resolved", orderNo: "0000555", by: "user" });
  useUnresolvedStore.getState().dismiss(KEY);
  r.emit({ type: "order_unresolved", key: KEY });
  await flush();
  expect(stage()).toBeUndefined();
});

test("읽기 실패는 줄을 건드리지 않고 목록 읽기는 실패를 null로 돌려준다", async () => {
  rig([null]);
  await flush();
  expect(useUnresolvedStore.getState().lines).toEqual({});
  expect(await fetchUnresolvedList(() => Promise.reject(new Error("offline")))).toBeNull();
  expect(await fetchUnresolvedList(() => Promise.resolve({ ok: false, json: () => Promise.resolve({}) }))).toBeNull();
  expect(await fetchUnresolvedList(() => Promise.resolve({ ok: true, json: () => Promise.resolve(listing(KEY)) }))).toEqual(listing(KEY));
});

test("멈추면 사건 구독을 푼다", () => {
  const stopped = vi.fn();
  const watch = watchUnresolved({ events: () => stopped, fetchList: () => Promise.resolve(null) });
  watch.stop();
  expect(stopped).toHaveBeenCalledTimes(1);
});

test("늦은 order_result 방송은 확인 중 줄을 주문됨·주문되지 않음으로 풀고 unknown(수동 필요)은 유지한다", async () => {
  const r = rig([listing(KEY)]);
  await flush();
  expect(stage()).toBe("checking");

  r.emit({ type: "order_result", key: KEY, outcome: { status: "err", error: { code: "unknown", manualActionRequired: true } } });
  expect(stage()).toBe("checking");

  r.emit({ type: "order_result", key: KEY, outcome: { status: "ok", reply: { type: "order_accepted", orderNo: "0000888", duplicate: false } } });
  expect(useUnresolvedStore.getState().lines[KEY]).toMatchObject({ stage: "resolved", orderNo: "0000888", by: "probe" });

  const other = "order-key-0000000009";
  r.emit({ type: "order_unresolved", key: other, command: place });
  expect(r.fetchList).toHaveBeenCalledTimes(1);
  expect(stage(other)).toBe("checking");
  r.emit({ type: "order_result", key: other, outcome: { status: "err", error: { code: "business_rejected", manualActionRequired: false } } });
  expect(useUnresolvedStore.getState().lines[other]).toMatchObject({ stage: "resolved", orderNo: null, by: "probe" });
});

test("order_outside_engine 사건과 앱·게이트웨이 출처 목록은 밖 주문 단계가 된다", async () => {
  const other = "order-key-0000000010";
  const r = rig([{ orders: [{ origin: "app", idempotencyKey: KEY, command: place, atMs: 1 }], claimed: [] }]);
  await flush();
  expect(stage(KEY)).toBe("outside");

  r.emit({ type: "order_unresolved", key: other, command: place });
  expect(stage(other)).toBe("checking");
  r.emit({ type: "order_outside_engine", key: other });
  expect(stage(other)).toBe("outside");
});

test("postOrderResult는 서명된 결과 요청을 credentials include로 보내고 device_key_required면 한 번 묶고 다시 보낸다", async () => {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  let attempt = 0;
  const bound = vi.fn(() => Promise.resolve());
  const fakeFetch = ((url: string, init?: RequestInit) => {
    calls.push({ url, init });
    attempt += 1;
    if (attempt === 1) return Promise.resolve(new Response(JSON.stringify({ code: "device_key_required" }), { status: 403 }));
    return Promise.resolve(new Response(null, { status: 204 }));
  }) as unknown as typeof fetch;
  const req = {
    idempotencyKey: KEY,
    result: { result: "resolved" as const, by: "user" as const },
    resolution: { deviceKey: "D".repeat(43), idempotencyKey: KEY, signedAtMs: 1_764_460_800_000, signature: "S".repeat(86) },
  };
  expect(await postOrderResult(req, fakeFetch, bound)).toBe(true);
  expect(bound).toHaveBeenCalledTimes(1);
  expect(calls).toHaveLength(2);
  expect(calls[0]!.url).toBe("/v1/orders/result");
  expect(calls[0]!.init).toMatchObject({ method: "POST", credentials: "include" });
  expect(JSON.parse(String(calls[0]!.init?.body))).toEqual(req);
  expect(await postOrderResult(req, (() => Promise.resolve(new Response(null, { status: 500 }))) as unknown as typeof fetch)).toBe(false);
});

test("postOrderResult는 서버가 주는 409 device_key_required에도 기기 키를 묶고 다시 보내며, 이미 다른 결과가 기록된 409 result_conflict는 끝난 것으로 본다", async () => {
  const req = {
    idempotencyKey: KEY,
    result: { result: "resolved" as const, by: "user" as const },
    resolution: { deviceKey: "D".repeat(43), idempotencyKey: KEY, signedAtMs: 1_764_460_800_000, signature: "S".repeat(86) },
  };
  let attempt = 0;
  const bound = vi.fn(() => Promise.resolve());
  const unbound = (() => {
    attempt += 1;
    return Promise.resolve(attempt === 1 ? new Response(JSON.stringify({ code: "device_key_required" }), { status: 409 }) : new Response(null, { status: 204 }));
  }) as unknown as typeof fetch;
  expect(await postOrderResult(req, unbound, bound)).toBe(true);
  expect(bound).toHaveBeenCalledTimes(1);
  expect(attempt).toBe(2);
  const conflict = (() => Promise.resolve(new Response(JSON.stringify({ code: "result_conflict" }), { status: 409 }))) as unknown as typeof fetch;
  expect(await postOrderResult(req, conflict, bound)).toBe(true);
  const pending = (() => Promise.resolve(new Response(JSON.stringify({ code: "unknown_pending" }), { status: 409 }))) as unknown as typeof fetch;
  expect(await postOrderResult(req, pending, bound)).toBe(false);
});
