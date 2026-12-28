// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, beforeEach, expect, test } from "vitest";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerHistoryResult } from "../../api/generated/ScreenerHistoryResult";
import type { ScreenerStatus } from "../../api/generated/ScreenerStatus";
import type { Screens } from "../../api/generated/Screens";
import { useServerModeStore } from "../../api/serverMode";
import { windowId } from "../../layout/kinds";
import { EMPTY_REFETCH_STATUS } from "../../lib/screener";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useScreenerStore } from "../../stores/screener";
import { useSelectionStore } from "../../stores/selection";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { WindowHeadSlotHost } from "../workspace/windowHeadSlot";
import { preloadSentenceFields } from "./DeferredSentenceFields";
import { ScreenerPanel } from "./ScreenerPanel";

beforeAll(preloadSentenceFields);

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

function setupServer(initial: Screen) {
  let doc: Screens = { revision: 1, screens: [initial] };
  const runBodies: Screen[] = [];
  let historyRuns = 0;
  stubFetch(({ method, pathname, json }) => {
    if (pathname === "/api/quotes") return { body: [] };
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
        rows: [{ ...ROW, matchedDate: "2026-12-18", latestBarDate: "2026-12-18", provisional: false, ...matched }],
      };
      return { body: pathname === "/api/screener/live" ? { token: "0000000000000001.0000000000000001", cadence: "closed", nextCheckAt: null, result } : result };
    }
    if (pathname === "/api/screener/history") {
      historyRuns += 1;
      return { body: historyResult(initial.orWithPrevious?.length ? [0, 2] : undefined) };
    }
    return { body: {} };
  });
  return { runBodies, historyRuns: () => historyRuns };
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
  fireEvent.click(await screen.findByRole("button", { name: "검색" }));
  await waitFor(() => expect(server.historyRuns()).toBe(1));
  await waitFor(() => expect(document.querySelector('tr[data-row-key="005930@2026-11-18"]')).toBeTruthy());

  expect(screen.getByRole("columnheader", { name: "맞은 조건" }).closest("tr")?.classList.contains("sr-only")).toBe(false);
  expect(marksOf(document.querySelector('tr[data-row-key="005930@2026-11-18"]')!)).toEqual([["1", "true"], ["2", "false"], ["3", "true"]]);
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
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });

  expect(screen.queryByRole("button", { name: "저장" })).toBeNull();
});

test("과거에 쓸 수 없는 조건이 또는 묶음 안에 있어도 이유를 보이고 검색하지 않는다", async () => {
  const server = setupServer({ ...PLAIN, conditions: [PLAIN.conditions[0]!, { kind: "rank", by: "traded_value", within: 50 }], orWithPrevious: [1] });
  renderPanel();
  await screen.findByText("모두 맞아야 하는 조건식");

  fireEvent.click(screen.getByRole("radio", { name: "과거" }));

  const alert = await screen.findByRole("alert", { name: "과거 실행 불가" });
  expect(alert.textContent).toContain("순위 조건은 지난 날짜에는 실행할 수 없습니다");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "검색" }).disabled).toBe(true);
  expect(server.historyRuns()).toBe(0);
});
