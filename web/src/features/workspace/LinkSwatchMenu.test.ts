import { expect, test } from "vitest";
import { DEFAULT_CHART_SETTINGS } from "../../chart/settings";
import { windowId } from "../../layout/kinds";
import type { WindowState } from "../../stores/layout";
import { describeLinkSwatch } from "./LinkSwatchMenu";

const CHART: WindowState = { id: windowId("c1"), link: "a", kind: "chart", symbol: "005930", period: "D", chartSettings: DEFAULT_CHART_SETTINGS };
const ORDER: WindowState = { id: windowId("order"), link: "a", kind: "order", venue: "krx" };
const WATCHLIST: WindowState = { id: windowId("watchlist"), link: null, kind: "watchlist" };

test("끔 설명은 창 종류와 고정 여부에 맞춰 실제 동작을 정직하게 안내한다", () => {
  expect(describeLinkSwatch({ window: CHART, link: null, count: 0, locked: false, targetSymbolName: null, currentSymbolName: "삼성전자" }))
    .toBe("끔 · 이 창만 따로 봅니다");
  expect(describeLinkSwatch({ window: ORDER, link: null, count: 0, locked: false, targetSymbolName: null, currentSymbolName: "SK하이닉스" }))
    .toBe("끔 · 활성 차트 종목을 따릅니다");
  expect(describeLinkSwatch({ window: ORDER, link: null, count: 0, locked: true, targetSymbolName: null, currentSymbolName: "SK하이닉스" }))
    .toBe("끔 · 고정된 종목을 유지합니다");
  expect(describeLinkSwatch({ window: WATCHLIST, link: null, count: 0, locked: false, targetSymbolName: null, currentSymbolName: null }))
    .toBe("끔 · 다른 창으로 보내지 않습니다");
});

test("색 견본 설명은 대상 색의 종목 또는 빈 색 시드 유지를 미리 보여 준다", () => {
  expect(describeLinkSwatch({ window: ORDER, link: "b", count: 1, locked: false, targetSymbolName: "삼성전자", currentSymbolName: "SK하이닉스" }))
    .toBe("B · 삼성전자 · 창 1개");
  expect(describeLinkSwatch({ window: ORDER, link: "b", count: 0, locked: false, targetSymbolName: null, currentSymbolName: "SK하이닉스" }))
    .toBe("B · 비어 있음 · SK하이닉스 유지");
  expect(describeLinkSwatch({ window: ORDER, link: "b", count: 1, locked: false, targetSymbolName: null, currentSymbolName: "SK하이닉스" }))
    .toBe("B · 창 1개 · SK하이닉스 유지");
  expect(describeLinkSwatch({ window: ORDER, link: "a", count: 0, locked: false, targetSymbolName: null, currentSymbolName: "SK하이닉스" }))
    .toBe("A · SK하이닉스 · 이 창만 사용");
  expect(describeLinkSwatch({ window: WATCHLIST, link: "a", count: 2, locked: false, targetSymbolName: "삼성전자", currentSymbolName: null }))
    .toBe("A · 삼성전자 · 창 2개");
  expect(describeLinkSwatch({ window: WATCHLIST, link: "j", count: 0, locked: false, targetSymbolName: null, currentSymbolName: null }))
    .toBe("J · 아직 이 색을 쓰는 창이 없습니다");
});
