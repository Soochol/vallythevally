// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { barInterval } from "../../chart/crosshairSync";
import { type FillClock, type ReplayFill } from "../../journal/replayFills";
import { windowId } from "../../layout/kinds";
import type { ReplayEngine, ReplayEngineFrame } from "../../replay/replayEngine";
import { kstMidnightUnix, type ReplaySession } from "../../replay/replayModel";
import { type ReplayScopeKey, useReplayStore } from "../../stores/replay";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { resetReplayStores } from "../../test/replayFixtures";
import { ChartReplayBar } from "./ChartReplayBar";

const fillState = vi.hoisted(() => ({ fills: [] as readonly ReplayFill[], clock: "fill" as FillClock }));

vi.mock("../replay-fills/useReplayFills", () => ({
  useReplayDayFills: () => fillState,
  useReplayHolding: () => null,
}));

vi.mock("../order/useOrderAccount", () => ({
  useOrderWindowAccount: () => ({ accounts: [], current: { ref: "acct-1", broker: "kiwoom" }, fallback: "none" }),
}));

const SYMBOL = "005930";
const DATE = "20261125";
const KEY: ReplayScopeKey = "link:a";
const CELL = windowId("cell-0");
const DAY_START = kstMidnightUnix(DATE);
const sec = (hour: number, minute: number, second = 0) => hour * 3600 + minute * 60 + second;
const fill = (side: "buy" | "sell", quantity: number, secondOfDay: number, price = 190_200): ReplayFill => ({ side, quantity, price, secondOfDay });

const META = {
  symbol: SYMBOL,
  date: DATE,
  coverage: "collected",
  resolution: "tick",
  spanMinutes: 5,
  previousClose: 70_000,
  covered: [[540, 560]],
  gapsMs: [],
  spans: [],
  minutes: [540, 541].map((minute) => ({ minute, open: 1, high: 1, low: 1, close: 1, volume: 100, buyVol: 0, sellVol: 0 })),
};

function stubApis() {
  return stubFetch(async (call) => {
    if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
    if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/days`) return { body: { symbol: SYMBOL, days: [DATE] } };
    if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/meta`) return { body: META };
    if (call.pathname === `/api/symbols/${SYMBOL}`) return { body: { code: SYMBOL, name: "삼성전자", market: "kospi", listed: true, kind: "stock", nxtEnabled: true } };
    return { body: {} };
  });
}

function startTickWithFakeEngine(startSec: number) {
  const seekSec = vi.fn<(sec: number) => void>();
  const frame = { cursorMs: startSec * 1_000, playing: false, buffering: false, inGap: false, singlePrice: false } as ReplayEngineFrame;
  const engine = {
    subscribeFrame: (listener: (f: ReplayEngineFrame) => void) => {
      listener(frame);
      return () => {};
    },
    getFrame: () => frame,
    getControlState: () => ({ playing: false, buffering: false, mode: { kind: "time" as const, speed: 1 as const, skipIdleMs: null }, activeSecond: startSec, loadedSpanCount: 1 }),
    setMode: vi.fn(),
    togglePlay: vi.fn(),
    stepTick: vi.fn(),
    seekSec,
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
  return { seekSec, setSecond };
}

const pointedStart = () => {
  const phase = useReplayStore.getState().replays.get(KEY)?.phase;
  return phase !== undefined && phase.kind === "explore" ? (phase.pointed?.bar.start ?? null) : null;
};

resetDomAfterEach();

beforeEach(() => {
  resetReplayStores();
  useReplayStore.getState().open(KEY, CELL, SYMBOL);
  fillState.fills = [fill("buy", 5, sec(9, 2, 6)), fill("sell", 3, sec(9, 8, 20), 190_300), fill("buy", 1, sec(8, 0))];
  fillState.clock = "fill";
});

afterEach(() => {
  resetReplayStores();
});

describe("시간 막대의 체결 점", () => {
  test("탐색 중에는 그날 체결을 모두 점으로 보이고 range 밖 체결은 그리지 않는다", async () => {
    stubApis();
    useReplayStore.getState().point(KEY, { symbol: SYMBOL, bar: barInterval(DAY_START + sec(9, 0), "1m"), close: null });
    renderWithProviders(<ChartReplayBar replayKey={KEY} />);
    const dots = await screen.findAllByTestId("replay-fill-dot");
    expect(dots.map((dot) => dot.getAttribute("data-second"))).toEqual([String(sec(9, 2, 6)), String(sec(9, 8, 20))]);
    expect(dots[0]!.getAttribute("aria-label")).toBe("09:02:06 매수 5 · 190,200원");
    expect(dots[0]!.getAttribute("title")).toBe("09:02:06 매수 5 · 190,200원");
    expect(dots[1]!.getAttribute("data-sides")).toBe("sell");
  });

  test("점은 슬라이더 안이 아니라 나란한 겹침 층에 둔다", async () => {
    stubApis();
    useReplayStore.getState().point(KEY, { symbol: SYMBOL, bar: barInterval(DAY_START + sec(9, 0), "1m"), close: null });
    renderWithProviders(<ChartReplayBar replayKey={KEY} />);
    const [dot] = await screen.findAllByTestId("replay-fill-dot");
    const slider = screen.getByRole("slider");
    expect(slider.contains(dot!)).toBe(false);
    expect(slider.parentElement).toBe(dot!.closest(".chart-replay-timeline-wrap"));
    expect(within(slider).queryAllByTestId("replay-fill-dot")).toEqual([]);
  });

  test("탐색에서 점을 누르면 그 체결 분의 1분봉을 고르고 초점은 버튼으로 옮기지 않는다", async () => {
    stubApis();
    useReplayStore.getState().point(KEY, { symbol: SYMBOL, bar: barInterval(DAY_START + sec(9, 0), "1m"), close: null });
    renderWithProviders(<ChartReplayBar replayKey={KEY} />);
    const dots = await screen.findAllByTestId("replay-fill-dot");
    expect(fireEvent.mouseDown(dots[1]!)).toBe(false);
    fireEvent.click(dots[1]!);
    expect(pointedStart()).toBe(DAY_START + sec(9, 8));
  });

  test("틱 재생 중에는 현재 시각까지의 체결만 점이고 점을 누르면 그 초로 간다", async () => {
    stubApis();
    const { seekSec, setSecond } = startTickWithFakeEngine(sec(9, 5));
    renderWithProviders(<ChartReplayBar replayKey={KEY} />);
    await waitFor(() => expect(screen.getAllByTestId("replay-fill-dot").map((dot) => dot.getAttribute("data-second"))).toEqual([String(sec(9, 2, 6))]));

    fireEvent.click(screen.getByTestId("replay-fill-dot"));
    expect(seekSec).toHaveBeenCalledWith(sec(9, 2, 6));

    setSecond(sec(9, 9));
    await waitFor(() => expect(screen.getAllByTestId("replay-fill-dot")).toHaveLength(2));
    setSecond(sec(9, 1));
    await waitFor(() => expect(screen.queryAllByTestId("replay-fill-dot")).toHaveLength(0));
  });

  test("한투 계좌 점의 이름표에는 주문 시각 기준을 붙인다", async () => {
    stubApis();
    fillState.clock = "order";
    useReplayStore.getState().point(KEY, { symbol: SYMBOL, bar: barInterval(DAY_START + sec(9, 0), "1m"), close: null });
    renderWithProviders(<ChartReplayBar replayKey={KEY} />);
    const [dot] = await screen.findAllByTestId("replay-fill-dot");
    expect(dot!.getAttribute("aria-label")).toBe("09:02:06 매수 5 · 190,200원 · 주문 시각 기준");
  });

  test("한 초에 매수와 매도가 섞이면 한 점이 둘 다 알린다", async () => {
    stubApis();
    fillState.fills = [fill("buy", 5, sec(9, 2, 6)), fill("sell", 2, sec(9, 2, 6), 190_300)];
    useReplayStore.getState().point(KEY, { symbol: SYMBOL, bar: barInterval(DAY_START + sec(9, 0), "1m"), close: null });
    renderWithProviders(<ChartReplayBar replayKey={KEY} />);
    const dots = await screen.findAllByTestId("replay-fill-dot");
    expect(dots).toHaveLength(1);
    expect(dots[0]!.getAttribute("data-sides")).toBe("both");
    expect(dots[0]!.getAttribute("aria-label")).toBe("09:02:06 매수 5 · 190,200원, 매도 2 · 190,300원");
  });

  test("체결이 없으면 점 층을 그리지 않는다", async () => {
    stubApis();
    fillState.fills = [];
    useReplayStore.getState().point(KEY, { symbol: SYMBOL, bar: barInterval(DAY_START + sec(9, 0), "1m"), close: null });
    renderWithProviders(<ChartReplayBar replayKey={KEY} />);
    await screen.findByTestId("tick-replay-clock");
    expect(screen.queryAllByTestId("replay-fill-dot")).toEqual([]);
  });
});
