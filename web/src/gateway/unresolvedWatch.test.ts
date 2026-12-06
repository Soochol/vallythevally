import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OrderUnresolvedList } from "../api/generated/contract/OrderUnresolvedList";
import { useUnresolvedStore } from "../features/order/unresolved";
import type { EngineOrderEvent } from "../vault/engine/types";
import { fetchUnresolvedList, watchUnresolved } from "./unresolvedWatch";

const KEY = "order-key-0000000001";
const target = { broker: "kiwoom", brokerAccount: "5000000100" } as const;
const place = { type: "place", target, symbol: "005930", side: "buy", venue: "krx", price: { kind: "limit", price: 71_500 }, quantity: 3 } as const;
const listing = (...keys: string[]): OrderUnresolvedList => ({ orders: keys.map((key) => ({ idempotencyKey: key, command: place, atMs: 1 })), claimed: [] });

function rig(lists: (OrderUnresolvedList | null)[]) {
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
