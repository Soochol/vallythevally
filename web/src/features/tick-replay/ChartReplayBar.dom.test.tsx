// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { barInterval } from "../../chart/crosshairSync";
import { windowId } from "../../layout/kinds";
import type { ReplayEngine, ReplayEngineFrame } from "../../replay/replayEngine";
import { kstMidnightUnix, type ReplaySession } from "../../replay/replayModel";
import { type ReplayScopeKey, useReplayStore } from "../../stores/replay";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { resetReplayStores } from "../../test/replayFixtures";
import { ChartReplayBar } from "./ChartReplayBar";

const SYMBOL = "005930";
const DATE = "20261125";
const KEY: ReplayScopeKey = "link:a";
const CELL = windowId("cell-0");
const DAY_START = kstMidnightUnix(DATE);
const sec = (hour: number, minute: number, second = 0) => hour * 3600 + minute * 60 + second;
const minuteBar = (hour: number, minute: number) => barInterval(DAY_START + sec(hour, minute), "1m");
const TIMELINE_WIDTH = 390;

const META = {
  symbol: SYMBOL,
  date: DATE,
  coverage: "collected",
  resolution: "tick",
  spanMinutes: 5,
  previousClose: 70_000,
  covered: [[540, 545], [550, 560]],
  gapsMs: [],
  spans: [],
  minutes: [540, 541, 542, 543, 544, 545].map((minute) => ({
    minute,
    open: 70_000,
    high: 70_100,
    low: 69_900,
    close: 70_000,
    volume: (minute - 539) * 100,
    buyVol: 0,
    sellVol: 0,
  })),
};

function stubApis(options: { metaDelay?: Promise<void>; gapsMs?: [number, number][] } = {}) {
  return stubFetch(async (call) => {
    if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
    if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/days`) return { body: { symbol: SYMBOL, days: [DATE] } };
    if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/meta`) {
      await options.metaDelay;
      return { body: { ...META, gapsMs: options.gapsMs ?? META.gapsMs } };
    }
    if (call.pathname === `/api/symbols/${SYMBOL}`) {
      return { body: { code: SYMBOL, name: "삼성전자", market: "kospi", listed: true, kind: "stock", nxtEnabled: true } };
    }
    return { body: {} };
  });
}

function makeFakeEngine(initialCursorSec: number) {
  const listeners = new Set<(frame: ReplayEngineFrame) => void>();
  let frame = { cursorMs: initialCursorSec * 1_000, playing: false, buffering: false, inGap: false, singlePrice: false } as ReplayEngineFrame;
  const togglePlay = vi.fn();
  const stepTick = vi.fn<(delta: number) => void>();
  const seekSec = vi.fn<(sec: number) => void>();
  const dispose = vi.fn();
  const engine = {
    subscribeFrame(listener: (f: ReplayEngineFrame) => void) {
      listeners.add(listener);
      listener(frame);
      return () => {
        listeners.delete(listener);
      };
    },
    setMode: vi.fn(),
    getFrame: () => frame,
    getControlState: () => ({
      playing: false,
      buffering: false,
      mode: { kind: "time" as const, speed: 1 as const, skipIdleMs: null },
      activeSecond: initialCursorSec,
      loadedSpanCount: 1,
    }),
    togglePlay,
    stepTick,
    seekSec,
    dispose,
  } as unknown as ReplayEngine;
  const emit = (cursorSec: number) => {
    frame = { ...frame, cursorMs: cursorSec * 1_000 };
    for (const listener of listeners) listener(frame);
  };
  return { engine, togglePlay, stepTick, seekSec, dispose, emit };
}

function startTickWithFakeEngine(startSec: number) {
  const fake = makeFakeEngine(startSec);
  const store = useReplayStore.getState();
  const runId = store.startTick(KEY, { date: DATE, start: { kind: "atSec", sec: startSec }, autoPlay: false });
  store.attachEngine(KEY, runId, {
    session: { date: DATE, previousClose: 70_000, covered: [[540, 560]], sessionStartSec: sec(9, 0), sessionEndSec: sec(9, 30), minutes: [], spans: [] } as unknown as ReplaySession,
    engine: fake.engine,
    isArchive: false,
  });
  act(() => {
    store.setControl(KEY, runId, {
      playing: false,
      buffering: false,
      mode: { kind: "time", speed: 1, skipIdleMs: null },
      activeSecond: startSec,
      loadedSpanCount: 1,
    });
  });
  return { runId, ...fake };
}

function sizeTimeline(width: number) {
  const timeline = screen.getByTestId("tick-replay-scrubber");
  timeline.getBoundingClientRect = () => ({ left: 0, top: 0, right: width, bottom: 20, width, height: 20, x: 0, y: 0, toJSON: () => ({}) });
  return timeline;
}

const pointedStart = () => {
  const phase = useReplayStore.getState().replays.get(KEY)?.phase;
  return phase !== undefined && phase.kind === "explore" ? (phase.pointed?.bar.start ?? null) : null;
};

const volumeMinutesDrawn = () =>
  [...screen.getByTestId("chart-replay-volume").querySelectorAll("rect[data-minute]")].map((rect) => Number(rect.getAttribute("data-minute")));

resetDomAfterEach();

beforeEach(() => {
  resetReplayStores();
  useReplayStore.getState().open(KEY, CELL, SYMBOL);
});

afterEach(() => {
  resetReplayStores();
});

describe("ChartReplayBar 탐색 단계", () => {
  test("툴바 접근성 이름과 범위·모드 속성을 갖고 시각을 data-second로 노출한다", async () => {
    stubApis();
    useReplayStore.getState().point(KEY, { symbol: SYMBOL, bar: minuteBar(9, 2), close: null });
    const view = renderWithProviders(<ChartReplayBar replayKey={KEY} />);
    const bar = screen.getByRole("toolbar", { name: "호가 복기" });
    expect(bar.getAttribute("data-testid")).toBe("chart-replay-bar");
    expect(bar.getAttribute("data-scope")).toBe(KEY);
    expect(bar.getAttribute("data-mode")).toBe("explore");

    const clock = await screen.findByTestId("tick-replay-clock");
    await waitFor(() => expect(clock.getAttribute("data-second")).toBe(String(sec(9, 2, 59))));
    expect(clock.textContent).toBe("11/25 09:02:59");
    expect(screen.getByTestId("replay-mode-explore").getAttribute("aria-pressed")).toBe("true");
    view.unmount();
  });

  test("아무것도 고르지 않았으면 시간 칸에 안내를 보이고 타임라인은 그대로 둔다", async () => {
    stubApis();
    const view = renderWithProviders(<ChartReplayBar replayKey={KEY} />);
    expect(await screen.findByTestId("chart-replay-hint")).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("chart-replay-hint").textContent).toBe("시각을 고르세요"));
    expect(screen.queryByTestId("tick-replay-clock")).toBeNull();
    expect(screen.getByTestId("tick-replay-scrubber").getAttribute("role")).toBe("slider");
    expect((screen.getByTestId("tick-replay-play") as HTMLButtonElement).disabled).toBe(true);
    view.unmount();
  });

  test("타임라인은 거래량 막대를 모두 보이고 클릭하면 그 분의 1분봉을 고른다", async () => {
    stubApis();
    useReplayStore.getState().point(KEY, { symbol: SYMBOL, bar: minuteBar(9, 2), close: null });
    const view = renderWithProviders(<ChartReplayBar replayKey={KEY} />);
    await screen.findByTestId("tick-replay-clock");
    await waitFor(() => expect(volumeMinutesDrawn()).toEqual([540, 541, 542, 543, 544, 545]));

    const timeline = sizeTimeline(TIMELINE_WIDTH);
    fireEvent.pointerDown(timeline, { clientX: 3.5, button: 0, pointerId: 1 });
    expect(pointedStart()).toBe(DAY_START + sec(9, 3));
    await waitFor(() => expect(screen.getByTestId("tick-replay-clock").getAttribute("data-second")).toBe(String(sec(9, 3, 59))));
    view.unmount();
  });

  test("화살표는 1분, Shift 화살표는 10분씩 움직이고 Home/End는 양 끝을 고른다", async () => {
    stubApis();
    useReplayStore.getState().point(KEY, { symbol: SYMBOL, bar: minuteBar(9, 2), close: null });
    const view = renderWithProviders(<ChartReplayBar replayKey={KEY} />);
    await screen.findByTestId("tick-replay-clock");
    const timeline = screen.getByTestId("tick-replay-scrubber");

    fireEvent.keyDown(timeline, { key: "ArrowRight" });
    expect(pointedStart()).toBe(DAY_START + sec(9, 3));
    fireEvent.keyDown(timeline, { key: "ArrowRight", shiftKey: true });
    expect(pointedStart()).toBe(DAY_START + sec(9, 13));
    fireEvent.keyDown(timeline, { key: "ArrowLeft" });
    expect(pointedStart()).toBe(DAY_START + sec(9, 12));
    fireEvent.keyDown(timeline, { key: "Home" });
    expect(pointedStart()).toBe(DAY_START + sec(9, 0));
    fireEvent.keyDown(timeline, { key: "End" });
    expect(pointedStart()).toBe(DAY_START + sec(15, 29));
    view.unmount();
  });

  test("끊긴 시각을 고르면 재생 단추가 꺼지고 수집된 시각이면 켜져서 누르면 그 초에서 틱 재생을 시작한다", async () => {
    stubApis();
    useReplayStore.getState().point(KEY, { symbol: SYMBOL, bar: minuteBar(9, 7), close: null });
    const view = renderWithProviders(<ChartReplayBar replayKey={KEY} />);
    const clock = await screen.findByTestId("tick-replay-clock");
    await waitFor(() => expect(clock.parentElement?.getAttribute("data-gap")).toBe("true"));
    expect((screen.getByTestId("tick-replay-play") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getAllByTestId("chart-replay-gap").length).toBeGreaterThan(0);

    act(() => {
      useReplayStore.getState().point(KEY, { symbol: SYMBOL, bar: minuteBar(9, 2), close: null });
    });
    await waitFor(() => expect((screen.getByTestId("tick-replay-play") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("tick-replay-play"));
    const phase = useReplayStore.getState().replays.get(KEY)?.phase;
    expect(phase?.kind).toBe("tick");
    if (phase?.kind === "tick") {
      expect(phase.target).toEqual({ date: DATE, start: { kind: "atSec", sec: sec(9, 2, 59) }, autoPlay: true });
    }
    view.unmount();
  });

  test("메타를 불러오는 동안에도 타임라인은 그대로 있고 안내만 시간 칸에 들어간다", async () => {
    let release: () => void = () => undefined;
    stubApis({ metaDelay: new Promise<void>((resolve) => { release = resolve; }) });
    const view = renderWithProviders(<ChartReplayBar replayKey={KEY} />);
    expect(screen.getByTestId("tick-replay-scrubber")).toBeTruthy();
    expect(within(screen.getByTestId("chart-replay-bar")).queryByTestId("chart-replay-hint")?.closest(".chart-replay-timeline")).toBeNull();
    release();
    view.unmount();
  });
});

describe("ChartReplayBar 틱 단계", () => {
  test("현재 분과 이후 분의 거래량은 그리지 않고 시각은 엔진 프레임을 따른다", async () => {
    stubApis();
    const fake = startTickWithFakeEngine(sec(9, 3, 20));
    const view = renderWithProviders(<ChartReplayBar replayKey={KEY} />);
    expect(screen.getByTestId("chart-replay-bar").getAttribute("data-mode")).toBe("tick");
    await waitFor(() => expect(volumeMinutesDrawn()).toEqual([540, 541, 542]));

    const clock = screen.getByTestId("tick-replay-clock");
    expect(clock.getAttribute("data-second")).toBe(String(sec(9, 3, 20)));
    act(() => {
      fake.emit(sec(9, 4, 5));
    });
    expect(clock.getAttribute("data-second")).toBe(String(sec(9, 4, 5)));
    act(() => {
      useReplayStore.getState().setControl(KEY, fake.runId, {
        playing: true,
        buffering: false,
        mode: { kind: "time", speed: 1, skipIdleMs: null },
        activeSecond: sec(9, 4, 5),
        loadedSpanCount: 1,
      });
    });
    await waitFor(() => expect(volumeMinutesDrawn()).toEqual([540, 541, 542, 543]));
    view.unmount();
  });

  test("타임라인 클릭·화살표는 엔진을 그 시각으로 보내고 재생·이전·다음 틱 단추는 엔진을 부른다", async () => {
    stubApis();
    const fake = startTickWithFakeEngine(sec(9, 3, 20));
    const view = renderWithProviders(<ChartReplayBar replayKey={KEY} />);
    await screen.findByTestId("tick-replay-clock");
    const timeline = sizeTimeline(TIMELINE_WIDTH);

    fireEvent.pointerDown(timeline, { clientX: 10, button: 0, pointerId: 1 });
    expect(fake.seekSec).toHaveBeenLastCalledWith(Math.floor(sec(9, 0) + (10 / TIMELINE_WIDTH) * 1800));

    fireEvent.keyDown(timeline, { key: "ArrowRight" });
    expect(fake.seekSec).toHaveBeenLastCalledWith(sec(9, 3, 30));
    fireEvent.keyDown(timeline, { key: "ArrowLeft", shiftKey: true });
    expect(fake.seekSec).toHaveBeenLastCalledWith(sec(9, 2, 20));

    fireEvent.click(screen.getByTestId("tick-replay-play"));
    expect(fake.togglePlay).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("tick-replay-step-prev"));
    expect(fake.stepTick).toHaveBeenLastCalledWith(-1);
    fireEvent.click(screen.getByTestId("tick-replay-step-next"));
    expect(fake.stepTick).toHaveBeenLastCalledWith(1);
    view.unmount();
  });

  test("시간을 누르면 입력칸이 열리고 Enter로 그 시각에 점프한다", async () => {
    stubApis();
    const fake = startTickWithFakeEngine(sec(9, 3, 20));
    const view = renderWithProviders(<ChartReplayBar replayKey={KEY} />);
    const clock = await screen.findByTestId("tick-replay-clock");
    fireEvent.click(clock);
    const input = await screen.findByLabelText("시각 점프 (HH:MM:SS)");
    fireEvent.change(input, { target: { value: "09:10:00" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(fake.seekSec).toHaveBeenLastCalledWith(sec(9, 10));
    await waitFor(() => expect(screen.queryByLabelText("시각 점프 (HH:MM:SS)")).toBeNull());
    view.unmount();
  });

  test("끊긴 시각에서는 정지 상태일 때 재생이 꺼지고 재생 중이면 멈출 수 있다", async () => {
    stubApis();
    const fake = startTickWithFakeEngine(sec(9, 7, 0));
    const view = renderWithProviders(<ChartReplayBar replayKey={KEY} />);
    await screen.findByTestId("tick-replay-clock");
    await waitFor(() => expect((screen.getByTestId("tick-replay-play") as HTMLButtonElement).disabled).toBe(true));
    act(() => {
      useReplayStore.getState().setControl(KEY, fake.runId, {
        playing: true,
        buffering: false,
        mode: { kind: "time", speed: 1, skipIdleMs: null },
        activeSecond: sec(9, 7, 0),
        loadedSpanCount: 1,
      });
    });
    await waitFor(() => expect((screen.getByTestId("tick-replay-play") as HTMLButtonElement).disabled).toBe(false));
    view.unmount();
  });

  test("1분이 안 되는 자료 끊김 안의 시각이면 재생이 꺼지고 끊김을 벗어나면 켜진다", async () => {
    stubApis({ gapsMs: [[sec(9, 2, 10) * 1_000, sec(9, 2, 40) * 1_000]] });
    const fake = startTickWithFakeEngine(sec(9, 2, 20));
    const view = renderWithProviders(<ChartReplayBar replayKey={KEY} />);
    await screen.findByTestId("tick-replay-clock");
    await waitFor(() => expect((screen.getByTestId("tick-replay-play") as HTMLButtonElement).disabled).toBe(true));
    act(() => {
      useReplayStore.getState().setControl(KEY, fake.runId, {
        playing: false,
        buffering: false,
        mode: { kind: "time", speed: 1, skipIdleMs: null },
        activeSecond: sec(9, 2, 50),
        loadedSpanCount: 1,
      });
    });
    await waitFor(() => expect((screen.getByTestId("tick-replay-play") as HTMLButtonElement).disabled).toBe(false));
    view.unmount();
  });

  test("탐색 중에는 1분이 안 되는 끊김이 있는 분에서도 재생할 수 있다", async () => {
    stubApis({ gapsMs: [[sec(9, 2, 10) * 1_000, sec(9, 3, 5) * 1_000]] });
    useReplayStore.getState().point(KEY, { symbol: SYMBOL, bar: minuteBar(9, 2), close: null });
    const view = renderWithProviders(<ChartReplayBar replayKey={KEY} />);
    await waitFor(() => expect(screen.getAllByTestId("chart-replay-gap").length).toBeGreaterThan(1));
    expect((screen.getByTestId("tick-replay-play") as HTMLButtonElement).disabled).toBe(false);
    view.unmount();
  });

  test("탐색 중 타임라인을 가리키면 수집되지 않은 분에서만 자료 끊김을 알린다", async () => {
    stubApis({ gapsMs: [[sec(9, 1, 50) * 1_000, sec(9, 2, 30) * 1_000]] });
    useReplayStore.getState().point(KEY, { symbol: SYMBOL, bar: minuteBar(9, 2), close: null });
    const view = renderWithProviders(<ChartReplayBar replayKey={KEY} />);
    const timeline = sizeTimeline(TIMELINE_WIDTH);
    await waitFor(() => expect(screen.getAllByTestId("chart-replay-gap").length).toBeGreaterThan(0));
    const range = { startSec: 540 * 60, endSec: 930 * 60 };
    const ratioOf = (second: number) => (second - range.startSec) / (range.endSec - range.startSec);
    fireEvent.pointerMove(timeline, { clientX: ratioOf(sec(9, 8)) * TIMELINE_WIDTH, pointerId: 1 });
    await waitFor(() => expect(screen.getByTestId("chart-replay-tip").textContent).toContain("자료 끊김"));
    fireEvent.pointerMove(timeline, { clientX: ratioOf(sec(9, 2)) * TIMELINE_WIDTH, pointerId: 1 });
    await waitFor(() => expect(screen.getByTestId("chart-replay-tip").textContent).not.toContain("자료 끊김"));
    view.unmount();
  });

  test("포인터 탐색 스위치로만 탐색으로 돌아가고 그때 엔진을 버린다", async () => {
    stubApis();
    const fake = startTickWithFakeEngine(sec(9, 3, 20));
    const view = renderWithProviders(<ChartReplayBar replayKey={KEY} />);
    await screen.findByTestId("tick-replay-clock");
    expect(screen.getByTestId("replay-mode-explore").getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(screen.getByTestId("replay-mode-explore"));
    expect(fake.dispose).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByTestId("chart-replay-bar").getAttribute("data-mode")).toBe("explore"));
    expect(pointedStart()).toBe(DAY_START + sec(9, 3));
    view.unmount();
  });

  test("닫기 단추는 이 그룹의 복기만 끈다", async () => {
    stubApis();
    useReplayStore.getState().open("link:b", windowId("cell-1"), SYMBOL);
    const fake = startTickWithFakeEngine(sec(9, 3, 20));
    const view = renderWithProviders(<ChartReplayBar replayKey={KEY} />);
    await screen.findByTestId("tick-replay-clock");
    fireEvent.click(screen.getByTestId("tick-replay-exit"));
    expect(fake.dispose).toHaveBeenCalledTimes(1);
    expect(useReplayStore.getState().replays.has(KEY)).toBe(false);
    expect(useReplayStore.getState().replays.has("link:b")).toBe(true);
    view.unmount();
  });
});
