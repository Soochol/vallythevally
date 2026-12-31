// @vitest-environment happy-dom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerResult } from "../../api/generated/ScreenerResult";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import type { ScreenerStatus } from "../../api/generated/ScreenerStatus";
import type { Screens } from "../../api/generated/Screens";
import { useServerModeStore } from "../../api/serverMode";
import { windowId } from "../../layout/kinds";
import { EMPTY_REFETCH_STATUS, EOK } from "../../lib/screener";
import { useScreenerStore } from "../../stores/screener";
import { useSelectionStore } from "../../stores/selection";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { PhoneHeaderSlotsProvider, usePhoneHeaderSlots } from "../phone-shell/headerPortal";
import { usePhoneShellStore } from "../phone-shell/phoneState";
import { PhoneScreener } from "./PhoneScreener";

const STATUS: ScreenerStatus = {
  lastDay: "2026-11-12",
  needDay: "2026-11-12",
  todayAvailable: false,
  fullHistory: { done: 20, total: 20 },
  unconfirmed: 0,
  update: null,
  refetch: EMPTY_REFETCH_STATUS,
};

const SCREEN_A: Screen = {
  id: "s-high",
  name: "신고가 돌파",
  markets: [],
  exclude: ["etf", "preferred"],
  conditions: [
    { kind: "new_high", period: "D", recentBars: 1, field: "high", n: 60 },
    {
      kind: "value_range",
      period: "D",
      recentBars: 1,
      field: "traded_value",
      min: 500 * EOK,
      max: null,
    },
  ],
};

const SCREEN_B: Screen = {
  id: "s-pullback",
  name: "눌림 대기",
  markets: ["kospi"],
  exclude: [],
  conditions: [
    { kind: "rsi", period: "D", recentBars: 1, length: 14, test: { kind: "range", min: null, max: 30 } },
  ],
};

const INITIAL_ROWS: ScreenerRow[] = [
  {
    symbol: "005930",
    name: "삼성전자",
    close: 70_000,
    changeRate: 2.5,
    matchedDate: "2026-11-12",
    latestBarDate: "2026-11-12",
    provisional: false,
    tradedMillionWon: 80_000,
  },
  {
    symbol: "000660",
    name: "SK하이닉스",
    close: 212_500,
    changeRate: 3.12,
    matchedDate: "2026-11-12",
    latestBarDate: "2026-11-12",
    provisional: false,
    tradedMillionWon: 120_000,
  },
];

function HeaderHarness() {
  const slots = usePhoneHeaderSlots();
  return (
    <header>
      <div ref={slots?.setTitleEl} />
      <div ref={slots?.setStatusEl} />
      <div ref={slots?.setActionsEl} />
    </header>
  );
}

function setupPhoneScreener(initialScreens: Screen[] = [SCREEN_A, SCREEN_B]) {
  let doc: Screens = { revision: 1, screens: initialScreens };
  const previewCalls: Screen[] = [];

  stubFetch(({ method, pathname, json }) => {
    if (pathname === "/api/quotes") return { body: [] };
    if (pathname === "/api/screener/funnel") return { body: { steps: [] } };
    if (pathname === "/api/screener/lines") return { body: { lines: [] } };
    if (pathname === "/api/screener/status") return { body: STATUS };
    if (pathname === "/api/screens") {
      if (method === "PUT") {
        const body = json() as Screens;
        doc = { revision: doc.revision + 1, screens: body.screens };
      }
      return { body: doc };
    }
    if (pathname === "/api/screener/live") {
      const parsed = json() as { screen: Screen };
      const rows = parsed.screen.id === "s-pullback" ? INITIAL_ROWS.slice(0, 1) : INITIAL_ROWS;
      const result: ScreenerResult = {
        asOf: "2026-11-12",
        collectionStartedAt: 1_762_921_400,
        collectionCompletedAt: 1_762_921_440,
        missingSummary: 0,
        universe: 20,
        excluded: { listedTooShort: 0, historyShort: 0, unconfirmed: 0 },
        rows,
      };
      return {
        body: {
          token: "0000000000000001.0000000000000001",
          cadence: "closed",
          nextCheckAt: null,
          result,
        },
      };
    }
    if (pathname === "/api/screener/run") {
      const target = json() as Screen;
      previewCalls.push(target);
      const count = target.conditions.length === 1 ? 7 : 4;
      const rows: ScreenerRow[] = Array.from({ length: count }, (_, idx) => ({
        symbol: String(300_000 + idx),
        name: `미리보기 ${idx + 1}`,
        close: 10_000 + idx * 500,
        changeRate: 1.2,
        matchedDate: "2026-11-12",
        latestBarDate: "2026-11-12",
        provisional: false,
        tradedMillionWon: 50_000,
      }));
      const result: ScreenerResult = {
        asOf: "2026-11-12",
        collectionStartedAt: 1_762_921_400,
        collectionCompletedAt: 1_762_921_440,
        missingSummary: 0,
        universe: 20,
        excluded: { listedTooShort: 0, historyShort: 0, unconfirmed: 0 },
        rows,
      };
      return { body: result };
    }
    return { body: {} };
  });

  const onOpenStock = vi.fn();
  renderWithProviders(
    <PhoneHeaderSlotsProvider>
      <HeaderHarness />
      <PhoneScreener onOpenStock={onOpenStock} />
    </PhoneHeaderSlotsProvider>,
  );

  return { onOpenStock, previewCalls, getDoc: () => doc };
}

beforeEach(() => {
  useServerModeStore.setState({ kind: "local", marketClosedToday: null });
  useScreenerStore.setState({
    runs: {},
    storeVersion: 0,
    seen: null,
    extraColumns: [],
    hiddenAutoColumns: [],
    showBars: true,
  });
  useSelectionStore.setState({ dialog: null, activeCell: windowId("cell-0"), toasts: [], toast: null });
  usePhoneShellStore.setState({ screenerTab: "results", density: "normal", symbol: "005930" });
});

resetDomAfterEach();

test("3-choice top chooser, single-line condition summary, PhoneStockRow rendering, and options sheet", async () => {
  const { onOpenStock } = setupPhoneScreener();

  await screen.findByText("삼성전자");

  const chooser = screen.getByRole("radiogroup", { name: "조건검색 보기" });
  const choices = within(chooser).getAllByRole("radio");
  expect(choices.map((choice) => choice.textContent)).toEqual(["결과", "조건", "내 조건식"]);
  expect(choices[0]?.getAttribute("aria-checked")).toBe("true");

  expect(screen.getByTestId("phone-header-title").textContent).toBe("신고가 돌파");

  const summaryBtn = screen.getByTestId("phone-screener-condition-summary");
  expect(summaryBtn.textContent).toContain("60일 고가 돌파, 거래대금 500억 이상");
  expect(summaryBtn.textContent).toContain("2종목");

  const samsungRow = document.querySelector<HTMLButtonElement>('button[data-row="005930"]')!;
  expect(samsungRow.classList.contains("phone-stock-row")).toBe(true);
  fireEvent.click(samsungRow);
  expect(onOpenStock).toHaveBeenCalledWith(
    "005930",
    expect.objectContaining({
      context: expect.objectContaining({
        listSymbols: expect.arrayContaining(["005930", "000660"]),
        previewName: "삼성전자",
        previewPrice: 70_000,
      }),
    }),
  );

  fireEvent.click(screen.getByTestId("phone-screener-options-btn"));
  const optionsSheet = await screen.findByTestId("phone-screener-options-sheet");
  expect(within(optionsSheet).getByText("정렬과 표시 설정")).not.toBeNull();
  fireEvent.click(within(optionsSheet).getByRole("radio", { name: /종목명/ }));
  expect(useScreenerStore.getState().sort.key).toBe("name");
});

test("tapping condition summary switches to 조건 tab, edits single condition in sheet with live preview count, and saves", async () => {
  const { previewCalls, getDoc } = setupPhoneScreener();

  await screen.findByText("삼성전자");
  fireEvent.click(screen.getByTestId("phone-screener-condition-summary"));

  const conditionsPane = await screen.findByTestId("phone-screener-conditions-pane");
  expect(usePhoneShellStore.getState().screenerTab).toBe("conditions");
  expect(within(conditionsPane).getByTestId("phone-screener-apply-btn").textContent).toBe("2종목 보기");

  const condItems = within(conditionsPane).getAllByTestId("phone-screener-cond-item");
  expect(condItems).toHaveLength(2);
  fireEvent.click(condItems[1]!);

  const condSheet = await screen.findByTestId("phone-screener-cond-sheet");
  expect(within(condSheet).getByText("거래대금")).not.toBeNull();

  fireEvent.click(within(condSheet).getByTestId("phone-screener-remove-cond"));
  await waitFor(() => expect(screen.queryByTestId("phone-screener-cond-sheet")).toBeNull());

  await waitFor(() => {
    expect(previewCalls.length).toBeGreaterThan(0);
    expect(screen.getByTestId("phone-screener-apply-btn").textContent).toBe("7종목 보기");
  });

  fireEvent.click(screen.getByTestId("phone-screener-apply-btn"));
  await waitFor(() => {
    expect(usePhoneShellStore.getState().screenerTab).toBe("results");
    expect(getDoc().screens[0]!.conditions).toHaveLength(1);
  });
});

test("saved tab lists screens, switches selected screen, and supports creating a new screen", async () => {
  setupPhoneScreener();

  await screen.findByText("삼성전자");

  const savedTab = within(screen.getByRole("radiogroup", { name: "조건검색 보기" })).getByRole("radio", { name: "내 조건식" });
  fireEvent.click(savedTab);

  expect(screen.getByTestId("phone-header-title").textContent).toBe("내 조건식");
  const savedPane = await screen.findByTestId("phone-screener-saved-pane");
  const items = within(savedPane).getAllByTestId("phone-screener-saved-item");
  expect(items).toHaveLength(2);
  expect(items[0]?.getAttribute("data-selected")).toBe("true");

  fireEvent.click(items[1]!);
  await waitFor(() => {
    expect(usePhoneShellStore.getState().screenerTab).toBe("results");
    expect(screen.getByTestId("phone-header-title").textContent).toBe("눌림 대기");
  });

  fireEvent.click(within(screen.getByRole("radiogroup", { name: "조건검색 보기" })).getByRole("radio", { name: "내 조건식" }));
  fireEvent.click(await screen.findByTestId("phone-screener-new-btn"));
  await waitFor(() => {
    expect(usePhoneShellStore.getState().screenerTab).toBe("conditions");
  });
});

test("editing a condition value inside single-condition sheet updates live match count button and adding a condition opens its sheet", async () => {
  setupPhoneScreener();

  await screen.findByText("삼성전자");
  fireEvent.click(screen.getByTestId("phone-screener-condition-summary"));
  const conditionsPane = await screen.findByTestId("phone-screener-conditions-pane");

  const condItems = within(conditionsPane).getAllByTestId("phone-screener-cond-item");
  fireEvent.click(condItems[1]!);

  const condSheet = await screen.findByTestId("phone-screener-cond-sheet");
  expect(within(condSheet).getByTestId("phone-screener-sheet-done").textContent).toBe("2종목 보기");

  fireEvent.click(within(condSheet).getByRole("button", { name: "조건 2 최소" }));
  const input = within(condSheet).getByRole("textbox", { name: "조건 2 최소" });
  fireEvent.change(input, { target: { value: "300" } });
  fireEvent.keyDown(input, { key: "Enter" });

  await waitFor(() => {
    expect(within(condSheet).getByTestId("phone-screener-sheet-done").textContent).toBe("4종목 보기");
  });

  fireEvent.click(within(condSheet).getByTestId("phone-screener-sheet-done"));
  await waitFor(() => expect(screen.queryByTestId("phone-screener-cond-sheet")).toBeNull());
  expect(screen.getByTestId("phone-screener-apply-btn").textContent).toBe("4종목 보기");

  fireEvent.click(screen.getByTestId("phone-screener-add-cond"));
  const addSheet = await screen.findByTestId("phone-screener-add-sheet");
  fireEvent.change(within(addSheet).getByRole("searchbox", { name: "조건 종류 검색" }), {
    target: { value: "RSI" },
  });
  fireEvent.click(within(addSheet).getByRole("button", { name: /RSI/ }));

  const newCondSheet = await screen.findByTestId("phone-screener-cond-sheet");
  expect(within(newCondSheet).getByText("RSI")).not.toBeNull();
});
