// @vitest-environment happy-dom
import { act, screen, waitFor } from "@testing-library/react";
import type { RefObject } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Period } from "../../api/generated/Period";
import type { ChartController } from "../../chart/ChartController";
import type { FillMarkSet, FillMarkSource } from "../../chart/fillMarks";
import { barInterval } from "../../chart/crosshairSync";
import type { FillClock, ReplayFill } from "../../journal/replayFills";
import { windowId } from "../../layout/kinds";
import type { ReplayEngine, ReplayEngineFrame } from "../../replay/replayEngine";
import { kstMidnightUnix, type ReplaySession } from "../../replay/replayModel";
import { SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
import { PHONE_SCOPE_KEY, type ReplayScopeKey, useReplayStore } from "../../stores/replay";
import { useLayoutStore } from "../../stores/layout";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { resetReplayStores } from "../../test/replayFixtures";
import { registerPhoneSurface } from "../surface/surfacePort";
import type { FillAccount } from "../replay-fills/useReplayFills";
import { ChartReplayFills } from "./ChartReplayFills";

const mocks = vi.hoisted(() => ({
  fills: [] as readonly ReplayFill[],
  clock: "fill" as FillClock,
  dayFills: vi.fn(),
  orderAccount: vi.fn(),
  account: { ref: "acct-1" as string | null, broker: "kiwoom" as "kiwoom" | "kis" },
}));

vi.mock("../replay-fills/useReplayFills", () => ({
  useReplayDayFills: (...args: unknown[]) => {
    mocks.dayFills(...args);
    return { fills: mocks.fills, clock: mocks.clock };
  },
  useReplayHolding: () => null,
}));

vi.mock("../order/useOrderAccount", () => ({
  useOrderWindowAccount: () => {
    mocks.orderAccount();
    return { accounts: [], current: { ref: mocks.account.ref, broker: mocks.account.broker }, fallback: "none" };
  },
}));

vi.mock("../../chart/fillMarks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../chart/fillMarks")>()),
  fillMarksExtension: (source: FillMarkSource) => source,
}));

const SYMBOL = "005930";
const DATE = "20261125";
const KEY: ReplayScopeKey = "link:a";
const CELL = windowId("cell-0");
const DAY_START = kstMidnightUnix(DATE);
const sec = (hour: number, minute: number, second = 0) => hour * 3600 + minute * 60 + second;
const fill = (side: "buy" | "sell", quantity: number, secondOfDay: number): ReplayFill => ({ side, quantity, price: 190_200, secondOfDay });

function Harness({ ctl, period }: { readonly ctl: RefObject<ChartController | null>; readonly period: Period }) {
  return (
    <div data-testid="harness">
      <ChartReplayFills ctl={ctl} cellId={CELL} symbol={SYMBOL} period={period} />
    </div>
  );
}

function mount(period: Period = "1m") {
  const detach = vi.fn();
  const attach = vi.fn((_source: FillMarkSource) => detach);
  const ctl = { current: { attach } as unknown as ChartController };
  const view = renderWithProviders(<Harness ctl={ctl} period={period} />);
  const attachedSet = (): FillMarkSet | null => (attach.mock.calls.at(-1)?.[0] as FillMarkSource | undefined)?.get() ?? null;
  return { attach, detach, view, attachedSet };
}

function startTick(startSec: number) {
  const frame = { cursorMs: startSec * 1_000, playing: false, buffering: false, inGap: false, singlePrice: false } as ReplayEngineFrame;
  const engine = {
    subscribeFrame: (listener: (f: ReplayEngineFrame) => void) => {
      listener(frame);
      return () => {};
    },
    getFrame: () => frame,
    getControlState: () => ({ playing: false, buffering: false, mode: { kind: "time" as const, speed: 1 as const, skipIdleMs: null }, activeSecond: startSec, loadedSpanCount: 1 }),
    setMode: vi.fn(),
    dispose: vi.fn(),
  } as unknown as ReplayEngine;
  const store = useReplayStore.getState();
  const runId = store.startTick(KEY, { date: DATE, start: { kind: "atSec", sec: startSec }, autoPlay: false });
  store.attachEngine(KEY, runId, {
    session: { date: DATE, previousClose: 70_000, covered: [[540, 560]], sessionStartSec: sec(9, 0), sessionEndSec: sec(9, 30), minutes: [], spans: [] } as unknown as ReplaySession,
    engine,
    isArchive: false,
  });
  const setSecond = (activeSecond: number) =>
    act(() => {
      store.setControl(KEY, runId, { playing: false, buffering: false, mode: { kind: "time", speed: 1, skipIdleMs: null }, activeSecond, loadedSpanCount: 1 });
    });
  setSecond(startSec);
  return setSecond;
}

const lastCall = () => mocks.dayFills.mock.calls.at(-1) as [string, string | null, FillAccount | null];

resetDomAfterEach();

beforeEach(() => {
  resetReplayStores();
  useReplayStore.getState().open(KEY, CELL, SYMBOL);
  mocks.dayFills.mockClear();
  mocks.orderAccount.mockClear();
  mocks.fills = [fill("buy", 5, sec(9, 2, 6)), fill("sell", 3, sec(9, 8, 20)), fill("buy", 2, sec(9, 12))];
  mocks.clock = "fill";
  mocks.account = { ref: "acct-1", broker: "kiwoom" };
  stubFetch(async (call) => {
    if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
    if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/days`) return { body: { symbol: SYMBOL, days: [DATE] } };
    return { status: 404, body: {} };
  });
  useLayoutStore.setState((s) => ({
    ...s,
    layout: { ...s.layout, windows: [{ id: CELL, link: "a", kind: "chart", symbol: SYMBOL, venue: "combined", period: "1m", chartSettings: SAVED_CHART_BASE_SETTINGS }] },
  }));
});

afterEach(() => {
  resetReplayStores();
});

describe("차트의 복기 체결 표시", () => {
  test("복기가 꺼져 있으면 주문 계좌도 체결도 읽지 않고 확장을 붙이지 않는다", () => {
    useReplayStore.getState().close(KEY);
    const { attach } = mount();
    expect(mocks.orderAccount).not.toHaveBeenCalled();
    expect(mocks.dayFills).not.toHaveBeenCalled();
    expect(attach).not.toHaveBeenCalled();
  });

  test("탐색 중에는 그날 체결 전부를 계좌와 함께 넘기고 확장을 붙인다", async () => {
    useReplayStore.getState().point(KEY, { symbol: SYMBOL, bar: barInterval(DAY_START + sec(9, 3), "1m"), close: null });
    const { attach, attachedSet } = mount();
    await waitFor(() => expect(attach).toHaveBeenCalledTimes(1));
    expect(lastCall()).toEqual([SYMBOL, DATE, { ref: "acct-1", broker: "kiwoom" }]);
    expect(attachedSet()?.fills).toBe(mocks.fills);
    expect(attachedSet()?.dayStartUnix).toBe(DAY_START);
  });

  test("한투 계좌의 broker를 그대로 넘기고 주문 계좌 ref가 없으면 계좌를 넘기지 않는다", async () => {
    useReplayStore.getState().point(KEY, { symbol: SYMBOL, bar: barInterval(DAY_START + sec(9, 3), "1m"), close: null });
    mocks.account = { ref: "kis-9", broker: "kis" };
    const first = mount();
    await waitFor(() => expect(lastCall()[2]).toEqual({ ref: "kis-9", broker: "kis" }));
    first.view.unmount();

    mocks.account = { ref: null, broker: "kiwoom" };
    mount();
    await waitFor(() => expect(lastCall()[1]).toBe(DATE));
    expect(lastCall()[2]).toBeNull();
  });

  test("한투 계좌의 체결에는 주문 시각 기준이라는 설명을 함께 넘기고 키움 계좌에는 넘기지 않는다", async () => {
    useReplayStore.getState().point(KEY, { symbol: SYMBOL, bar: barInterval(DAY_START + sec(9, 3), "1m"), close: null });
    mocks.clock = "order";
    const kis = mount();
    await waitFor(() => expect(kis.attachedSet()?.note).toBe("주문 시각 기준"));
    kis.view.unmount();

    mocks.clock = "fill";
    const kiwoom = mount();
    await waitFor(() => expect(kiwoom.attachedSet()).not.toBeNull());
    expect(kiwoom.attachedSet()?.note).toBeNull();
  });

  test("틱 재생 중에는 현재 초까지의 체결만 넘기고 지나간 체결 수가 같으면 같은 참조를 쓴다", async () => {
    const setSecond = startTick(sec(9, 5));
    const { attach, attachedSet } = mount();
    await waitFor(() => expect(attach).toHaveBeenCalledTimes(1));
    const source = attach.mock.calls[0]![0];
    const early = source.get()!;
    expect(early.fills.map((entry) => entry.secondOfDay)).toEqual([sec(9, 2, 6)]);

    await setSecond(sec(9, 5, 1));
    await setSecond(sec(9, 6));
    expect(source.get()).toBe(early);

    await setSecond(sec(9, 9));
    await waitFor(() => expect(source.get()).not.toBe(early));
    expect(attachedSet()?.fills.map((entry) => entry.secondOfDay)).toEqual([sec(9, 2, 6), sec(9, 8, 20)]);
    expect(attach).toHaveBeenCalledTimes(1);
  });

  test("일봉이면 날짜를 넘기지 않고 체결이 없으면 확장을 붙이지 않는다", async () => {
    useReplayStore.getState().point(KEY, { symbol: SYMBOL, bar: barInterval(DAY_START + sec(9, 3), "1m"), close: null });
    const daily = mount("D");
    expect(lastCall()[1]).toBeNull();
    expect(daily.attach).not.toHaveBeenCalled();
    daily.view.unmount();

    mocks.fills = [];
    const empty = mount();
    await waitFor(() => expect(lastCall()[1]).toBe(DATE));
    expect(empty.attach).not.toHaveBeenCalled();
  });

  test("복기를 닫으면 붙인 확장을 뗀다", async () => {
    useReplayStore.getState().point(KEY, { symbol: SYMBOL, bar: barInterval(DAY_START + sec(9, 3), "1m"), close: null });
    const { attach, detach } = mount();
    await waitFor(() => expect(attach).toHaveBeenCalledTimes(1));
    act(() => useReplayStore.getState().close(KEY));
    await waitFor(() => expect(detach).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("harness")).toBeTruthy();
  });
});

describe("휴대폰", () => {
  test("휴대폰 복기 범위가 켜져 있으면 조회도 확장도 일으키지 않는다", () => {
    const unregister = registerPhoneSurface({ openStock: vi.fn(), openScreener: vi.fn() });
    useReplayStore.getState().open(PHONE_SCOPE_KEY, CELL, SYMBOL);
    useReplayStore.getState().point(PHONE_SCOPE_KEY, { symbol: SYMBOL, bar: barInterval(DAY_START + sec(9, 3), "1m"), close: null });
    const { attach } = mount();
    expect(lastCall()[1]).toBeNull();
    expect(lastCall()[2]).toBeNull();
    expect(attach).not.toHaveBeenCalled();
    unregister();
  });
});
