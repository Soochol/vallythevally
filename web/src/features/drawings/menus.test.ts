import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import type { Period } from "../../api/generated/Period";
import type { DrawingSurface } from "../../chart/drawings/DrawingSurface";
import { windowId } from "../../layout/kinds";
import { useJumpBadgeStore } from "../../stores/jumpBadge";
import { useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import type { MenuItem } from "../menu/Menu";
import { drawingMenu } from "./menus";

const jumpCellToDate = vi.hoisted(() => vi.fn(async () => {}));

vi.mock("../jump/jumpDateAction", () => ({ jumpCellToDate }));

const CELL = windowId("cell-0");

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

function makeSurface(input: { period: Period; bars: readonly Bar[]; barTime: number | null; tickReplayActive?: boolean }): DrawingSurface {
  const stub = {
    cellId: CELL,
    selected: () => [],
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
      drawings: () => [],
      commitWithUndo: vi.fn(),
    },
    placeHorizontalLine: vi.fn(),
    fitPriceScale: vi.fn(),
    paste: vi.fn(),
  };
  return stub as unknown as DrawingSurface;
}

function findPastViewItem(items: readonly MenuItem[]) {
  return items.find(
    (item): item is Extract<MenuItem, { kind: "action" }> =>
      item.kind === "action" && item.label.startsWith("이 날로 과거 보기"),
  );
}

function actionLabel(item: MenuItem | undefined): string | undefined {
  return item?.kind === "action" ? item.label : undefined;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-09T10:00:00+09:00"));
  jumpCellToDate.mockClear();
  useJumpBadgeStore.setState({ byCell: {}, calendarCellId: null });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("drawingMenu past-view item", () => {
  const dailyBars = [barAt("2026-11-05"), barAt("2026-11-06"), barAt("2026-11-09")];
  const minuteBars = [
    barAt("2026-11-06T14:30:00+09:00"),
    barAt("2026-11-09T09:05:00+09:00"),
    barAt("2026-11-09T10:00:00+09:00"),
  ];

  test("일봉 과거 봉 우클릭 시 머리글 바로 아래 항목을 활성화해 노출하고 클릭 시 jumpCellToDate를 호출한다", () => {
    const target = dailyBars[0]!;
    const items = drawingMenu(makeSurface({ period: "D", bars: dailyBars, barTime: target.t }), true, { x: 100, y: 120 });

    expect(items[0]?.kind).toBe("heading");
    expect(items[1]?.kind).toBe("action");
    expect(items[2]?.kind).toBe("separator");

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
    const items = drawingMenu(makeSurface({ period, bars: minuteBars, barTime: target.t }), true, { x: 100, y: 120 });
    const pastItem = findPastViewItem(items);

    expect(pastItem?.label).toBe("이 날로 과거 보기 · 2026-11-06");
    expect(pastItem?.disabled).toBe(false);
    expect(pastItem?.disabledReason).toBeUndefined();

    pastItem?.onSelect();
    expect(jumpCellToDate).toHaveBeenCalledWith(CELL, "2026-11-06");
  });

  test("분봉에 틱 복기 항목이 함께 있을 때 과거 보기와 틱 복기 아래 구분선을 한 번만 넣는다", () => {
    const target = minuteBars[0]!;
    const items = drawingMenu(
      makeSurface({ period: "5m", bars: minuteBars, barTime: target.t }),
      true,
      { x: 100, y: 120 },
      false,
      () => {},
      { days: new Set(["20261106"]), pending: false },
    );

    expect(items[0]?.kind).toBe("heading");
    expect(actionLabel(items[1])).toBe("이 날로 과거 보기 · 2026-11-06");
    expect(actionLabel(items[2])).toBe("이 날 처음부터 틱 복기");
    expect(actionLabel(items[3])).toBe("이 시각부터 틱 복기");
    expect(items[4]?.kind).toBe("separator");
  });

  test.each<Period>(["W", "M", "Q", "Y"])("%s 주기에서는 항목을 표시하지 않는다", (period) => {
    const items = drawingMenu(makeSurface({ period, bars: dailyBars, barTime: dailyBars[0]!.t }), true, { x: 100, y: 120 });
    expect(findPastViewItem(items)).toBeUndefined();
  });

  test.each<Period>(["D", "5m"])("%s 오른쪽 빈 여백 우클릭(barTimeAt === null)에서는 항목과 구분선을 숨긴다", (period) => {
    const bars = period === "D" ? dailyBars : minuteBars;
    const items = drawingMenu(makeSurface({ period, bars, barTime: null }), true, { x: 300, y: 120 });
    expect(findPastViewItem(items)).toBeUndefined();
    expect(items[0]?.kind).toBe("heading");
    expect(actionLabel(items[1])).toBe("이 가격에 수평선");
  });

  test("일봉 오늘 봉 우클릭 시 항목을 비활성화하고 사유를 표시한다", () => {
    const todayBar = dailyBars[2]!;
    const items = drawingMenu(makeSurface({ period: "D", bars: dailyBars, barTime: todayBar.t }), true, { x: 200, y: 120 });
    const pastItem = findPastViewItem(items);

    expect(pastItem?.label).toBe("이 날로 과거 보기 · 2026-11-09");
    expect(pastItem?.disabled).toBe(true);
    expect(pastItem?.disabledReason).toBe("오늘 봉");
  });

  test("분봉 오늘 날짜의 장중 이전 시각 봉 우클릭 시에도 항목을 비활성화한다", () => {
    const earlierTodayBar = minuteBars[1]!;
    const items = drawingMenu(makeSurface({ period: "5m", bars: minuteBars, barTime: earlierTodayBar.t }), true, { x: 200, y: 120 });
    const pastItem = findPastViewItem(items);

    expect(pastItem?.label).toBe("이 날로 과거 보기 · 2026-11-09");
    expect(pastItem?.disabled).toBe(true);
    expect(pastItem?.disabledReason).toBe("오늘 봉");
  });

  test("휴장일 실시간 차트에서 마지막 실시간 거래일 봉(일봉·분봉) 우클릭 시 항목을 비활성화한다", () => {
    vi.setSystemTime(new Date("2026-11-07T12:00:00+09:00"));
    const weekendDaily = [barAt("2026-11-05"), barAt("2026-11-06")];
    const dailyItem = findPastViewItem(drawingMenu(makeSurface({ period: "D", bars: weekendDaily, barTime: weekendDaily[1]!.t }), true, { x: 200, y: 120 }));
    expect(dailyItem?.label).toBe("이 날로 과거 보기 · 2026-11-06");
    expect(dailyItem?.disabled).toBe(true);
    expect(dailyItem?.disabledReason).toBe("마지막 실시간 봉");

    const weekendMinute = [barAt("2026-11-05T15:00:00+09:00"), barAt("2026-11-06T09:30:00+09:00"), barAt("2026-11-06T15:30:00+09:00")];
    const minuteItem = findPastViewItem(drawingMenu(makeSurface({ period: "5m", bars: weekendMinute, barTime: weekendMinute[1]!.t }), true, { x: 200, y: 120 }));
    expect(minuteItem?.label).toBe("이 날로 과거 보기 · 2026-11-06");
    expect(minuteItem?.disabled).toBe(true);
    expect(minuteItem?.disabledReason).toBe("마지막 실시간 봉");
  });

  test("이미 과거 보기 상태일 때는 잘린 마지막 과거 봉을 비활성화하지 않는다", () => {
    useJumpBadgeStore.getState().setJumpBadge(CELL, {
      date: "2026-11-06",
      viewingDate: "2026-11-06",
      receiving: false,
      unadjustedDays: [],
      compareHidden: false,
    });
    const cutBars = [barAt("2026-11-05"), barAt("2026-11-06")];
    const items = drawingMenu(makeSurface({ period: "D", bars: cutBars, barTime: cutBars[1]!.t }), true, { x: 200, y: 120 });
    const pastItem = findPastViewItem(items);

    expect(pastItem?.label).toBe("이 날로 과거 보기 · 2026-11-06");
    expect(pastItem?.disabled).toBe(false);
    expect(pastItem?.disabledReason).toBeUndefined();
  });

  test("틱 리플레이가 활성 중이면 과거 보기 메뉴 항목을 숨긴다", () => {
    const target = minuteBars[0]!;
    const items = drawingMenu(
      makeSurface({ period: "5m", bars: minuteBars, barTime: target.t, tickReplayActive: true }),
      true,
      { x: 100, y: 120 },
    );
    expect(findPastViewItem(items)).toBeUndefined();
  });

  test("관심종목에 넣기는 단일 그룹이면 즉시 추가하고 그룹이 2개 이상이면 그룹 피커 콜백을 keepOpen으로 연다", () => {
    const findWatchItem = (items: readonly MenuItem[]) =>
      items.find((item): item is Extract<MenuItem, { kind: "action" }> => item.kind === "action" && item.label === "관심종목에 넣기");
    useUiStore.setState((s) => ({ ...s, prefs: { ...s.prefs, activeWatchlistId: "L" } }));

    useWatchlistStore.getState().load(
      [{ id: "L", name: "기본", symbols: [], groups: [{ id: "g1", name: "기본", symbols: [] }] }],
      1,
    );
    const openPicker = vi.fn();
    const singleItem = findWatchItem(drawingMenu(makeSurface({ period: "D", bars: dailyBars, barTime: dailyBars[0]!.t }), true, { x: 100, y: 120 }, false, () => {}, null, openPicker));
    expect(singleItem?.disabled).toBe(false);
    expect(singleItem?.keepOpen).toBeUndefined();
    singleItem?.onSelect();
    expect(openPicker).not.toHaveBeenCalled();
    expect(useWatchlistStore.getState().lists[0]!.groups[0]!.symbols).toEqual(["005930"]);

    useWatchlistStore.getState().load(
      [{
        id: "L",
        name: "기본",
        symbols: ["005930"],
        groups: [
          { id: "g1", name: "반도체", symbols: ["005930"] },
          { id: "g2", name: "AI", symbols: [] },
        ],
      }],
      2,
    );
    const multiItem = findWatchItem(drawingMenu(makeSurface({ period: "D", bars: dailyBars, barTime: dailyBars[0]!.t }), true, { x: 100, y: 120 }, false, () => {}, null, openPicker));
    expect(multiItem?.disabled).toBeUndefined();
    expect(multiItem?.keepOpen).toBe(true);
    expect(multiItem?.hint).toBe("반도체 ▸");
    multiItem?.onSelect();
    expect(openPicker).toHaveBeenCalledTimes(1);
  });
});
