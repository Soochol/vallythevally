// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import type { Condition } from "../../api/generated/Condition";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerHistoryResult } from "../../api/generated/ScreenerHistoryResult";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import type { ScreenerStatus } from "../../api/generated/ScreenerStatus";
import type { Screens } from "../../api/generated/Screens";
import { useServerModeStore } from "../../api/serverMode";
import { windowId } from "../../layout/kinds";
import { DEFAULT_SORT, EMPTY_REFETCH_STATUS } from "../../lib/screener";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useScreenerStore } from "../../stores/screener";
import { useSelectionStore } from "../../stores/selection";
import { errorResponse, renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { WindowHeadSlotHost } from "../workspace/windowHeadSlot";
import { preloadSentenceFields } from "./DeferredSentenceFields";
import { PhoneResultTable } from "./PhoneResultTable";
import { ResultTable } from "./ResultTable";
import { ScreenerPanel } from "./ScreenerPanel";
import { untilIdle } from "../../test/untilIdle";

await preloadSentenceFields();

const STATUS: ScreenerStatus = {
  lastDay: "2026-12-18",
  needDay: "2026-12-18",
  todayAvailable: false,
  fullHistory: { done: 16, total: 16 },
  unconfirmed: 0,
  update: null,
  refetch: EMPTY_REFETCH_STATUS,
};

const PLAIN: Screen = {
  id: "plain",
  name: "모두 맞아야 하는 조건식",
  markets: [],
  exclude: [],
  conditions: [
    { kind: "new_high", period: "D", recentBars: 1, field: "high", n: 20 },
    { kind: "new_high", period: "D", recentBars: 1, field: "high", n: 60 },
    { kind: "new_high", period: "D", recentBars: 1, field: "high", n: 120 },
  ],
};

const EITHER: Screen = { ...PLAIN, id: "either", name: "또는 조건식", orWithPrevious: [1] };

const ROW = { symbol: "005930", name: "삼성전자", close: 70_000, changeRate: 2.5 };

const historyResult = (matchedConditions?: number[]): ScreenerHistoryResult => ({
  from: "2025-12-19",
  to: "2026-12-18",
  total: 1,
  symbols: 1,
  rows: [{ ...ROW, day: "2026-11-18", tradedMillionWon: 85_000, ...(matchedConditions ? { matchedConditions } : {}) }],
  truncated: false,
  excluded: { refused: [], noData: 0, listedTooShort: 0, historyShort: 0 },
  skippedExcludes: [],
});

function setupServer(initial: Screen, found: Partial<ScreenerRow> = {}) {
  let doc: Screens = { revision: 1, screens: [initial] };
  const runBodies: Screen[] = [];
  let historyRuns = 0;
  let answering: Promise<boolean> = Promise.resolve(true);
  const answered = async (body: unknown) => ((await answering) ? { body } : errorResponse("합성 실패", { code: "internal", status: 500 }));
  stubFetch(({ method, pathname, json }) => {
    if (pathname === "/api/quotes") return { body: [] };
    if (pathname === "/api/screener/funnel") return { body: { steps: [] } };
    if (pathname === "/api/screener/lines") return { body: { lines: [] } };
    if (pathname === "/api/screener/status") return { body: STATUS };
    if (pathname === "/api/screens") {
      if (method === "PUT") doc = { revision: doc.revision + 1, screens: (json() as Screens).screens };
      return { body: doc };
    }
    if (pathname === "/api/screener/run" || pathname === "/api/screener/live") {
      const parsed = json() as Screen | { screen: Screen };
      const asked = "screen" in parsed ? parsed.screen : parsed;
      runBodies.push(asked);
      const matched = asked.orWithPrevious?.length ? { matchedConditions: [0, 2] } : {};
      const result = {
        asOf: "2026-12-18",
        collectionStartedAt: 1,
        collectionCompletedAt: 2,
        missingSummary: 0,
        universe: 16,
        excluded: { listedTooShort: 0, historyShort: 0, unconfirmed: 0 },
        rows: [{ ...ROW, matchedDate: "2026-12-18", latestBarDate: "2026-12-18", provisional: false, ...matched, ...found }],
      };
      return answered(pathname === "/api/screener/live" ? { token: "0000000000000001.0000000000000001", cadence: "closed", nextCheckAt: null, result } : result);
    }
    if (pathname === "/api/screener/history") {
      historyRuns += 1;
      return answered(historyResult(initial.orWithPrevious?.length ? [0, 2] : undefined));
    }
    if (pathname.startsWith("/api/symbols/")) {
      const code = pathname.slice("/api/symbols/".length);
      return { body: { code, name: ROW.name, market: "kospi" } };
    }
    return { body: {} };
  });
  const hold = () => {
    let release: (ok: boolean) => void = () => {};
    answering = new Promise((resolve) => { release = resolve; });
    return (ok: boolean) => release(ok);
  };
  const answer = (ok: boolean) => { answering = Promise.resolve(ok); };
  return { runBodies, historyRuns: () => historyRuns, hold, answer };
}

beforeEach(() => {
  useServerModeStore.setState({ kind: "local" });
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useScreenerStore.setState({ runs: {}, storeVersion: 0, seen: null, followPastDay: true, pastWindows: {} });
  useSelectionStore.setState({ dialog: null, activeCell: chartWindows(DEFAULT_LAYOUT)[0]!.id, toasts: [], toast: null });
});

resetDomAfterEach();

const renderPanel = () =>
  renderWithProviders(
    <div>
      <WindowHeadSlotHost windowId={windowId("scr-1")} slot="tools" />
      <ScreenerPanel id={windowId("scr-1")} />
    </div>,
  );

const marksOf = (row: Element) =>
  [...row.querySelectorAll("[data-matched-conditions] > [data-hit]")].map((mark) => [mark.textContent, mark.getAttribute("data-hit")]);

const resultRow = async () => {
  await screen.findByRole("button", { name: "삼성전자" });
  return screen.getByRole("button", { name: "삼성전자" }).closest("tr")!;
};

test("또는이 있는 조건식의 결과는 조건 번호를 모두 그리고 맞지 않은 번호를 흐리게 표시한다", async () => {
  setupServer(EITHER);
  renderPanel();

  const row = await resultRow();
  expect(screen.getByRole("columnheader", { name: "맞은 조건" })).toBeTruthy();
  expect(marksOf(row)).toEqual([["1", "true"], ["2", "false"], ["3", "true"]]);
  expect(row.textContent).toContain("맞은 조건 1, 3");
});

test("또는이 없는 조건식의 결과에는 맞은 조건 열이 없다", async () => {
  setupServer(PLAIN);
  renderPanel();

  const row = await resultRow();
  expect(screen.queryByRole("columnheader", { name: "맞은 조건" })).toBeNull();
  expect(row.querySelector('[data-cell="matchedConditions"]')).toBeNull();
});

test("과거 탭 결과에도 맞은 조건 열이 있고 열 머리가 보인다", async () => {
  const server = setupServer(EITHER);
  renderPanel();
  await resultRow();

  fireEvent.click(screen.getByRole("radio", { name: "과거" }));
  await waitFor(() => expect(server.historyRuns()).toBe(1));
  await waitFor(() => expect(document.querySelector('tr[data-row-key="005930@2026-11-18"]')).toBeTruthy());

  expect(screen.getByRole("columnheader", { name: "맞은 조건" }).closest("tr")?.classList.contains("sr-only")).toBe(false);
  expect(marksOf(document.querySelector('tr[data-row-key="005930@2026-11-18"]')!)).toEqual([["1", "true"], ["2", "false"], ["3", "true"]]);
});

const PAST_ROW = 'tr[data-row-key="005930@2026-11-18"]';
const matchedColumn = () => screen.queryByRole("columnheader", { name: "맞은 조건" });
const searchAgain = () => fireEvent.keyDown(window, { key: "Enter", ctrlKey: true });

async function searchPast() {
  await resultRow();
  fireEvent.click(screen.getByRole("radio", { name: "과거" }));
  await waitFor(() => expect(document.querySelector(PAST_ROW)).toBeTruthy());
}

async function moveFirstConditionDown() {
  fireEvent.click(screen.getByRole("button", { name: "조건 3개 편집" }));
  const dialog = await screen.findByRole("dialog", { name: "조건 편집 창" });
  fireEvent.click(within(dialog).getByRole("button", { name: "조건 1 메뉴" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "아래로 옮기기" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "닫기" }));
}

test("과거 탭은 조건 순서를 바꾸면 다시 찾는 동안과 실패한 뒤에 옛 결과의 맞은 조건 번호를 보이지 않는다", async () => {
  const server = setupServer(EITHER);
  renderPanel();
  await searchPast();
  expect(matchedColumn()).toBeTruthy();
  const release = server.hold();
  await moveFirstConditionDown();
  await waitFor(() => expect(server.historyRuns()).toBe(2));
  expect(document.querySelector(PAST_ROW)).toBeTruthy();
  expect(matchedColumn()).toBeNull();
  expect(document.querySelector("[data-matched-conditions]")).toBeNull();

  await act(async () => { release(false); });
  await screen.findByText(/검색하지 못했습니다/);
  expect(document.querySelector(PAST_ROW)).toBeTruthy();
  expect(matchedColumn()).toBeNull();
  expect(document.querySelector("[data-matched-conditions]")).toBeNull();

  server.answer(true);
  searchAgain();
  await waitFor(() => expect(matchedColumn()).toBeTruthy());
});

test("과거 탭은 조건식이 그대로면 다시 찾지 못해도 맞은 조건 번호를 남긴다", async () => {
  const server = setupServer(EITHER);
  renderPanel();
  await searchPast();

  server.answer(false);
  searchAgain();

  await screen.findByText(/검색하지 못했습니다/);
  expect(marksOf(document.querySelector(PAST_ROW)!)).toEqual([["1", "true"], ["2", "false"], ["3", "true"]]);
});

test("오늘 탭은 조건 순서를 바꾼 뒤 다시 찾지 못해도 옛 결과의 맞은 조건 번호를 보이지 않는다", async () => {
  const server = setupServer(EITHER);
  renderPanel();
  await resultRow();
  const before = server.runBodies.length;

  server.answer(false);
  await moveFirstConditionDown();

  await waitFor(() => expect(server.runBodies.length).toBeGreaterThan(before));
  await screen.findAllByText(/합성 실패/);
  expect(document.querySelector("[data-matched-conditions]")).toBeNull();
});

test("묶음만 바꿔도 저장하지 않은 변경이 되고 편집 창을 닫으면 다시 찾는다", async () => {
  const server = setupServer(PLAIN);
  renderPanel();
  await resultRow();
  expect(screen.queryByRole("button", { name: "저장" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "조건 3개 편집" }));
  const dialog = await screen.findByRole("dialog", { name: "조건 편집 창" });
  fireEvent.click(within(dialog).getByRole("button", { name: "조건 1과 2 사이: 그리고" }));
  expect(within(dialog).getByRole("button", { name: "조건 1과 2 사이: 또는" })).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "닫기" }));

  await waitFor(() => expect(server.runBodies.at(-1)?.orWithPrevious).toEqual([1]));
  expect(screen.getByRole("button", { name: "저장" })).toBeTruthy();
});

test("묶음을 바꿨다가 되돌리면 저장하지 않은 변경이 남지 않는다", async () => {
  setupServer(PLAIN);
  renderPanel();
  await resultRow();

  fireEvent.click(screen.getByRole("button", { name: "조건 3개 편집" }));
  const dialog = await screen.findByRole("dialog", { name: "조건 편집 창" });
  fireEvent.click(within(dialog).getByRole("button", { name: "조건 1과 2 사이: 그리고" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "조건 1과 2 사이: 또는" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "닫기" }));
  await act(() => untilIdle());

  expect(screen.queryByRole("button", { name: "저장" })).toBeNull();
});

test("과거에 쓸 수 없는 조건이 또는 묶음 안에 있어도 이유를 보이고 검색하지 않는다", async () => {
  const server = setupServer({ ...PLAIN, conditions: [PLAIN.conditions[0]!, { kind: "rank", by: "traded_value", within: 50 }], orWithPrevious: [1] });
  renderPanel();
  await screen.findByText("모두 맞아야 하는 조건식");

  fireEvent.click(screen.getByRole("radio", { name: "과거" }));

  const alert = await screen.findByRole("alert", { name: "과거 실행 불가" });
  expect(alert.textContent).toContain("순위 조건은 지난 날짜에는 실행할 수 없습니다");
  expect(server.historyRuns()).toBe(0);
});

const high = (period: "D" | "W" | "M" | "5m", recentBars: number): Condition => ({ kind: "new_high", period, recentBars, field: "high", n: 20 });
const either = (...conditions: Condition[]): Screen => ({ ...PLAIN, conditions, orWithPrevious: [1] });
const foundRow = (over: Partial<ScreenerRow>): ScreenerRow => ({ ...ROW, matchedDate: "2026-12-03", latestBarDate: "2026-12-03", provisional: false, ...over });

const CAP: Condition = { kind: "market_cap", min: 1, max: null };

const DATED = [
  { name: "주봉 또는 일봉에서 일봉만", conditions: [high("W", 1), high("D", 4)], matchedDate: "2026-12-01", matched: [1], shown: "12-01" },
  { name: "월봉 또는 일봉에서 일봉만", conditions: [high("M", 1), high("D", 4)], matchedDate: "2026-12-01", matched: [1], shown: "12-01" },
  { name: "분봉 또는 일봉에서 일봉만", conditions: [high("5m", 1), high("D", 4)], matchedDate: "2026-12-03", matched: [1], shown: "당일" },
  { name: "일봉 또는 주봉에서 주봉만", conditions: [high("D", 1), high("W", 4)], matchedDate: "2026-11-30", matched: [1], shown: "이번 주" },
  { name: "주봉 또는 시가총액에서 시가총액만", conditions: [high("W", 1), CAP], matchedDate: "2026-12-03", matched: [1], shown: "당일" },
];

test.each(DATED)("$name 맞은 행의 매칭일은 맞은 봉의 주기로 $shown", ({ conditions, matchedDate, matched, shown }) => {
  const only = foundRow({ matchedDate, matchedConditions: matched });
  const { container } = renderWithProviders(
    <ResultTable screen={either(...conditions)} asOf="2026-12-03" rows={[only]} selected={null} fittedExtra={["matchedDate"]} sort={DEFAULT_SORT} onSelect={() => {}} />,
  );

  expect([...container.querySelectorAll("td[title]")].map((cell) => cell.textContent)).toContain(shown);
});

test("휴대폰 결과의 기준일도 맞은 봉의 주기로 적는다", () => {
  const only = foundRow({ matchedDate: "2026-12-01", matchedConditions: [1] });
  const { container } = renderWithProviders(
    <PhoneResultTable screen={either(high("W", 1), high("D", 4))} asOf="2026-12-03" rows={[only]} selected={null} fittedExtra={["matchedDate"]} sort={DEFAULT_SORT} onSort={() => {}} onSelect={() => {}} />,
  );

  expect(container.querySelector("th[data-col='matchedDate']")?.textContent).toBe("기준일");
  expect(container.querySelector("td[data-col='matchedDate']")?.textContent).toBe("12-01");
});

const chartPeriod = () => {
  const chart = chartWindows(useLayoutStore.getState().layout)[0]!;
  return chart.period;
};

const minuteOf = (period: "1m" | "5m" | "D"): Condition => ({ kind: "new_high", period, recentBars: 1, field: "high", n: 20 });

test.each([
  { name: "1분봉 또는 5분봉에서 5분봉만", periods: ["1m", "5m"] as const, matchedAt: 1_797_556_500, followed: "5m" },
  { name: "5분봉 또는 일봉에서 일봉만", periods: ["5m", "D"] as const, matchedAt: undefined, followed: "D" },
])("$name 맞은 행을 누르면 차트 주기는 $followed", async ({ periods, matchedAt, followed }) => {
  setupServer(either(...periods.map(minuteOf)), { symbol: "000660", matchedConditions: [1], ...(matchedAt === undefined ? {} : { matchedAt }) });
  renderWithProviders(<ScreenerPanel id={null} />);
  const row = await resultRow();
  expect(chartPeriod()).toBe("D");

  fireEvent.click(within(row).getByRole("button", { name: "삼성전자" }));

  await waitFor(() => expect(chartWindows(useLayoutStore.getState().layout)[0]!.symbol).toBe("000660"));
  expect(chartPeriod()).toBe(followed);
});
