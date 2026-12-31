import { expect, test } from "vitest";
import type { Layout } from "../../api/generated/Layout";
import type { LayoutWindow } from "../../api/generated/LayoutWindow";
import { carriesPinnedSymbol, WINDOW_FAMILIES, WINDOW_KIND_LIST, WINDOW_KINDS, type WindowKind } from "../../layout/kinds";
import { defaultRanking } from "../../layout/ranking";
import { readDraftWindows, restoreLayout } from "../../persist/restore";
import { toWireWindow, type WireWindow } from "../../persist/windowStates";
import { chartWindows, DEFAULT_LAYOUT } from "../../stores/layout";
import { WINDOW_KIND_VIEWS } from "./windowKindViews";
import { filterWindowKindGroups } from "./windowPalette";

const CHART: WireWindow<"chart"> = { ...(toWireWindow(chartWindows(DEFAULT_LAYOUT)[0]!) as WireWindow<"chart">), id: "base-chart", link: "a" };

const SAMPLES: { readonly [K in WindowKind]: WireWindow<K> } = {
  chart: { ...CHART, id: "w-chart", link: "b" },
  watchlist: { id: "w-watchlist", link: "a", kind: "watchlist", grid: { cols: 2, rows: 1, slots: ["list-a", "list-b"] } },
  screener: { id: "w-screener", link: "c", kind: "screener", screen: "screen-1" },
  trades: { id: "w-trades", link: "a", kind: "trades", symbol: "005930" },
  book: { id: "w-book", link: "a", kind: "book", symbol: "005930" },
  program: { id: "w-program", link: null, kind: "program", symbol: "000660" },
  brokers: { id: "w-brokers", link: "d", kind: "brokers", symbol: "000660", view: "table", cards: "numbers" },
  order: { id: "w-order", link: "a", kind: "order", venue: "nxt", symbol: "005930" },
  normal_order: { id: "w-normal-order", link: "a", kind: "normal_order" },
  ranking: { id: "w-ranking", link: "e", kind: "ranking", ranking: defaultRanking() },
  premarket: { id: "w-premarket", link: "a", kind: "premarket", symbol: "035720" },
  themes: { id: "w-themes", link: null, kind: "themes" },
  tape_matrix: { id: "w-tape-matrix", link: null, kind: "tape_matrix", grid: { cols: 2, rows: 1, cells: [null, { symbol: "005930", venue: "nxt" }] }, show: { rate: false, bars: true, totals: true, vi: true, skip: true, divider: true } },
  whale: { id: "w-whale", link: "f", kind: "whale" },
  similar: {
    id: "w-similar",
    link: "a",
    kind: "similar",
    lastRef: { code: "005930", start: "2024-02-26", end: "2024-02-29" },
    filters: { align: true, pos: false, dtw: false, vol: "off", slope: "off", slope60: false, barPosition: false, dir: "all", period: "5y", scope: "all" },
  },
  index_intraday: { id: "w-index", link: null, kind: "index_intraday", series: ["kosdaq", "kospi200Futures"] },
  investors: { id: "w-investors", link: "a", kind: "investors", view: { unit: "shares", period: "d60", party: "foreign", graph: true } },
  news: { id: "w-news", link: "a", kind: "news", scope: "all" },
};

const storedLayout = (windows: LayoutWindow[]): Layout => ({ id: "kinds", name: "kinds", sync: DEFAULT_LAYOUT.sync, windows, placement: {}, updatedAt: 0, revision: 1 });

const familiesOf = (kind: WindowKind) => WINDOW_FAMILIES.filter((family) => (family.kinds as readonly WindowKind[]).includes(kind));

test.each(WINDOW_KIND_LIST)("%s 창 종류는 이름·크기·묶음·아이콘·내용을 모두 가진다", (kind) => {
  const spec = WINDOW_KINDS[kind];
  expect(spec.name.trim()).not.toBe("");
  expect(spec.maxCount).toBeGreaterThan(0);
  expect(spec.defaultSize.w).toBeGreaterThan(0);
  expect(spec.defaultSize.h).toBeGreaterThan(0);
  expect(familiesOf(kind)).toHaveLength(1);
  expect(WINDOW_KIND_VIEWS[kind].Icon).toBeTypeOf("function");
  expect(WINDOW_KIND_VIEWS[kind].content.Content).toBeDefined();
  expect(filterWindowKindGroups(spec.name).flatMap((group) => group.kinds)).toContain(kind);
});

test("창 종류마다 아이콘이 다르다", () => {
  expect(new Set(WINDOW_KIND_LIST.map((kind) => WINDOW_KIND_VIEWS[kind].Icon)).size).toBe(WINDOW_KIND_LIST.length);
});

test.each(WINDOW_KIND_LIST)("%s 창 상태는 미저장 본문 검사·복원·저장 모양을 거쳐 그대로 돌아온다", async (kind) => {
  const windows: LayoutWindow[] = [CHART, SAMPLES[kind]];
  expect(readDraftWindows(windows)).toEqual(windows);
  const first = await restoreLayout(storedLayout(windows), { unsaved: () => null }, []);
  const wire = first.layout.windows.map(toWireWindow);
  expect(wire).toEqual(windows);
  const second = await restoreLayout(storedLayout(wire), { unsaved: () => null }, []);
  expect(second.layout.windows).toEqual(first.layout.windows);
  expect(second.dirty).toBe(false);
});

test.each(WINDOW_KIND_LIST.filter((kind) => kind !== "chart"))("%s 창은 고정 종목을 가지는 종류일 때만 지수 고정을 거절한다", (kind) => {
  const pinnedIndex = { ...SAMPLES[kind], symbol: "IDX:KOSPI" };
  expect(readDraftWindows([CHART, pinnedIndex]) === null).toBe(carriesPinnedSymbol(kind));
});
