// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerHistoryRequest } from "../../api/generated/ScreenerHistoryRequest";
import type { ScreenerHistoryResult } from "../../api/generated/ScreenerHistoryResult";
import type { ScreenerStatus } from "../../api/generated/ScreenerStatus";
import type { Screens } from "../../api/generated/Screens";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { useServerModeStore } from "../../api/serverMode";
import { windowId } from "../../layout/kinds";
import { DELETED_INDICATOR } from "../../lib/customCondition";
import { EMPTY_REFETCH_STATUS } from "../../lib/screener";
import { useCustomIndicators } from "../../stores/customIndicators";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useScreenerStore } from "../../stores/screener";
import { useSelectionStore } from "../../stores/selection";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import * as matchedDayAction from "../jump/matchedDayAction";
import { WindowHeadSlotHost } from "../workspace/windowHeadSlot";
import { ScreenerPanel } from "./ScreenerPanel";
import { preloadSentenceFields } from "./DeferredSentenceFields";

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

const DAILY_SCREEN: Screen = {
  id: "daily",
  name: "일봉 돌파",
  markets: [],
  exclude: ["etf"],
  conditions: [{ kind: "volume_pivot_breakout", period: "D", recentBars: 3, n: 4 }],
};

const WEEKLY_MONTHLY_SCREEN: Screen = {
  id: "weekly-monthly",
  name: "주봉·월봉·일봉 혼합",
  markets: [],
  exclude: ["etf"],
  conditions: [
    { kind: "new_high", period: "W", recentBars: 1, field: "high", n: 52 },
    { kind: "new_high", period: "M", recentBars: 1, field: "high", n: 12 },
    { kind: "volume_pivot_breakout", period: "D", recentBars: 3, n: 4 },
  ],
};

const BLOCKED_SCREEN: Screen = {
  id: "blocked",
  name: "막히는 조건",
  markets: [],
  exclude: ["managed"],
  conditions: [
    { kind: "rank", by: "traded_value", within: 50 },
    { kind: "new_high", period: "10m", recentBars: 1, field: "high", n: 20 },
    { kind: "market_cap", min: 300_000_000_000, max: null },
  ],
};

const HISTORY_RESULT: ScreenerHistoryResult = {
  from: "2025-12-19",
  to: "2026-12-18",
  total: 13560,
  symbols: 2066,
  rows: [
    { symbol: "005930", name: "삼성전자", day: "2026-11-18", close: 71000, changeRate: 3.5, tradedMillionWon: 85000 },
    { symbol: "000660", name: "SK하이닉스", day: "2026-11-18", close: 205000, changeRate: 5.2, tradedMillionWon: 120000 },
    { symbol: "035420", name: "NAVER", day: "2026-11-18", close: 192000, changeRate: -1.1, tradedMillionWon: 32000 },
    { symbol: "035720", name: "카카오", day: "2025-12-22", close: 45000, changeRate: 0.5, tradedMillionWon: 21000 },
    { symbol: "005930", name: "삼성전자", day: "2026-10-02", close: 64000, changeRate: 4.1, tradedMillionWon: 74000 },
  ],
  truncated: false,
  excluded: { refused: [], noData: 0, listedTooShort: 0, historyShort: 0 },
  skippedExcludes: [],
};

const SCREENER_WIN = windowId("scr-1");
const CELL = chartWindows(DEFAULT_LAYOUT)[0]!.id;

function setupServer(initial: Screen[] = [DAILY_SCREEN], historyResult: ScreenerHistoryResult = HISTORY_RESULT) {
  let doc: Screens = { revision: 1, screens: initial };
  const historyReqs: ScreenerHistoryRequest[] = [];
  let liveCalls = 0;

  stubFetch(({ method, pathname, json }) => {
    if (pathname === "/api/quotes") return { body: [] };
    if (pathname === "/api/screener/status") return { body: STATUS };
    if (pathname === "/api/screens") {
      if (method === "PUT") {
        const body = json() as Screens;
        doc = { revision: doc.revision + 1, screens: body.screens };
      }
      return { body: doc };
    }
    if (pathname.startsWith("/api/symbols/")) {
      const code = pathname.split("/").pop()!;
      const info: SymbolInfo = { code, name: code, market: "kospi", kind: "common", nxtEnabled: true };
      return { body: info };
    }
    if (pathname === "/api/screener/live") {
      liveCalls += 1;
      return {
        body: {
          token: "0000000000000001.0000000000000001",
          cadence: "closed",
          nextCheckAt: null,
          result: {
            asOf: "2026-12-18",
            collectionStartedAt: 1,
            collectionCompletedAt: 2,
            missingSummary: 0,
            universe: 16,
            excluded: { listedTooShort: 0, historyShort: 0, unconfirmed: 0 },
            rows: [],
          },
        },
      };
    }
    if (pathname === "/api/screener/history") {
      historyReqs.push(json() as ScreenerHistoryRequest);
      return { body: historyResult };
    }
    return { body: {} };
  });

  return {
    getDoc: () => doc,
    historyReqs,
    getLiveCalls: () => liveCalls,
  };
}

beforeEach(() => {
  useServerModeStore.setState({ kind: "local" });
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useScreenerStore.setState({
    runs: {},
    storeVersion: 0,
    seen: null,
    followPastDay: true,
    pastWindows: {},
  });
  useSelectionStore.setState({ dialog: null, activeCell: CELL, toasts: [], toast: null });
});

afterEach(() => {
  vi.restoreAllMocks();
});

resetDomAfterEach();

function renderWindowedPanel() {
  return renderWithProviders(
    <div>
      <WindowHeadSlotHost windowId={SCREENER_WIN} slot="tools" />
      <ScreenerPanel id={SCREENER_WIN} />
    </div>,
  );
}

test("과거 탭 라벨 정리: 기간 줄·직접 고르기·수동 검색·매칭일 열과 숨긴 열 머리를 확인한다", async () => {
  const env = setupServer([DAILY_SCREEN, BLOCKED_SCREEN]);
  renderWindowedPanel();

  await screen.findByText("일봉 돌파");
  const modeGroup = screen.getByRole("radiogroup", { name: "조건검색 기준" });
  expect(within(modeGroup).getByRole("radio", { name: "오늘" }).getAttribute("aria-checked")).toBe("true");
  expect(document.querySelector('[data-slot="period"]')).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "조건식 고르기" }));
  const todayMenu = await screen.findByRole("menu", { name: "조건식 고르기" });
  expect(within(todayMenu).queryByRole("menuitem", { name: "기간 직접 고르기…" })).toBeNull();
  fireEvent.keyDown(todayMenu, { key: "Escape" });

  const liveBefore = env.getLiveCalls();
  fireEvent.click(within(modeGroup).getByRole("radio", { name: "과거" }));

  const periodBar = document.querySelector<HTMLElement>('[data-slot="period"]')!;
  expect(periodBar).toBeTruthy();
  expect(periodBar.textContent).not.toContain("기간");
  expect(periodBar.textContent).not.toContain("~");
  expect(periodBar.textContent).not.toContain("2025-12-19");
  expect(periodBar.textContent).not.toContain("2026-12-18");
  expect(periodBar.textContent).not.toContain("같은 종목은 처음 든 날만");
  expect(screen.getByText(/같은 종목은 처음 든 날만 나옵니다\./)).toBeTruthy();

  const quickGroup = within(periodBar).getByRole("radiogroup", { name: "기간 빠르게 고르기" });
  expect(within(quickGroup).getByRole("radio", { name: "6개월" }).getAttribute("aria-checked")).toBe("false");
  expect(within(quickGroup).getByRole("radio", { name: "1년" }).getAttribute("aria-checked")).toBe("true");
  expect(within(quickGroup).getByRole("radio", { name: "2년" }).getAttribute("aria-checked")).toBe("false");

  fireEvent.click(screen.getByRole("button", { name: "조건식 고르기" }));
  const pastMenu = await screen.findByRole("menu", { name: "조건식 고르기" });
  fireEvent.click(within(pastMenu).getByRole("menuitem", { name: "기간 직접 고르기…" }));

  const dialog = await screen.findByRole("dialog", { name: "기간" });
  expect(within(dialog).queryByText("같은 종목은 처음 든 날만 나옵니다.")).toBeNull();
  fireEvent.change(within(dialog).getByLabelText("끝일"), { target: { value: "2026-06-18" } });
  fireEvent.change(within(dialog).getByLabelText("시작일"), { target: { value: "2025-06-19" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "적용" }));
  expect(screen.queryByRole("dialog", { name: "기간" })).toBeNull();

  expect(within(quickGroup).getByRole("radio", { name: "6개월" }).getAttribute("aria-checked")).toBe("false");
  expect(within(quickGroup).getByRole("radio", { name: "1년" }).getAttribute("aria-checked")).toBe("false");
  expect(within(quickGroup).getByRole("radio", { name: "2년" }).getAttribute("aria-checked")).toBe("false");
  expect(env.historyReqs).toHaveLength(0);
  expect(env.getLiveCalls()).toBe(liveBefore);

  fireEvent.click(within(periodBar).getByRole("button", { name: "검색" }));
  await waitFor(() => expect(env.historyReqs).toHaveLength(1));
  expect(env.historyReqs[0]).toMatchObject({
    from: "2025-06-19",
    to: "2026-06-18",
    sort: "day_desc",
  });

  await waitFor(() => expect(document.querySelector('tr[data-row-key="005930@2026-11-18"]')).toBeTruthy());
  expect(document.querySelector("[data-result-summary]")).toBeNull();
  expect(document.body.textContent).not.toContain("13,560건");
  expect(document.body.textContent).not.toContain("2,066종목");
  expect(document.querySelector("tr.scr-day")).toBeNull();
  expect(document.querySelector("[data-past-truncated]")).toBeNull();

  const headRow = document.querySelector("thead tr");
  expect(headRow?.classList.contains("sr-only")).toBe(true);
  expect(headRow?.textContent).toContain("종목");
  expect(headRow?.textContent).toContain("매칭일");
  expect(headRow?.textContent).toContain("종가");

  const sameYearRow = document.querySelector('tr[data-row-key="005930@2026-11-18"]')!;
  const otherYearRow = document.querySelector('tr[data-row-key="035720@2025-12-22"]')!;
  expect(sameYearRow.querySelector('[data-cell="day"]')?.textContent).toBe("11-18");
  expect(otherYearRow.querySelector('[data-cell="day"]')?.textContent).toBe("2025-12-22");
  const cells = [...sameYearRow.querySelectorAll("td")];
  expect(cells[2]?.getAttribute("data-cell")).toBe("day");
  expect(cells[3]?.querySelector('[data-cell="close"]')).toBeTruthy();

  const sortBtn = screen.getByRole("button", { name: "정렬: 매칭일 내림차순" });
  fireEvent.click(sortBtn);
  const sortMenu = await screen.findByRole("menu", { name: "과거 결과 정렬" });
  fireEvent.click(within(sortMenu).getByRole("menuitemradio", { name: "등락률" }));

  expect(document.querySelector("thead tr")?.classList.contains("sr-only")).toBe(true);
  const rows = [...document.querySelectorAll("tbody tr[data-row-key]")];
  expect(rows[0]?.getAttribute("data-code")).toBe("000660");
  expect(rows[0]?.querySelector('[data-cell="day"]')?.textContent).toBe("11-18");
  expect(env.historyReqs).toHaveLength(1);

  fireEvent.click(within(quickGroup).getByRole("radio", { name: "6개월" }));
  expect(within(quickGroup).getByRole("radio", { name: "6개월" }).getAttribute("aria-checked")).toBe("true");
  expect(env.historyReqs).toHaveLength(1);

  fireEvent.keyDown(window, { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(env.historyReqs).toHaveLength(2));
  expect(env.historyReqs[1]).toMatchObject({
    from: "2026-06-19",
    to: "2026-12-18",
    sort: "change_rate_desc",
  });
});

test("잘린 결과는 목록 맨 끝에만 건수 안내를 보이고, 잘리지 않으면 보이지 않는다", async () => {
  const truncatedResult: ScreenerHistoryResult = {
    ...HISTORY_RESULT,
    total: 7485,
    truncated: true,
  };
  const env = setupServer([DAILY_SCREEN], truncatedResult);
  renderWindowedPanel();

  await screen.findByText("일봉 돌파");
  fireEvent.click(screen.getByRole("radio", { name: "과거" }));
  fireEvent.click(screen.getByRole("button", { name: "검색" }));
  await waitFor(() => expect(env.historyReqs).toHaveLength(1));

  expect(screen.queryByText(/전체 .*건 가운데 .*건을 보입니다\./)).toBeNull();
  const scroller = document.querySelector("[data-screener-scroll]")!;
  const footer = scroller.querySelector("[data-past-truncated]")!;
  expect(footer).toBeTruthy();
  expect(footer.textContent).toBe("7,485건 가운데 5건까지 표시");
  expect(scroller.lastElementChild).toBe(footer);
});

test("좁은 창(360px)에서도 기간 줄에 6개월·1년·2년과 검색이 바로 보이고 라벨이 없다", async () => {
  setupServer([DAILY_SCREEN]);
  const origRect = Element.prototype.getBoundingClientRect;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.getAttribute("data-slot") === "period") {
      return { width: 360, height: 32, top: 0, left: 0, bottom: 32, right: 360, x: 0, y: 0, toJSON: () => ({}) };
    }
    return origRect.call(this);
  });

  renderWindowedPanel();
  await screen.findByText("일봉 돌파");
  fireEvent.click(screen.getByRole("radio", { name: "과거" }));

  const periodBar = document.querySelector<HTMLElement>('[data-slot="period"]')!;
  expect(within(periodBar).queryByRole("button", { name: "기간" })).toBeNull();
  expect(periodBar.textContent).not.toContain("기간");
  expect(periodBar.textContent).not.toContain("~");
  const quickGroup = within(periodBar).getByRole("radiogroup", { name: "기간 빠르게 고르기" });
  expect(within(quickGroup).getByRole("radio", { name: "6개월" })).toBeTruthy();
  expect(within(quickGroup).getByRole("radio", { name: "1년" }).getAttribute("aria-checked")).toBe("true");
  expect(within(quickGroup).getByRole("radio", { name: "2년" })).toBeTruthy();
  expect(within(periodBar).getByRole("button", { name: "검색" })).toBeTruthy();
});

test("AC #9: 과거 실행 불가 조건은 편집기와 결과 띠에 이유를 보이고, 상태 제외·시가총액은 안내를 적는다", async () => {
  const env = setupServer([BLOCKED_SCREEN]);
  renderWindowedPanel();

  await screen.findByText("막히는 조건");
  fireEvent.click(screen.getByRole("radio", { name: "과거" }));

  const alertBand = await screen.findByRole("alert", { name: "과거 실행 불가" });
  expect(alertBand.textContent).not.toContain("오늘 지정 상태라");
  expect(alertBand.textContent).toContain("순위 조건은 지난 날짜에는 실행할 수 없습니다");
  expect(alertBand.textContent).toContain("분봉 조건은 지난 날짜에는 실행할 수 없습니다");

  const searchBtn = screen.getByRole("button", { name: "검색" }) as HTMLButtonElement;
  expect(searchBtn.disabled).toBe(true);
  expect(env.historyReqs).toHaveLength(0);

  fireEvent.click(within(alertBand).getByRole("button", { name: "조건 고치기" }));
  const editorDialog = await screen.findByRole("dialog", { name: "조건 편집 창" });
  expect(editorDialog.querySelectorAll("[data-past-block]")).toHaveLength(2);
  expect(within(editorDialog).getByRole("button", { name: "관리종목 제외 해제" }).getAttribute("data-past-skipped")).toBe("true");
  expect(within(editorDialog).getByText("오늘 지정 상태라 지난 날짜에는 적용하지 않습니다")).toBeTruthy();
  expect(within(editorDialog).getByText("그날 종가 × 지금 상장주식수 근사")).toBeTruthy();
  expect(within(editorDialog).getByText("과거 실행 불가 2건")).toBeTruthy();
});

test("AC #5 & #6: 상태 제외만 있는 조건식은 과거 실행을 막지 않고 편집기·결과 위에 미적용 안내를 보인다", async () => {
  const statusExcludeScreen: Screen = {
    ...DAILY_SCREEN,
    id: "status-exclude",
    name: "상태 제외 일봉",
    exclude: ["etf", "managed", "trading_halted"],
  };
  const skippedResult: ScreenerHistoryResult = {
    ...HISTORY_RESULT,
    skippedExcludes: ["managed", "trading_halted"],
  };
  const env = setupServer([statusExcludeScreen], skippedResult);
  renderWindowedPanel();

  await screen.findByText("상태 제외 일봉");

  fireEvent.click(screen.getByRole("button", { name: "조건 1개 편집" }));
  const todayDialog = await screen.findByRole("dialog", { name: "조건 편집 창" });
  expect(within(todayDialog).getByRole("button", { name: "관리종목 제외 해제" }).getAttribute("data-past-skipped")).toBeNull();
  expect(todayDialog.querySelector("[data-past-skipped-note]")).toBeNull();
  fireEvent.click(within(todayDialog).getByRole("button", { name: "닫기" }));

  fireEvent.click(screen.getByRole("radio", { name: "과거" }));
  expect(screen.queryByRole("alert", { name: "과거 실행 불가" })).toBeNull();
  const searchBtn = screen.getByRole("button", { name: "검색" }) as HTMLButtonElement;
  expect(searchBtn.disabled).toBe(false);

  fireEvent.click(screen.getByRole("button", { name: "조건 1개 편집" }));
  const pastDialog = await screen.findByRole("dialog", { name: "조건 편집 창" });
  expect(pastDialog.querySelectorAll("[data-past-block]")).toHaveLength(0);
  expect(within(pastDialog).getByRole("button", { name: "ETF 제외 해제" }).getAttribute("data-past-skipped")).toBeNull();
  expect(within(pastDialog).getByRole("button", { name: "관리종목 제외 해제" }).getAttribute("data-past-skipped")).toBe("true");
  expect(within(pastDialog).getByRole("button", { name: "거래정지 제외 해제" }).getAttribute("data-past-skipped")).toBe("true");
  expect(within(pastDialog).getByText("오늘 지정 상태라 지난 날짜에는 적용하지 않습니다")).toBeTruthy();
  fireEvent.click(within(pastDialog).getByRole("button", { name: "닫기" }));

  fireEvent.click(searchBtn);
  await waitFor(() => expect(env.historyReqs).toHaveLength(1));

  const pastResults = screen.getByRole("region", { name: "과거 결과" });
  const notice = pastResults.querySelector("[data-past-skipped-note]");
  expect(notice).toBeTruthy();
  expect(notice?.textContent).toContain("관리종목·거래정지");
  expect(notice?.textContent).toContain("오늘 지정 상태라 지난 날짜에는 적용하지 않습니다");
});

test("skippedExcludes가 비어 있으면 과거 결과 위에 미적용 안내를 띄우지 않는다", async () => {
  setupServer([DAILY_SCREEN], HISTORY_RESULT);
  renderWindowedPanel();

  await screen.findByText("일봉 돌파");
  fireEvent.click(screen.getByRole("radio", { name: "과거" }));
  fireEvent.click(screen.getByRole("button", { name: "검색" }));
  await waitFor(() => expect(document.querySelector('tr[data-row-key="005930@2026-11-18"]')).toBeTruthy());

  const pastResults = screen.getByRole("region", { name: "과거 결과" });
  expect(pastResults.querySelector("[data-past-skipped-note]")).toBeNull();
});

test("과거 모드에서 주봉·월봉·일봉 혼합 조건식은 차단 없이 검색되고 편집기 행에도 불가 배지가 없다", async () => {
  const env = setupServer([WEEKLY_MONTHLY_SCREEN]);
  renderWindowedPanel();

  await screen.findByText("주봉·월봉·일봉 혼합");
  fireEvent.click(screen.getByRole("radio", { name: "과거" }));

  expect(screen.queryByRole("alert", { name: "과거 실행 불가" })).toBeNull();
  const searchBtn = screen.getByRole("button", { name: "검색" }) as HTMLButtonElement;
  expect(searchBtn.disabled).toBe(false);

  fireEvent.click(screen.getByRole("button", { name: "조건 3개 편집" }));
  const editorDialog = await screen.findByRole("dialog", { name: "조건 편집 창" });
  expect(editorDialog.querySelectorAll("[data-past-block]")).toHaveLength(0);
  expect(within(editorDialog).queryByText("과거 실행 불가")).toBeNull();

  fireEvent.click(searchBtn);
  await waitFor(() => expect(env.historyReqs).toHaveLength(1));
  expect(env.historyReqs[0]?.screen.conditions).toEqual(WEEKLY_MONTHLY_SCREEN.conditions);
});

test("AC #10 & #14: 누르면 매칭일로 이동 토글은 과거 모드에서만 보이고, 같은 종목의 다른 날짜는 클릭한 행만 선택된다", async () => {
  const focusSpy = vi.spyOn(matchedDayAction, "focusCellMatchedDay").mockImplementation(() => {});
  setupServer([DAILY_SCREEN]);
  useLayoutStore.getState().setPeriod(CELL, "D");
  renderWindowedPanel();

  await screen.findByText("일봉 돌파");

  fireEvent.click(screen.getByRole("button", { name: "조건식 고르기" }));
  const todayMenu = await screen.findByRole("menu", { name: "조건식 고르기" });
  expect(within(todayMenu).queryByRole("menuitemcheckbox", { name: "누르면 매칭일로 이동" })).toBeNull();
  fireEvent.keyDown(todayMenu, { key: "Escape" });

  fireEvent.click(screen.getByRole("radio", { name: "과거" }));
  fireEvent.click(screen.getByRole("button", { name: "검색" }));
  await waitFor(() => expect(document.querySelector('tr[data-row-key="005930@2026-11-18"]')).toBeTruthy());

  const novRow = document.querySelector<HTMLTableRowElement>('tr[data-row-key="005930@2026-11-18"]')!;
  const octRow = document.querySelector<HTMLTableRowElement>('tr[data-row-key="005930@2026-10-02"]')!;
  expect(novRow).toBeTruthy();
  expect(octRow).toBeTruthy();

  fireEvent.click(octRow);
  expect(octRow.getAttribute("aria-selected")).toBe("true");
  expect(octRow.getAttribute("data-selected")).toBe("true");
  expect(novRow.getAttribute("aria-selected")).toBe("false");
  expect(novRow.getAttribute("data-selected")).toBeNull();
  await waitFor(() => expect(focusSpy).toHaveBeenCalledWith(CELL, "2026-10-02"));

  focusSpy.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "조건식 고르기" }));
  const pastMenu = await screen.findByRole("menu", { name: "조건식 고르기" });
  const followToggle = within(pastMenu).getByRole("menuitemcheckbox", { name: "누르면 매칭일로 이동" });
  expect(followToggle.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(followToggle);
  expect(useScreenerStore.getState().followPastDay).toBe(false);
  fireEvent.keyDown(pastMenu, { key: "Escape" });

  fireEvent.click(novRow);
  expect(novRow.getAttribute("aria-selected")).toBe("true");
  expect(octRow.getAttribute("aria-selected")).toBe("false");
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(focusSpy).not.toHaveBeenCalled();

  fireEvent.keyDown(window, { key: "ArrowDown" });
  const naverRow = document.querySelector<HTMLTableRowElement>('tr[data-row-key="035420@2026-11-18"]')!;
  expect(naverRow.getAttribute("aria-selected")).toBe("true");
  expect(novRow.getAttribute("aria-selected")).toBe("false");
});

test("AC #15: 거래량 기준봉 고가 돌파 3개 옵션을 조건 메뉴 체크박스로 켜고 인라인 ×로 빼서 저장한다", async () => {
  const env = setupServer([DAILY_SCREEN]);
  renderWindowedPanel();

  await screen.findByText("일봉 돌파");
  fireEvent.click(screen.getByRole("button", { name: "조건 1개 편집" }));
  const dialog = await screen.findByRole("dialog", { name: "조건 편집 창" });

  expect(within(dialog).queryByRole("button", { name: "연속 돌파 빼기" })).toBeNull();

  fireEvent.click(within(dialog).getByRole("button", { name: "조건 1 메뉴" }));
  const condMenu = await screen.findByRole("menu", { name: "조건 1 메뉴" });
  fireEvent.click(within(condMenu).getByRole("menuitemcheckbox", { name: "연속 돌파" }));
  fireEvent.click(within(condMenu).getByRole("menuitemcheckbox", { name: "첫 돌파 거리" }));
  fireEvent.click(within(condMenu).getByRole("menuitemcheckbox", { name: "종가 위치" }));
  fireEvent.keyDown(condMenu, { key: "Escape" });

  expect(within(dialog).getByRole("button", { name: "연속 돌파 빼기" })).toBeTruthy();
  expect(within(dialog).getByRole("button", { name: "첫 돌파 거리 빼기" })).toBeTruthy();
  expect(within(dialog).getByRole("button", { name: "종가 위치 빼기" })).toBeTruthy();

  fireEvent.click(within(dialog).getByRole("button", { name: "저장" }));
  await waitFor(() =>
    expect(env.getDoc().screens[0]!.conditions[0]).toEqual({
      kind: "volume_pivot_breakout",
      period: "D",
      recentBars: 3,
      n: 4,
      streak: 2,
      within: 5,
      closeVsPivotMinPct: 0,
      closeVsPivotMaxPct: 8,
    }),
  );

  fireEvent.click(within(dialog).getByRole("button", { name: "첫 돌파 거리 빼기" }));
  expect(within(dialog).queryByRole("button", { name: "첫 돌파 거리 빼기" })).toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "저장" }));
  await waitFor(() =>
    expect(env.getDoc().screens[0]!.conditions[0]).toEqual({
      kind: "volume_pivot_breakout",
      period: "D",
      recentBars: 3,
      n: 4,
      streak: 2,
      closeVsPivotMinPct: 0,
      closeVsPivotMaxPct: 8,
    }),
  );
});

test("잘린 과거 결과에서 정렬을 바꾸면 새 정렬 기준으로 서버를 다시 조회한다", async () => {
  const truncatedResult: ScreenerHistoryResult = { ...HISTORY_RESULT, truncated: true };
  const env = setupServer([DAILY_SCREEN], truncatedResult);
  renderWindowedPanel();

  await screen.findByText("일봉 돌파");
  fireEvent.click(screen.getByRole("radio", { name: "과거" }));
  fireEvent.click(screen.getByRole("button", { name: "검색" }));
  await waitFor(() => expect(env.historyReqs).toHaveLength(1));

  fireEvent.click(await screen.findByRole("button", { name: "정렬: 매칭일 내림차순" }));
  const sortMenu = await screen.findByRole("menu", { name: "과거 결과 정렬" });
  fireEvent.click(within(sortMenu).getByRole("menuitemradio", { name: "등락률" }));

  await waitFor(() => expect(env.historyReqs).toHaveLength(2));
  expect(env.historyReqs[1]?.sort).toBe("change_rate_desc");
});

test("서버 422 거부 뒤 조건을 고치면 거부 띠가 바로 사라지고 검색 버튼이 다시 열린다", async () => {
  setupServer([DAILY_SCREEN]);
  useScreenerStore.setState({
    pastWindows: {
      [SCREENER_WIN]: {
        mode: "past",
        range: null,
        sort: "day_desc",
        selected: null,
        run: {
          kind: "refused",
          stamp: "",
          screen: DAILY_SCREEN,
          from: "2025-12-19",
          to: "2026-12-18",
          sort: "day_desc",
          shown: null,
          message: "거부됨",
          refused: [{ target: { kind: "condition", index: 0 }, reason: "서버 거부 사유" }],
        },
      },
    },
  });
  renderWindowedPanel();

  const alertBand = await screen.findByRole("alert", { name: "과거 실행 불가" });
  expect(alertBand.textContent).toContain("서버 거부 사유");
  expect((screen.getByRole("button", { name: "검색" }) as HTMLButtonElement).disabled).toBe(true);

  fireEvent.click(within(alertBand).getByRole("button", { name: "조건 고치기" }));
  const dialog = await screen.findByRole("dialog", { name: "조건 편집 창" });
  fireEvent.click(within(dialog).getByRole("button", { name: "조건 1 메뉴" }));
  const condMenu = await screen.findByRole("menu", { name: "조건 1 메뉴" });
  fireEvent.click(within(condMenu).getByRole("menuitemcheckbox", { name: "연속 돌파" }));
  fireEvent.keyDown(condMenu, { key: "Escape" });

  await waitFor(() => expect(screen.queryByRole("alert", { name: "과거 실행 불가" })).toBeNull());
  expect((screen.getByRole("button", { name: "검색" }) as HTMLButtonElement).disabled).toBe(false);
});

test("과거 결과 표는 많은 행이 들어와도 뷰포트 근처 행만 가상화해서 그린다", async () => {
  const manyRows = Array.from({ length: 200 }, (_, i) => ({
    symbol: String(100000 + i),
    name: `종목${i}`,
    day: `2026-10-${String(31 - Math.floor(i / 10)).padStart(2, "0")}`,
    close: 10000 + i * 100,
    changeRate: 1.5,
    tradedMillionWon: 50000 - i,
  }));
  const largeResult: ScreenerHistoryResult = {
    ...HISTORY_RESULT,
    total: manyRows.length,
    symbols: manyRows.length,
    rows: manyRows,
  };
  setupServer([DAILY_SCREEN], largeResult);
  renderWindowedPanel();

  await screen.findByText("일봉 돌파");
  fireEvent.click(screen.getByRole("radio", { name: "과거" }));
  fireEvent.click(screen.getByRole("button", { name: "검색" }));

  await waitFor(() => expect(document.querySelectorAll("tbody tr[data-row-key]").length).toBeGreaterThan(0));
  const renderedRows = document.querySelectorAll("tbody tr[data-row-key]");
  expect(renderedRows.length).toBeLessThan(80);
  expect(document.querySelector("tr.scr-day")).toBeNull();
});

const CUSTOM_SCREEN: Screen = {
  id: "custom",
  name: "내 지표 조건식",
  markets: [],
  exclude: [],
  conditions: [{ kind: "custom_indicator", period: "D", recentBars: 3, indicatorId: "breakout", output: { from: "variable", name: "매수신호" }, test: { kind: "holds" } }],
};

const holdIndicator = (source: string) => useCustomIndicators.setState({
  status: "ready",
  entries: [{ id: "breakout", name: "돌파", source, look: { place: null, plots: [] }, revision: 1, definition: { choices: [{ from: "variable", name: "매수신호", boolean: true }], params: [], unscreenable: null } as never }],
});

test("지표를 지우면 과거 탭도 오늘 탭과 같은 이유를 보이고 검색하지 않으며, 지표 코드가 바뀌면 옛 결과를 거둔다", async () => {
  const env = setupServer([CUSTOM_SCREEN]);
  useCustomIndicators.setState({ status: "ready", entries: [] });
  renderWindowedPanel();
  await screen.findByText("내 지표 조건식");
  expect(await screen.findByText(`조건 1: ${DELETED_INDICATOR}`)).toBeTruthy();

  fireEvent.click(screen.getByRole("radio", { name: "과거" }));
  const past = await screen.findByRole("region", { name: "과거 결과" });
  expect(within(past).getByText("찾지 않았습니다")).toBeTruthy();
  expect(within(past).getByText(`조건 1: ${DELETED_INDICATOR}`)).toBeTruthy();
  const search = within(document.querySelector<HTMLElement>('[data-slot="period"]')!).getByRole<HTMLButtonElement>("button", { name: "검색" });
  expect(search.disabled).toBe(true);
  fireEvent.keyDown(window, { key: "Enter", ctrlKey: true });
  expect(env.historyReqs).toHaveLength(0);

  act(() => holdIndicator("매수신호 = close > open"));
  expect(search.disabled).toBe(false);
  fireEvent.click(search);
  await within(past).findByRole("table");
  expect(env.historyReqs).toHaveLength(1);

  act(() => holdIndicator("매수신호 = close < open"));
  expect(within(past).queryByRole("table")).toBeNull();
  expect(within(past).getByText("기간을 고르고 검색을 누르세요")).toBeTruthy();
});
