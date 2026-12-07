import { expect, test } from "vitest";
import { allowsMany, isSingleton, MAX_WINDOWS, WINDOW_KIND_LIST, WINDOW_KINDS } from "./kinds";

test("창 종류는 열아홉 가지이고 지표와 계좌 모아보기만 하나이며 차트는 8개, 나머지는 창 상한까지 둘 수 있다", () => {
  expect(WINDOW_KIND_LIST).toEqual(["chart", "watchlist", "screener", "indicators", "trades", "book", "program", "brokers", "order", "ranking", "premarket", "scanner", "themes", "tape_matrix", "whale", "similar", "index_intraday", "investors", "portfolio"]);
  expect(WINDOW_KIND_LIST.filter(isSingleton)).toEqual(["indicators", "portfolio"]);
  expect(WINDOW_KIND_LIST.filter(allowsMany)).toEqual(WINDOW_KIND_LIST.filter((kind) => kind !== "indicators" && kind !== "portfolio"));
  expect(WINDOW_KINDS.chart.maxCount).toBe(8);
  expect(MAX_WINDOWS).toBe(50);
  expect(WINDOW_KIND_LIST.filter((kind) => kind !== "chart" && kind !== "indicators" && kind !== "portfolio").map((kind) => WINDOW_KINDS[kind].maxCount)).toEqual(Array(16).fill(MAX_WINDOWS));
});

test("차트와 시세 창은 연동 색을 따르고 관심종목·스크리너·순위·스캐너·테마·그리드·고래 체결·유사 패턴은 보낸다", () => {
  expect(WINDOW_KIND_LIST.map((kind) => [kind, WINDOW_KINDS[kind].home, WINDOW_KINDS[kind].link])).toEqual([
    ["chart", "wide", "follows"],
    ["watchlist", "side", "sends"],
    ["screener", "side", "sends"],
    ["indicators", "side", "none"],
    ["trades", "side", "follows"],
    ["book", "side", "follows"],
    ["program", "side", "follows"],
    ["brokers", "wide", "follows"],
    ["order", "side", "follows"],
    ["ranking", "side", "sends"],
    ["premarket", "wide", "follows"],
    ["scanner", "side", "sends"],
    ["themes", "side", "sends"],
    ["tape_matrix", "wide", "sends"],
    ["whale", "side", "sends"],
    ["similar", "side", "sends"],
    ["index_intraday", "side", "sends"],
    ["investors", "side", "follows"],
    ["portfolio", "wide", "sends"],
  ]);
});

test("시세 창의 이름과 최소 크기는 제안을 따른다", () => {
  expect(["trades", "book", "program", "brokers", "premarket"].map((kind) => [WINDOW_KINDS[kind as "trades"].name, WINDOW_KINDS[kind as "trades"].minSize])).toEqual([
    ["체결", { w: 220, h: 200 }],
    ["10호가", { w: 220, h: 200 }],
    ["프로그램 체결", { w: 200, h: 240 }],
    ["거래원 입체분석", { w: 480, h: 320 }],
    ["장전 동시호가", { w: 420, h: 320 }],
  ]);
});
