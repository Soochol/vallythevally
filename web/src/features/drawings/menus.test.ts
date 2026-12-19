import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import type { Drawing } from "../../api/generated/Drawing";
import type { Period } from "../../api/generated/Period";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { ChartController } from "../../chart/ChartController";
import type { Clip } from "../../chart/drawings/clipboard";
import type { DrawingSurface } from "../../chart/drawings/DrawingSurface";
import { windowId } from "../../layout/kinds";
import { useDrawingSession } from "../../stores/drawingSession";
import { useJumpBadgeStore } from "../../stores/jumpBadge";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useReplayStore } from "../../stores/replay";
import { useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import { symbolMembershipHint } from "../watch/WatchGroupPickerMenu";
import { attachController } from "../grid/controllers";
import type { MenuItem } from "../menu/Menu";
import { replayBlockedReason } from "../tick-replay/scope";
import { drawingMenu, emptyAreaMenu } from "./menus";

const jumpCellToDate = vi.hoisted(() => vi.fn(async () => {}));

vi.mock("../jump/jumpDateAction", () => ({ jumpCellToDate }));

const CELL = chartWindows(DEFAULT_LAYOUT)[0]!.id;
const CELL_1 = windowId("cell-1");
const CELL_2 = windowId("cell-2");

function barAt(iso: string, price = 70000): Bar {
  const full = iso.includes("T") ? iso : `${iso}T00:00:00+09:00`;
  return {
    t: Math.floor(Date.parse(full) / 1000),
    o: price,
    h: price + 500,
    l: price - 500,
    c: price,
    v: 1000,
  };
}

function makeDrawing(overrides: Partial<Drawing> = {}): Drawing {
  return {
    id: "d-1",
    symbol: "005930",
    tool: "hline",
    points: [{ t: 1_700_000_000, price: 70000 }],
    text: null,
    style: {},
    locked: false,
    hidden: false,
    periods: null,
    z: 1,
    group: null,
    scope: { kind: "symbol" },
    revision: 0,
    updatedAt: 1_700_000_000,
    ...overrides,
  };
}

function makeSurface(input: {
  period: Period;
  bars: readonly Bar[];
  barTime: number | null;
  tickReplayActive?: boolean;
  drawings?: readonly Drawing[];
  selected?: readonly Drawing[];
}): DrawingSurface {
  const stub = {
    cellId: CELL,
    selected: () => input.selected ?? [],
    host: {
      el: { dataset: input.tickReplayActive ? { tickReplay: "active" } : {} },
      view: () => ({ symbol: "005930", venue: "combined", period: input.period }),
      bars: () => input.bars,
    },
    pointAt: () => ({
      price: 70000,
      t: input.barTime,
      target: { key: "price" as const, format: (v: number) => String(v) },
    }),
    barTimeAt: () => input.barTime,
    sync: {
      drawings: () => input.drawings ?? [],
      commitWithUndo: vi.fn(),
    },
    placeHorizontalLine: vi.fn(),
    paste: vi.fn(),
  };
  return stub as unknown as DrawingSurface;
}

function setLayoutCharts(charts: readonly { id: ReturnType<typeof windowId>; symbol: SymbolCode; period: Period }[]) {
  const template = chartWindows(DEFAULT_LAYOUT)[0]!;
  useLayoutStore.setState({
    layout: {
      ...structuredClone(DEFAULT_LAYOUT),
      windows: charts.map((c) => ({ ...template, id: c.id, symbol: c.symbol, period: c.period })),
    },
  });
}

function findPastViewItem(items: readonly MenuItem[]) {
  return items.find(
    (item): item is Extract<MenuItem, { kind: "action" }> =>
      item.kind === "action" && item.label.startsWith("이 날로 과거 보기"),
  );
}

function actionLabels(items: readonly MenuItem[]): string[] {
  return items.filter((item): item is Extract<MenuItem, { kind: "action" }> => item.kind === "action").map((item) => item.label);
}

const IMAGE_LABELS = ["차트 이미지 복사", "차트 이미지 내려받기"];

function headingLabels(items: readonly MenuItem[]): string[] {
  return items.filter((item): item is Extract<MenuItem, { kind: "heading" }> => item.kind === "heading").map((item) => item.label);
}

function actionLabel(item: MenuItem | undefined): string | undefined {
  return item?.kind === "action" ? item.label : undefined;
}

let detachController: (() => void) | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-09T10:00:00+09:00"));
  jumpCellToDate.mockClear();
  useJumpBadgeStore.setState({ byCell: {}, calendarCellId: null });
  useLayoutStore.setState({ layout: structuredClone(DEFAULT_LAYOUT), lockedWindows: [], groupSymbols: {} });
  useReplayStore.getState().closeAll();
  useUiStore.getState().load(structuredClone(DEFAULT_UI_PREFS), {});
  useDrawingSession.setState({ tool: null, mode: null, pinnedTool: null, clip: null, cells: {} });
  detachController = null;
});

afterEach(() => {
  detachController?.();
  detachController = null;
  vi.useRealTimers();
});

describe("emptyAreaMenu past-view item", () => {
  const dailyBars = [barAt("2026-11-05"), barAt("2026-11-06"), barAt("2026-11-09")];
  const minuteBars = [
    barAt("2026-11-06T14:30:00+09:00"),
    barAt("2026-11-09T09:05:00+09:00"),
    barAt("2026-11-09T10:00:00+09:00"),
  ];

  test("일봉 과거 봉 우클릭 시 헤더 아래 커서 액션과 시점·복기 그룹이 순서대로 노출되고 클릭 시 jumpCellToDate를 호출한다", () => {
    const target = dailyBars[0]!;
    const items = emptyAreaMenu(makeSurface({ period: "D", bars: dailyBars, barTime: target.t }), { x: 100, y: 120 });

    expect(items[0]?.kind).toBe("heading");
    expect(actionLabel(items[1])).toBe("이 가격에 수평선");
    expect(actionLabel(items[2])).toBe("관심종목에 넣기");
    expect(items[3]?.kind).toBe("separator");
    expect(actionLabel(items[4])).toBe("이 날로 과거 보기 · 2026-11-05");
    expect(items[5]?.kind).toBe("separator");
    expect(IMAGE_LABELS).toContain(actionLabel(items[6]));
    expect(headingLabels(items)).toHaveLength(1);

    const pastItem = findPastViewItem(items);
    expect(pastItem).toBeDefined();
    expect(pastItem?.label).toBe("이 날로 과거 보기 · 2026-11-05");
    expect(pastItem?.disabled).toBe(false);
    expect(pastItem?.disabledReason).toBeUndefined();

    pastItem?.onSelect();
    expect(jumpCellToDate).toHaveBeenCalledTimes(1);
    expect(jumpCellToDate).toHaveBeenCalledWith(CELL, "2026-11-05");
  });

  test.each<Period>(["1m", "3m", "5m", "10m", "15m", "30m", "60m"])("%s 분봉 과거 봉 우클릭에서도 항목이 활성화되고 클릭 시 jumpCellToDate를 호출한다", (period) => {
    const target = minuteBars[0]!;
    const items = emptyAreaMenu(makeSurface({ period, bars: minuteBars, barTime: target.t }), { x: 100, y: 120 });
    const pastItem = findPastViewItem(items);

    expect(pastItem?.label).toBe("이 날로 과거 보기 · 2026-11-06");
    expect(pastItem?.disabled).toBe(false);
    expect(pastItem?.disabledReason).toBeUndefined();

    pastItem?.onSelect();
    expect(jumpCellToDate).toHaveBeenCalledWith(CELL, "2026-11-06");
  });

  test("분봉에 틱 복기 항목이 함께 있을 때 이 시각부터 틱 복기가 이 날 처음부터보다 위에 배치되고 아래 이미지 구분선이 온다", () => {
    const target = minuteBars[0]!;
    const items = emptyAreaMenu(
      makeSurface({ period: "5m", bars: minuteBars, barTime: target.t }), { x: 100, y: 120 }, { days: new Set(["20261106"]), pending: false },
    );

    expect(items[0]?.kind).toBe("heading");
    expect(actionLabel(items[1])).toBe("이 가격에 수평선");
    expect(actionLabel(items[2])).toBe("관심종목에 넣기");
    expect(items[3]?.kind).toBe("separator");
    expect(actionLabel(items[4])).toBe("이 날로 과거 보기 · 2026-11-06");
    expect(actionLabel(items[5])).toBe("이 시각부터 틱 복기");
    expect(items[5]?.kind === "action" ? items[5].hint : undefined).toBe("14:30");
    expect(actionLabel(items[6])).toBe("이 날 처음부터 틱 복기");
    expect(items[6]?.kind === "action" ? items[6].hint : undefined).toBe("11-06");
    expect(items[7]?.kind).toBe("separator");
    expect(IMAGE_LABELS).toContain(actionLabel(items[8]));
    expect(headingLabels(items)).toHaveLength(1);
  });

  test.each<Period>(["W", "M", "Q", "Y"])("%s 주기에서는 항목을 표시하지 않는다", (period) => {
    const items = emptyAreaMenu(makeSurface({ period, bars: dailyBars, barTime: dailyBars[0]!.t }), { x: 100, y: 120 });
    expect(findPastViewItem(items)).toBeUndefined();
  });

  test.each<Period>(["D", "5m"])("%s 오른쪽 빈 여백 우클릭(barTimeAt === null)에서는 시점·복기 그룹 전체를 숨긴다", (period) => {
    const bars = period === "D" ? dailyBars : minuteBars;
    const items = emptyAreaMenu(makeSurface({ period, bars, barTime: null }), { x: 300, y: 120 });
    expect(findPastViewItem(items)).toBeUndefined();
    expect(headingLabels(items)).not.toContain("시점 · 복기");
    expect(items[0]?.kind).toBe("heading");
    expect(actionLabel(items[1])).toBe("이 가격에 수평선");
    expect(actionLabel(items[2])).toBe("관심종목에 넣기");
    expect(items[3]?.kind).toBe("separator");
    expect(IMAGE_LABELS).toContain(actionLabel(items[4]));
    expect(headingLabels(items)).toHaveLength(1);
  });

  test("일봉 오늘 봉 우클릭 시 항목을 비활성화하고 사유를 표시한다", () => {
    const todayBar = dailyBars[2]!;
    const items = emptyAreaMenu(makeSurface({ period: "D", bars: dailyBars, barTime: todayBar.t }), { x: 200, y: 120 });
    const pastItem = findPastViewItem(items);

    expect(pastItem?.label).toBe("이 날로 과거 보기 · 2026-11-09");
    expect(pastItem?.disabled).toBe(true);
    expect(pastItem?.disabledReason).toBe("오늘 봉");
  });

  test("분봉 오늘 날짜의 장중 이전 시각 봉 우클릭 시에도 항목을 비활성화한다", () => {
    const earlierTodayBar = minuteBars[1]!;
    const items = emptyAreaMenu(makeSurface({ period: "5m", bars: minuteBars, barTime: earlierTodayBar.t }), { x: 200, y: 120 });
    const pastItem = findPastViewItem(items);

    expect(pastItem?.label).toBe("이 날로 과거 보기 · 2026-11-09");
    expect(pastItem?.disabled).toBe(true);
    expect(pastItem?.disabledReason).toBe("오늘 봉");
  });

  test("휴장일 실시간 차트에서 마지막 실시간 거래일 봉(일봉·분봉) 우클릭 시 항목을 비활성화한다", () => {
    vi.setSystemTime(new Date("2026-11-07T12:00:00+09:00"));
    const weekendDaily = [barAt("2026-11-05"), barAt("2026-11-06")];
    const dailyItem = findPastViewItem(emptyAreaMenu(makeSurface({ period: "D", bars: weekendDaily, barTime: weekendDaily[1]!.t }), { x: 200, y: 120 }));
    expect(dailyItem?.label).toBe("이 날로 과거 보기 · 2026-11-06");
    expect(dailyItem?.disabled).toBe(true);
    expect(dailyItem?.disabledReason).toBe("마지막 실시간 봉");

    const weekendMinute = [barAt("2026-11-05T15:00:00+09:00"), barAt("2026-11-06T09:30:00+09:00"), barAt("2026-11-06T15:30:00+09:00")];
    const minuteItem = findPastViewItem(emptyAreaMenu(makeSurface({ period: "5m", bars: weekendMinute, barTime: weekendMinute[1]!.t }), { x: 200, y: 120 }));
    expect(minuteItem?.label).toBe("이 날로 과거 보기 · 2026-11-06");
    expect(minuteItem?.disabled).toBe(true);
    expect(minuteItem?.disabledReason).toBe("마지막 실시간 봉");
  });

  test("이미 과거 보기 상태일 때는 잘린 마지막 과거 봉을 비활성화하지 않는다", () => {
    useJumpBadgeStore.getState().setJumpBadge(CELL, {
      date: "2026-11-06",
      viewingDate: "2026-11-06",
      receiving: false,
      returningToLive: false,
      unadjustedDays: [],
      compareHidden: false,
    });
    const cutBars = [barAt("2026-11-05"), barAt("2026-11-06")];
    const items = emptyAreaMenu(makeSurface({ period: "D", bars: cutBars, barTime: cutBars[1]!.t }), { x: 200, y: 120 });
    const pastItem = findPastViewItem(items);

    expect(pastItem?.label).toBe("이 날로 과거 보기 · 2026-11-06");
    expect(pastItem?.disabled).toBe(false);
    expect(pastItem?.disabledReason).toBeUndefined();
  });

  test("틱 리플레이가 활성 중이면 과거 보기 메뉴 항목을 숨긴다", () => {
    const target = minuteBars[0]!;
    const items = emptyAreaMenu(
      makeSurface({ period: "5m", bars: minuteBars, barTime: target.t, tickReplayActive: true }),
      { x: 100, y: 120 },
    );
    expect(findPastViewItem(items)).toBeUndefined();
  });

  test("관심종목에 넣기는 그룹 수와 담김 여부에 상관없이 keepOpen 피커 콜백을 연다", () => {
    const findWatchItem = (items: readonly MenuItem[]) =>
      items.find((item): item is Extract<MenuItem, { kind: "action" }> => item.kind === "action" && item.label === "관심종목에 넣기");
    useUiStore.setState((s) => ({ ...s, prefs: { ...s.prefs } }));
    const openPicker = vi.fn();
    const watchItem = () => findWatchItem(emptyAreaMenu(makeSurface({ period: "D", bars: dailyBars, barTime: dailyBars[0]!.t }), { x: 100, y: 120 }, null, openPicker));

    useWatchlistStore.getState().load(
      [{ id: "L", name: "기본", symbols: [], groups: [{ id: "g1", name: "기본", symbols: [] }] }],
      1,
    );
    const singleItem = watchItem();
    expect(singleItem?.disabled).toBeUndefined();
    expect(singleItem?.keepOpen).toBe(true);
    singleItem?.onSelect();
    expect(openPicker).toHaveBeenCalledTimes(1);
    expect(useWatchlistStore.getState().lists[0]!.groups[0]!.symbols).toEqual([]);

    useWatchlistStore.getState().load(
      [{ id: "L", name: "기본", symbols: ["005930"], groups: [{ id: "g1", name: "기본", symbols: ["005930"] }] }],
      2,
    );
    const containedItem = watchItem();
    expect(containedItem?.disabled).toBeUndefined();
    expect(containedItem?.keepOpen).toBe(true);
    expect(containedItem?.hint).toBe(symbolMembershipHint(useWatchlistStore.getState().lists, "005930"));
    containedItem?.onSelect();
    expect(openPicker).toHaveBeenCalledTimes(2);

    useWatchlistStore.getState().load(
      [
        {
          id: "L",
          name: "기본",
          symbols: ["005930"],
          groups: [
            { id: "g1", name: "반도체", symbols: ["005930"] },
            { id: "g2", name: "AI", symbols: [] },
          ],
        },
        {
          id: "L2",
          name: "스윙",
          symbols: ["005930"],
          groups: [{ id: "g3", name: "단타", symbols: ["005930"] }],
        },
      ],
      3,
    );
    const multiItem = watchItem();
    expect(multiItem?.keepOpen).toBe(true);
    expect(multiItem?.hint).toBe("기본 외 1 ▸");
    multiItem?.onSelect();
    expect(openPicker).toHaveBeenCalledTimes(3);
  });
});

describe("emptyAreaMenu reorganized groups and diet", () => {
  const dailyBars = [barAt("2026-11-05"), barAt("2026-11-06"), barAt("2026-11-09")];
  const intradayBars = [barAt("2026-11-09T09:00:00+09:00"), barAt("2026-11-09T10:00:00+09:00")];

  test("축 자동 맞춤 항목이 메뉴에 표시되지 않는다", () => {
    const items = emptyAreaMenu(makeSurface({ period: "D", bars: dailyBars, barTime: dailyBars[0]!.t }), { x: 100, y: 120 });
    expect(actionLabels(items)).not.toContain("축 자동 맞춤");
  });

  describe("더 짧은 주기 차트에서 보기", () => {
    const jumpItem = (period: Period, barTime: number | null) =>
      emptyAreaMenu(makeSurface({ period, bars: period === "60m" ? intradayBars : dailyBars, barTime }), { x: 100, y: 120 })
        .find((item): item is Extract<MenuItem, { kind: "action" }> => item.kind === "action" && item.label.includes("차트에서 보기"));
    const clicked = dailyBars[0]!.t;

    test.each<{ name: string; source: Period; targets: Period[]; barTime: number; label: string }>([
      { name: "분봉 하나", source: "D", targets: ["15m"], barTime: clicked, label: "분봉차트에서 보기 · 2026-11-05" },
      { name: "분봉 여럿", source: "D", targets: ["5m", "1m"], barTime: clicked, label: "분봉차트에서 보기 · 2026-11-05" },
      { name: "일봉 하나", source: "W", targets: ["D"], barTime: dailyBars[2]!.t, label: "일봉차트에서 보기 · 2026-11-15" },
      { name: "주봉 하나", source: "M", targets: ["W"], barTime: barAt("2026-11-01").t, label: "주봉차트에서 보기 · 2026-11-30" },
      { name: "일봉과 분봉", source: "W", targets: ["D", "5m"], barTime: dailyBars[2]!.t, label: "짧은 주기 차트에서 보기 · 2026-11-15" },
      { name: "분봉에서 더 짧은 분봉", source: "60m", targets: ["5m"], barTime: intradayBars[0]!.t, label: "분봉차트에서 보기 · 2026-11-09 09:00" },
    ])("$name: 누른 봉 날짜와 대상 이름을 보이고 단축키는 표시하지 않는다", ({ source, targets, barTime, label }) => {
      const ids = [CELL_1, CELL_2];
      setLayoutCharts([{ id: CELL, symbol: "005930", period: source }, ...targets.map((period, i) => ({ id: ids[i]!, symbol: "005930", period }))]);
      const item = jumpItem(source, barTime);
      expect(item?.label).toBe(label);
      expect(item?.hint).toBeUndefined();
    });

    test("같은 종목의 더 짧은 주기 차트가 없으면 숨긴다", () => {
      setLayoutCharts([{ id: CELL, symbol: "005930", period: "D" }, { id: CELL_1, symbol: "000660", period: "5m" }]);
      expect(jumpItem("D", clicked)).toBeUndefined();
    });

    test("봉이 없는 오른쪽 여백에서는 숨긴다", () => {
      setLayoutCharts([{ id: CELL, symbol: "005930", period: "D" }, { id: CELL_1, symbol: "005930", period: "5m" }]);
      expect(jumpItem("D", clicked)).toBeDefined();
      expect(jumpItem("D", null)).toBeUndefined();
    });

    test("고르면 누른 봉의 날짜로 대상 차트를 옮긴다", () => {
      setLayoutCharts([{ id: CELL, symbol: "005930", period: "D" }, { id: CELL_1, symbol: "005930", period: "5m" }]);
      const jumpTo = vi.fn(async () => "moved" as const);
      detachController = attachController(CELL_1, { jumpTo } as unknown as ChartController);
      jumpItem("D", clicked)?.onSelect();
      expect(jumpTo).toHaveBeenCalledWith(expect.objectContaining({ date: "2026-11-05" }));
    });
  });

  test("드로잉 0개·숨김/잠금 OFF·클립보드 없음이면 드로잉 블록 전체를 숨기고 조건이 하나라도 켜지면 다시 표시한다", () => {
    const emptyItems = emptyAreaMenu(makeSurface({ period: "D", bars: dailyBars, barTime: dailyBars[0]!.t }), { x: 100, y: 120 });
    expect(headingLabels(emptyItems).some((l) => l.startsWith("드로잉 "))).toBe(false);
    expect(emptyItems.some((item) => item.kind === "check")).toBe(false);
    expect(actionLabels(emptyItems).some((l) => l.includes("모두 지우기"))).toBe(false);
    expect(emptyItems.at(-1)?.kind).toBe("action");

    const withHere = emptyAreaMenu(makeSurface({ period: "D", bars: dailyBars, barTime: dailyBars[0]!.t, drawings: [makeDrawing()] }), { x: 100, y: 120 });
    expect(headingLabels(withHere)).toContain("드로잉 1개");
    expect(actionLabels(withHere)).toContain("일봉 드로잉 모두 지우기…");

    const withOtherPeriod = emptyAreaMenu(makeSurface({ period: "D", bars: dailyBars, barTime: dailyBars[0]!.t, drawings: [makeDrawing({ periods: ["5m"] })] }), { x: 100, y: 120 });
    expect(headingLabels(withOtherPeriod)).toContain("드로잉 0개 · 모든 봉 주기 1개");

    useUiStore.getState().setDrawingPrefs({ hideAll: true });
    const withHideAll = emptyAreaMenu(makeSurface({ period: "D", bars: dailyBars, barTime: dailyBars[0]!.t }), { x: 100, y: 120 });
    expect(headingLabels(withHideAll)).toContain("드로잉 0개");

    useUiStore.getState().setDrawingPrefs({ hideAll: false, lockAll: true });
    const withLockAll = emptyAreaMenu(makeSurface({ period: "D", bars: dailyBars, barTime: dailyBars[0]!.t }), { x: 100, y: 120 });
    expect(headingLabels(withLockAll)).toContain("드로잉 0개");

    useUiStore.getState().setDrawingPrefs({ lockAll: false });
    const clip: Clip = { from: "005930", items: [makeDrawing()], pastes: 0 };
    useDrawingSession.setState({ clip });
    const withClip = emptyAreaMenu(makeSurface({ period: "D", bars: dailyBars, barTime: dailyBars[0]!.t }), { x: 100, y: 120 });
    expect(headingLabels(withClip)).toContain("드로잉 0개");
    expect(actionLabels(withClip)).toContain("붙여넣기");
  });

  test("도형 위 직접 우클릭(empty=false) 메뉴는 기존 항목을 유지한다", () => {
    const drawing = makeDrawing();
    const items = drawingMenu(makeSurface({ period: "D", bars: dailyBars, barTime: null, selected: [drawing] }));
    expect(actionLabels(items)).toEqual(["세부 설정…", "복사", "복제", "글자 고치기…", "잠금", "기본 스타일로", "지우기"]);
    expect(items.some((item) => item.kind === "check" && item.label === "순서·보이는 봉 주기")).toBe(true);
  });

  test("봉 좌표가 없고 드로잉·클립보드도 없으면 빈 영역 메뉴 항목이 0개다", () => {
    const surface = makeSurface({ period: "D", bars: dailyBars, barTime: null });
    (surface as unknown as { pointAt: () => null }).pointAt = () => null;
    useDrawingSession.setState({ clip: null });
    expect(emptyAreaMenu(surface, { x: 100, y: 120 })).toEqual([]);
    expect(emptyAreaMenu(surface, null)).toEqual([]);
  });
});

describe("emptyAreaMenu 고정 불일치 차트 틱 복기 차단", () => {
  const minuteBars = [
    barAt("2026-11-06T14:30:00+09:00"),
    barAt("2026-11-09T09:05:00+09:00"),
  ];

  function seedLockedMismatch() {
    const template = chartWindows(DEFAULT_LAYOUT)[0]!;
    useLayoutStore.setState({
      layout: {
        ...structuredClone(DEFAULT_LAYOUT),
        windows: [
          { ...template, id: CELL, symbol: "005930", period: "5m", link: "a" },
          { ...template, id: CELL_1, symbol: "000660", period: "1m", link: "a" },
        ],
      },
      lockedWindows: [CELL],
      groupSymbols: { a: "000660" },
    });
  }

  function findTickReplayItems(items: readonly MenuItem[]) {
    return items.filter(
      (item): item is Extract<MenuItem, { kind: "action" }> =>
        item.kind === "action" && (item.label === "이 시각부터 틱 복기" || item.label === "이 날 처음부터 틱 복기"),
    );
  }

  test("그룹 종목과 다른 종목으로 고정한 차트는 틱 복기 두 항목이 비활성화되고 replayBlockedReason을 보이며 선택해도 그룹 복기를 건드리지 않는다", () => {
    seedLockedMismatch();
    useReplayStore.getState().open("link:a", CELL_1, "000660");
    const items = emptyAreaMenu(
      makeSurface({ period: "5m", bars: minuteBars, barTime: minuteBars[0]!.t }),
      { x: 100, y: 120 },
      { days: new Set(["20261106"]), pending: false },
    );
    const replayItems = findTickReplayItems(items);
    expect(replayItems).toHaveLength(2);
    for (const item of replayItems) {
      expect(item.disabled).toBe(true);
      expect(item.disabledReason).toBe(replayBlockedReason("000660"));
      item.onSelect();
    }
    const namedItems = findTickReplayItems(
      emptyAreaMenu(
        makeSurface({ period: "5m", bars: minuteBars, barTime: minuteBars[0]!.t }),
        { x: 100, y: 120 },
        { days: new Set(["20261106"]), pending: false, blockedGroupName: "SK하이닉스" },
      ),
    );
    expect(namedItems).toHaveLength(2);
    for (const item of namedItems) {
      expect(item.disabled).toBe(true);
      expect(item.disabledReason).toBe(replayBlockedReason("SK하이닉스"));
      item.onSelect();
    }
    const replay = useReplayStore.getState().replays.get("link:a");
    expect(replay?.symbol).toBe("000660");
    expect(replay?.barCellId).toBe(CELL_1);
    expect(replay?.phase.kind).toBe("explore");
  });

  test("종목 고정을 풀거나 연동을 끄면 우클릭 틱 복기 두 항목이 다시 활성화되어 복기를 시작한다", () => {
    seedLockedMismatch();
    useLayoutStore.getState().toggleWindowLock(CELL, CELL_1);
    const unlockedItems = findTickReplayItems(
      emptyAreaMenu(
        makeSurface({ period: "5m", bars: minuteBars, barTime: minuteBars[0]!.t }),
        { x: 100, y: 120 },
        { days: new Set(["20261106"]), pending: false },
      ),
    );
    expect(unlockedItems).toHaveLength(2);
    for (const item of unlockedItems) {
      expect(item.disabled).toBe(false);
      expect(item.disabledReason).toBeUndefined();
    }
    unlockedItems[0]!.onSelect();
    expect(useReplayStore.getState().replays.get("link:a")?.barCellId).toBe(CELL);
    expect(useReplayStore.getState().replays.get("link:a")?.phase.kind).toBe("tick");

    useReplayStore.getState().closeAll();
    seedLockedMismatch();
    useLayoutStore.getState().setLink(CELL, null, CELL_1);
    const unlinkedItems = findTickReplayItems(
      emptyAreaMenu(
        makeSurface({ period: "5m", bars: minuteBars, barTime: minuteBars[0]!.t }),
        { x: 100, y: 120 },
        { days: new Set(["20261106"]), pending: false },
      ),
    );
    expect(unlinkedItems).toHaveLength(2);
    for (const item of unlinkedItems) {
      expect(item.disabled).toBe(false);
      expect(item.disabledReason).toBeUndefined();
    }
    unlinkedItems[1]!.onSelect();
    expect(useReplayStore.getState().replays.get(`cell:${CELL}`)?.barCellId).toBe(CELL);
    expect(useReplayStore.getState().replays.get(`cell:${CELL}`)?.phase.kind).toBe("tick");
  });
});
