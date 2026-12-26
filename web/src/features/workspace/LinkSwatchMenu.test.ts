import { expect, test } from "vitest";
import { SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
import { windowId } from "../../layout/kinds";
import type { WindowState } from "../../stores/layout";
import { describeLinkSwatch } from "./LinkSwatchMenu";

const CHART: WindowState = { id: windowId("c1"), link: "a", kind: "chart", symbol: "005930", period: "D", chartSettings: SAVED_CHART_BASE_SETTINGS };
const ORDER: WindowState = { id: windowId("order"), link: "a", kind: "order", venue: "krx" };
const ORPHAN_ORDER: WindowState = { id: windowId("order"), link: "d", kind: "order", venue: "krx" };
const PINNED_ORDER_B: WindowState = { id: windowId("order"), link: "b", kind: "order", venue: "krx", symbol: "035420" };
const UNLINKED_ORDER_WITH_SYMBOL: WindowState = { id: windowId("order"), link: null, kind: "order", venue: "krx", symbol: "035420" };
const WATCHLIST: WindowState = { id: windowId("watchlist"), link: null, kind: "watchlist" };
const LINKED_WATCHLIST: WindowState = { id: windowId("watchlist"), link: "d", kind: "watchlist" };

test("끔 설명은 창 종류와 고정 여부에 맞춰 실제 동작을 정직하게 안내한다", () => {
  expect(describeLinkSwatch({ window: CHART, link: null, count: 0, locked: false, groupSymbolName: null, seedSymbolName: null }))
    .toBe("끔 · 이 창만 따로 봅니다");
  expect(describeLinkSwatch({ window: ORDER, link: null, count: 0, locked: false, groupSymbolName: null, seedSymbolName: null }))
    .toBe("끔 · 활성 차트 종목을 따릅니다");
  expect(describeLinkSwatch({ window: ORDER, link: null, count: 0, locked: true, groupSymbolName: null, seedSymbolName: null }))
    .toBe("끔 · 고정된 종목을 유지합니다");
  expect(describeLinkSwatch({ window: UNLINKED_ORDER_WITH_SYMBOL, link: null, count: 0, locked: false, groupSymbolName: null, seedSymbolName: null }))
    .toBe("끔 · 이 창만 따로 봅니다");
  expect(describeLinkSwatch({ window: WATCHLIST, link: null, count: 0, locked: false, groupSymbolName: null, seedSymbolName: null }))
    .toBe("끔 · 다른 창으로 보내지 않습니다");
});

test("색 견본 설명은 대상 색의 그룹 종목과 빈 색 시드 유지를 정확히 구분한다", () => {
  expect(describeLinkSwatch({ window: ORDER, link: "b", count: 1, locked: false, groupSymbolName: "삼성전자", seedSymbolName: null }))
    .toBe("2 · 삼성전자 · 창 1개");
  expect(describeLinkSwatch({ window: ORDER, link: "b", count: 0, locked: false, groupSymbolName: null, seedSymbolName: "SK하이닉스" }))
    .toBe("2 · 비어 있음 · SK하이닉스 유지");
  expect(describeLinkSwatch({ window: ORDER, link: "b", count: 1, locked: false, groupSymbolName: null, seedSymbolName: "SK하이닉스" }))
    .toBe("2 · 창 1개 · SK하이닉스 유지");
  expect(describeLinkSwatch({ window: ORDER, link: "a", count: 0, locked: false, groupSymbolName: "SK하이닉스", seedSymbolName: null }))
    .toBe("1 · SK하이닉스 · 이 창만 사용");
  expect(describeLinkSwatch({ window: WATCHLIST, link: "a", count: 2, locked: false, groupSymbolName: "삼성전자", seedSymbolName: null }))
    .toBe("1 · 삼성전자 · 창 2개");
  expect(describeLinkSwatch({ window: WATCHLIST, link: "j", count: 0, locked: false, groupSymbolName: null, seedSymbolName: null }))
    .toBe("10 · 아직 이 그룹을 쓰는 창이 없습니다");
});

test("본인 창이 속한 빈 색과 개별 고정만 있는 빈 색을 오표시하지 않는다", () => {
  expect(describeLinkSwatch({ window: ORPHAN_ORDER, link: "d", count: 0, locked: false, groupSymbolName: null, seedSymbolName: null }))
    .toBe("4 · 이 창만 사용 · 종목 없음");
  expect(describeLinkSwatch({ window: PINNED_ORDER_B, link: "b", count: 1, locked: true, groupSymbolName: null, seedSymbolName: null }))
    .toBe("2 · 창 1개 · 종목 없음");
  expect(describeLinkSwatch({ window: PINNED_ORDER_B, link: "c", count: 0, locked: true, groupSymbolName: null, seedSymbolName: "NAVER" }))
    .toBe("3 · 비어 있음 · NAVER 유지");
  expect(describeLinkSwatch({ window: LINKED_WATCHLIST, link: "d", count: 0, locked: false, groupSymbolName: null, seedSymbolName: null }))
    .toBe("4 · 이 창만 사용");
  expect(describeLinkSwatch({ window: WATCHLIST, link: "b", count: 1, locked: false, groupSymbolName: null, seedSymbolName: null }))
    .toBe("2 · 창 1개 · 종목 없음");
  expect(describeLinkSwatch({ window: ORDER, link: "b", count: 1, locked: false, groupSymbolName: null, seedSymbolName: null }))
    .toBe("2 · 창 1개 · 종목 없음");
});
