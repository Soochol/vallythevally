// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { OrderChange } from "../../api/generated/contract/OrderChange";
import type { OrderEvent } from "../../api/generated/contract/OrderEvent";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { fillWindowSeconds } from "../../journal/replayFills";
import { windowId } from "../../layout/kinds";
import { DEFAULT_PLAYBACK_PREFS, type GroupReplay } from "../../stores/replay";
import { groupKey } from "../order/orderRules";
import { FILL_GHOST_MS } from "../order/useFilledGhosts";
import { REPLAY_GHOST_GATE_OFF, type ReplayGhostGate, replayGhostGateOf, useLadderOrders } from "./useLadderOrders";
import type { FillAccount, ReplayMoment } from "./useReplayFills";

const state = vi.hoisted(() => ({ events: null as readonly OrderEvent[] | null }));

vi.mock("./useReplayFills", () => ({
  useReplayDayOrderEvents: (_code: SymbolCode, date: string | null, account: FillAccount | null) =>
    date === null || account === null ? null : state.events,
}));

afterEach(() => {
  vi.useRealTimers();
  state.events = null;
});

const CODE = "005930" as SymbolCode;
const ACCOUNT: FillAccount = { ref: "a", broker: "kiwoom" };
const DAY_START_MS = Date.UTC(2026, 10, 8, 15, 0, 0);
const atMs = (secondOfDay: number) => DAY_START_MS + secondOfDay * 1000;
const momentAt = (secondOfDay: number, date = "20261109"): ReplayMoment => ({ date, today: "20261109", secondOfDay });
const tickGate = (seekSeq: number | null = 1, speed = 1): ReplayGhostGate => ({
  kind: "tick",
  seekSeq,
  maxStepSeconds: fillWindowSeconds(speed),
});
const orderEvent = (orderNo: string, side: OrderEvent["side"], secondOfDay: number, change: OrderChange): OrderEvent => ({
  orderNo,
  symbol: CODE,
  side,
  atMs: atMs(secondOfDay),
  change,
});

test("앞으로 나아가며 미체결 주문이 체결로 사라지면 900ms 동안 고스트가 뜬 뒤 사라진다", () => {
  vi.useFakeTimers();
  state.events = [
    orderEvent("001", "buy", 33_000, { type: "placed", price: 70_000, quantity: 5 }),
    orderEvent("001", "buy", 33_002, { type: "filled", price: 70_000, quantity: 5 }),
  ];
  const { result, rerender } = renderHook(
    ({ moment, gate }) => useLadderOrders(CODE, moment, ACCOUNT, gate),
    { initialProps: { moment: momentAt(33_001) as ReplayMoment | null, gate: tickGate(1, 1) } },
  );
  const key = groupKey("buy", 70_000);
  expect(result.current.groups?.get(key)?.quantity).toBe(5);
  expect(result.current.ghosts.size).toBe(0);

  rerender({ moment: momentAt(33_002), gate: tickGate(1, 1) });
  expect(result.current.groups?.has(key)).toBe(false);
  expect(result.current.ghosts.get(key)).toMatchObject({ side: "buy", price: 70_000, quantity: 5 });

  act(() => {
    vi.advanceTimersByTime(FILL_GHOST_MS - 1);
  });
  expect(result.current.ghosts.has(key)).toBe(true);

  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(result.current.ghosts.size).toBe(0);
});

test("취소나 부분 체결 뒤 취소, 같은 가격 잔여 주문이 남았을 때는 고스트를 띄우지 않는다", () => {
  vi.useFakeTimers();
  state.events = [
    orderEvent("001", "buy", 33_000, { type: "placed", price: 70_000, quantity: 5 }),
    orderEvent("001", "buy", 33_002, { type: "withdrawn", quantity: 5 }),
    orderEvent("002", "sell", 33_000, { type: "placed", price: 70_100, quantity: 4 }),
    orderEvent("002", "sell", 33_001, { type: "filled", price: 70_100, quantity: 2 }),
    orderEvent("002", "sell", 33_002, { type: "withdrawn", quantity: 2 }),
    orderEvent("003", "buy", 33_000, { type: "placed", price: 69_900, quantity: 3 }),
    orderEvent("004", "buy", 33_000, { type: "placed", price: 69_900, quantity: 4 }),
    orderEvent("003", "buy", 33_002, { type: "filled", price: 69_900, quantity: 3 }),
  ];
  const { result, rerender } = renderHook(
    ({ moment }) => useLadderOrders(CODE, moment, ACCOUNT, tickGate(1, 1)),
    { initialProps: { moment: momentAt(33_000) as ReplayMoment | null } },
  );
  rerender({ moment: momentAt(33_002) });
  expect(result.current.ghosts.size).toBe(0);
  expect(result.current.groups?.get(groupKey("buy", 69_900))?.quantity).toBe(4);
});

test("탐색 단계(gate off)에서는 1초 앞으로 이동해도 고스트를 띄우지 않고 떠 있던 고스트를 즉시 비운다", () => {
  vi.useFakeTimers();
  state.events = [
    orderEvent("001", "buy", 33_000, { type: "placed", price: 70_000, quantity: 5 }),
    orderEvent("001", "buy", 33_002, { type: "filled", price: 70_000, quantity: 5 }),
    orderEvent("002", "sell", 33_002, { type: "placed", price: 70_100, quantity: 4 }),
    orderEvent("002", "sell", 33_003, { type: "filled", price: 70_100, quantity: 4 }),
  ];
  const { result, rerender } = renderHook(
    ({ moment, gate }) => useLadderOrders(CODE, moment, ACCOUNT, gate),
    { initialProps: { moment: momentAt(33_001) as ReplayMoment | null, gate: REPLAY_GHOST_GATE_OFF as ReplayGhostGate } },
  );
  rerender({ moment: momentAt(33_002), gate: REPLAY_GHOST_GATE_OFF });
  expect(result.current.ghosts.size).toBe(0);

  rerender({ moment: momentAt(33_001), gate: tickGate(1, 1) });
  rerender({ moment: momentAt(33_002), gate: tickGate(1, 1) });
  expect(result.current.ghosts.has(groupKey("buy", 70_000))).toBe(true);

  rerender({ moment: momentAt(33_003), gate: REPLAY_GHOST_GATE_OFF });
  expect(result.current.ghosts.size).toBe(0);
});

test("seekSeq가 바뀌는 명시 탐색은 짧은 전진 점프와 고속 배속에서도 고스트를 막고 기존 고스트를 비운다", () => {
  vi.useFakeTimers();
  state.events = [
    orderEvent("001", "buy", 33_000, { type: "placed", price: 70_000, quantity: 5 }),
    orderEvent("001", "buy", 33_002, { type: "filled", price: 70_000, quantity: 5 }),
    orderEvent("002", "sell", 33_002, { type: "placed", price: 70_100, quantity: 6 }),
    orderEvent("002", "sell", 33_004, { type: "filled", price: 70_100, quantity: 6 }),
    orderEvent("003", "buy", 33_010, { type: "placed", price: 69_900, quantity: 2 }),
    orderEvent("003", "buy", 33_020, { type: "filled", price: 69_900, quantity: 2 }),
  ];
  const { result, rerender } = renderHook(
    ({ moment, gate }) => useLadderOrders(CODE, moment, ACCOUNT, gate),
    { initialProps: { moment: momentAt(33_001) as ReplayMoment | null, gate: tickGate(1, 1) } },
  );
  rerender({ moment: momentAt(33_002), gate: tickGate(1, 1) });
  expect(result.current.ghosts.has(groupKey("buy", 70_000))).toBe(true);

  rerender({ moment: momentAt(33_004), gate: tickGate(2, 1) });
  expect(result.current.ghosts.size).toBe(0);

  rerender({ moment: momentAt(33_010), gate: tickGate(3, 30) });
  rerender({ moment: momentAt(33_020), gate: tickGate(4, 30) });
  expect(result.current.ghosts.size).toBe(0);
});

test("seekSeq가 같은 stepTick 전진은 1배속에서 3초보다 긴 공백을 넘어도 고스트를 띄운다", () => {
  vi.useFakeTimers();
  state.events = [
    orderEvent("001", "buy", 33_000, { type: "placed", price: 70_000, quantity: 5 }),
    orderEvent("001", "buy", 33_006, { type: "filled", price: 70_000, quantity: 5 }),
  ];
  const { result, rerender } = renderHook(
    ({ moment, gate }) => useLadderOrders(CODE, moment, ACCOUNT, gate),
    { initialProps: { moment: momentAt(33_001) as ReplayMoment | null, gate: tickGate(1, 1) } },
  );
  rerender({ moment: momentAt(33_006), gate: tickGate(1, 1) });
  expect(result.current.ghosts.get(groupKey("buy", 70_000))).toMatchObject({ side: "buy", price: 70_000, quantity: 5 });
});

test("되감기·seekSeq 없는 큰 점프·범위 변경·복기 종료 시에는 고스트를 띄우지 않고 떠 있던 고스트도 즉시 비운다", () => {
  vi.useFakeTimers();
  state.events = [
    orderEvent("001", "buy", 33_000, { type: "placed", price: 70_000, quantity: 5 }),
    orderEvent("001", "buy", 33_002, { type: "filled", price: 70_000, quantity: 5 }),
    orderEvent("002", "sell", 33_010, { type: "placed", price: 70_100, quantity: 6 }),
    orderEvent("002", "sell", 33_020, { type: "filled", price: 70_100, quantity: 6 }),
  ];
  const { result, rerender } = renderHook(
    ({ moment, account, gate }) => useLadderOrders(CODE, moment, account, gate),
    { initialProps: { moment: momentAt(33_001) as ReplayMoment | null, account: ACCOUNT as FillAccount | null, gate: tickGate(null, 1) } },
  );
  const buyKey = groupKey("buy", 70_000);

  rerender({ moment: momentAt(33_002), account: ACCOUNT, gate: tickGate(null, 1) });
  expect(result.current.ghosts.has(buyKey)).toBe(true);

  rerender({ moment: momentAt(33_001), account: ACCOUNT, gate: tickGate(null, 1) });
  expect(result.current.ghosts.size).toBe(0);

  rerender({ moment: momentAt(33_002), account: ACCOUNT, gate: tickGate(null, 1) });
  expect(result.current.ghosts.has(buyKey)).toBe(true);

  rerender({ moment: momentAt(33_020), account: ACCOUNT, gate: tickGate(null, 1) });
  expect(result.current.ghosts.size).toBe(0);

  rerender({ moment: momentAt(33_012), account: ACCOUNT, gate: tickGate(null, 10) });
  rerender({ moment: momentAt(33_020), account: ACCOUNT, gate: tickGate(null, 10) });
  expect(result.current.ghosts.has(groupKey("sell", 70_100))).toBe(true);

  rerender({ moment: momentAt(33_020), account: { ref: "b", broker: "kiwoom" }, gate: tickGate(null, 10) });
  expect(result.current.ghosts.size).toBe(0);

  rerender({ moment: momentAt(33_001), account: ACCOUNT, gate: tickGate(1, 1) });
  rerender({ moment: momentAt(33_002), account: ACCOUNT, gate: tickGate(1, 1) });
  expect(result.current.ghosts.has(buyKey)).toBe(true);

  rerender({ moment: null, account: ACCOUNT, gate: tickGate(1, 1) });
  expect(result.current.ghosts.size).toBe(0);
});

test("replayGhostGateOf는 틱 복기에서만 seekSeq와 최대 창을 연다", () => {
  const explore: GroupReplay = {
    key: "link:a",
    barCellId: windowId("cell-0"),
    symbol: CODE,
    prefs: DEFAULT_PLAYBACK_PREFS,
    touched: 1,
    phase: { kind: "explore", pointed: null },
  };
  expect(replayGhostGateOf(null)).toEqual({ kind: "off" });
  expect(replayGhostGateOf(explore)).toEqual({ kind: "off" });
  expect(
    replayGhostGateOf({
      ...explore,
      phase: {
        kind: "tick",
        runId: 1,
        target: { date: "20261109", start: { kind: "dayStart" }, autoPlay: false },
        load: { kind: "ready" },
        session: null,
        engine: null,
        isArchive: false,
        control: { playing: true, buffering: false, mode: { kind: "time", speed: 10, skipIdleMs: null }, activeSecond: 33_000, loadedSpanCount: 1, seekSeq: 4 },
      },
    }),
  ).toEqual({ kind: "tick", seekSeq: 4, maxStepSeconds: fillWindowSeconds(10) });
});
