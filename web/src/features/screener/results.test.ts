import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import { DEFAULT_SORT, nextSort, sortRows } from "../../lib/screener";
import { activeScreenerColumns, autoScreenerColumns } from "./ScreenerColumnPicker";
import { ResultTable } from "./ResultTable";
import { computeAnchoredScrollTop, nextResult, resultKeyAction } from "./results";

const screen: Screen = { id: "s", name: "신고가", markets: [], exclude: [], conditions: [] };
const rows: ScreenerRow[] = [
  { symbol: "005930", name: "삼성전자", close: 70000, changeRate: 2.5, matchedDate: "2026-11-12", latestBarDate: "2026-11-12", provisional: false },
  { symbol: "000660", name: "가상하이닉스", close: 180000, changeRate: -1.5, matchedDate: "2026-11-11", latestBarDate: "2026-11-11", provisional: true },
  { symbol: "035420", name: "다음", close: 180000, changeRate: null, matchedDate: "2026-11-10", latestBarDate: "2026-11-12", provisional: false },
];

test("모든 열을 양방향으로 정렬하고 알 수 없는 등락률은 마지막에 둔다", () => {
  for (const [key, expected] of [
    ["name", ["000660", "035420", "005930"]],
    ["close", ["005930", "000660", "035420"]],
    ["changeRate", ["000660", "005930", "035420"]],
    ["matchedDate", ["035420", "000660", "005930"]],
  ] as const) {
    expect(sortRows(rows, { key, descending: false }).map((row) => row.symbol)).toEqual(expected);
    const descending = nextSort({ key, descending: false }, key);
    expect(descending.descending).toBe(true);
    const sorted = sortRows(rows, descending);
    expect(sorted[0]?.symbol).toBe(key === "name" || key === "changeRate" || key === "matchedDate" ? "005930" : "000660");
  }
  expect(rows[0]?.symbol).toBe("005930");
});

test("↑↓는 표시 순서로 이동하고 양 끝과 빈 결과에서는 멈춘다", () => {
  const sorted = sortRows(rows, { key: "close", descending: true });
  expect(nextResult(sorted, null, 1)).toBe("000660");
  expect(nextResult(sorted, null, -1)).toBe("005930");
  expect(nextResult(sorted, "000660", 1)).toBe("035420");
  expect(nextResult(sorted, "000660", -1)).toBeNull();
  expect(nextResult(sorted, "005930", 1)).toBeNull();
  expect(nextResult([], null, 1)).toBeNull();
});

const key = (key: string, patch: Partial<KeyboardEvent> = {}) => ({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isComposing: false, defaultPrevented: false, ...patch });

test("Ctrl+Enter는 실행, ↑↓는 이동이고 Enter 단독·다른 조합과 조합 중 입력은 무시한다", () => {
  expect(resultKeyAction(key("Enter", { ctrlKey: true }))).toEqual({ kind: "run" });
  expect(resultKeyAction(key("Enter", { metaKey: true }))).toEqual({ kind: "run" });
  expect(resultKeyAction(key("Enter"))).toBeNull();
  expect(resultKeyAction(key("ArrowDown"))).toEqual({ kind: "move", step: 1 });
  expect(resultKeyAction(key("ArrowUp"))).toEqual({ kind: "move", step: -1 });
  for (const patch of [{ isComposing: true }, { defaultPrevented: true }, { altKey: true }, { shiftKey: true }, { ctrlKey: true }]) {
    expect(resultKeyAction(key("ArrowDown", patch))).toBeNull();
  }
});

test("결과 표는 세 열과 정렬·선택 상태, 오래된 일봉·잠정 정보를 읽을 수 있게 표시한다", () => {
  const html = renderToStaticMarkup(createElement(ResultTable, { screen, rows, asOf: "2026-11-12", selected: "000660", sort: nextSort(DEFAULT_SORT, "close"), onSort: () => {}, onSelect: () => {}, onOpenInCell: () => {} }));
  expect(html.match(/scope="col"/g)).toHaveLength(3);
  expect(html).toContain('aria-sort="descending"');
  expect(html).toContain('aria-label="현재가 순으로 정렬"');
  expect(html).not.toContain("충족일");
  expect(html).not.toContain("첫 봉 조건 일치");
  expect(html).toContain('aria-selected="true"');
  expect(html).not.toContain("--sel-ring");
  expect(html).not.toContain("shadow-[inset_0_1px_0_var(--line-subtle)]");
  expect(html).not.toContain("focus-visible:shadow");
  expect(html).toContain("삼성전자");
  expect(html).toContain("최신 일봉 2026-11-11 · 당일 요약 잠정");
  expect(html).toContain("11-11");
  expect(html).toContain("−1.50%");
  expect(html).not.toContain("시가총액");
  expect(html).not.toContain("60일");
});

test("미시 조건이 있으면 프로그램·고래·VI 열을 자동 표시하고 일반 조건은 수동 선택 시에만 표시한다", () => {
  const microScreen: Screen = {
    ...screen,
    conditions: [
      { kind: "program_net_buy", days: 2, minMillionWon: 100, maxMillionWon: null },
      { kind: "whale_net_buy", days: 1, minMillionWon: null, maxMillionWon: null },
      { kind: "vi_triggered", days: 1, minCount: 1 },
    ],
  };
  const microRows: ScreenerRow[] = [
    { ...rows[0]!, programNetMillionWon: 1300, whaleNetMillionWon: 800, viCount: 2 },
    { ...rows[1]!, programNetMillionWon: -250, whaleNetMillionWon: 1200, viCount: 1 },
  ];
  expect(sortRows(microRows, { key: "programNetMillionWon", descending: true }).map((r) => r.symbol)).toEqual(["005930", "000660"]);
  expect(sortRows(microRows, { key: "whaleNetMillionWon", descending: true }).map((r) => r.symbol)).toEqual(["000660", "005930"]);
  expect(sortRows(microRows, { key: "viCount", descending: true }).map((r) => r.symbol)).toEqual(["005930", "000660"]);
  expect([...autoScreenerColumns(screen.conditions)]).toEqual([]);
  expect([...autoScreenerColumns(microScreen.conditions)]).toEqual(["programNetMillionWon", "whaleNetMillionWon", "viCount"]);
  expect(activeScreenerColumns(screen.conditions, ["programNetMillionWon"], [])).toEqual(["programNetMillionWon"]);
  const plainHtml = renderToStaticMarkup(createElement(ResultTable, { screen, rows: microRows, asOf: "2026-11-12", selected: "005930", sort: DEFAULT_SORT, onSort: () => {}, onSelect: () => {}, onOpenInCell: () => {} }));
  expect(plainHtml.match(/scope="col"/g)).toHaveLength(3);
  const html = renderToStaticMarkup(createElement(ResultTable, { screen: microScreen, rows: microRows, asOf: "2026-11-12", selected: "005930", sort: nextSort(DEFAULT_SORT, "programNetMillionWon"), onSort: () => {}, onSelect: () => {}, onOpenInCell: () => {} }));
  expect(html.match(/scope="col"/g)).toHaveLength(6);
  expect(html).toContain('aria-label="프로그램 순으로 정렬"');
  expect(html).toContain('aria-label="고래 순으로 정렬"');
  expect(html).toContain('aria-label="VI 순으로 정렬"');
  expect(html).toContain("+13.0억");
  expect(html).toContain("−2.5억");
  expect(html).toContain('title="+1,300백만"');
  expect(html).toContain('title="−250백만"');
  expect(html).toContain("2회");
});

test("스크롤 앵커링은 맨 위에서는 점프하지 않고 내려간 상태에서는 보이는 기준 행 오프셋을 유지한다", () => {
  const mk = (codes: readonly string[]): ScreenerRow[] =>
    codes.map((symbol) => ({
      symbol,
      name: `종목${symbol}`,
      close: 10_000,
      changeRate: 0,
      matchedDate: "2026-11-12",
      latestBarDate: "2026-11-12",
      provisional: false,
    }));
  const prev = mk(["A", "B", "C", "D", "E", "F"]);
  const prepended = mk(["X", "Y", "Z", "A", "B", "C", "D", "E", "F"]);

  expect(computeAnchoredScrollTop({ prevScrollTop: 0, rowHeight: 32, prevRows: prev, nextRows: prepended })).toBeNull();
  expect(computeAnchoredScrollTop({ prevScrollTop: 69, rowHeight: 32, prevRows: prev, nextRows: prepended })).toBe(165);

  const purgedAnchor = mk(["A", "B", "D", "E", "F"]);
  expect(computeAnchoredScrollTop({ prevScrollTop: 69, rowHeight: 32, prevRows: prev, nextRows: purgedAnchor })).toBe(37);
  expect(computeAnchoredScrollTop({ prevScrollTop: 69, rowHeight: 32, prevRows: prev, nextRows: prev })).toBeNull();
  expect(
    computeAnchoredScrollTop({ prevScrollTop: 69, rowHeight: 32, prevRows: prev, nextRows: prepended, maxScrollTop: 120 }),
  ).toBe(120);
});

const rankScreen: Screen = { ...screen, conditions: [{ kind: "rank", by: "traded_value", within: 50 }, { kind: "rank", by: "loss", within: 20 }] };
const rankRows: ScreenerRow[] = [
  { ...rows[0]!, ranks: { traded_value: 2, loss: 15 } },
  { ...rows[1]!, ranks: { traded_value: 1234 } },
  { ...rows[2]! },
];

test("순위 조건이 있으면 그 순위 열만 자동으로 나오고 숨길 수 있으며, 조건이 없으면 열이 없다", () => {
  expect([...autoScreenerColumns(rankScreen.conditions)]).toEqual(["rankTradedValue", "rankLoss"]);
  expect(activeScreenerColumns(rankScreen.conditions, [], [])).toEqual(["rankTradedValue", "rankLoss"]);
  expect(activeScreenerColumns(rankScreen.conditions, [], ["rankLoss"])).toEqual(["rankTradedValue"]);
  expect(activeScreenerColumns(screen.conditions, ["rankGain", "rankTradedValue"], [])).toEqual([]);
  expect(activeScreenerColumns([{ kind: "rank", by: "gain", within: 5 }, { kind: "program_net_buy", days: 2, minMillionWon: 1, maxMillionWon: null }], ["tradedMillionWon"], [])).toEqual(["rankGain", "tradedMillionWon", "programNetMillionWon"]);
});

test("결과 표는 순위 열을 '2위' 꼴로 보이고 순위가 없는 칸은 줄표이며 머리를 눌러 정렬한다", () => {
  const html = renderToStaticMarkup(createElement(ResultTable, { screen: rankScreen, rows: rankRows, asOf: "2026-11-12", selected: null, sort: nextSort(DEFAULT_SORT, "rankTradedValue"), onSort: () => {}, onSelect: () => {}, onOpenInCell: () => {} }));
  expect(html.match(/scope="col"/g)).toHaveLength(5);
  expect(html).toContain('aria-label="거래대금 순위 순으로 정렬"');
  expect(html).toContain('aria-label="하락률 순위 순으로 정렬"');
  expect(html).toContain('aria-sort="ascending"');
  expect(html).toContain(">2위<");
  expect(html).toContain(">15위<");
  expect(html).toContain(">1,234위<");
  expect(html).not.toContain("상승률 순위");
  const plain = renderToStaticMarkup(createElement(ResultTable, { screen, rows: rankRows, asOf: "2026-11-12", selected: null, sort: DEFAULT_SORT, onSort: () => {}, onSelect: () => {}, onOpenInCell: () => {} }));
  expect(plain.match(/scope="col"/g)).toHaveLength(3);
  expect(plain).not.toContain("위<");
});
