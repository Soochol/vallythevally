// @vitest-environment happy-dom
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { resetDomAfterEach } from "../../test/domSetup";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { MeJournalSection } from "./MeJournalSection";
import PhoneMeScreen from "./screen";

vi.mock("../journal-page/JournalCandleChart", () => ({
  JournalCandleChart: () => <div data-testid="journal-candle-chart" />,
}));

resetDomAfterEach();

afterEach(() => {
  vi.restoreAllMocks();
});

const ORDERS_BODY = {
  accounts: [
    {
      ref: "acc-1",
      broker: "kiwoom",
      keyId: "k1",
      alias: "주계좌",
      tail: "12",
      state: "on",
      message: "",
      market: true,
    },
  ],
  capabilities: {},
};

test("F21: history와 entry-contexts가 pendingDays>0을 반환하면 0이 될 때까지 후속 backfill을 이어간다", async () => {
  let novHistoryCalls = 0;
  let contextCalls = 0;

  stubFetch((call) => {
    if (call.pathname === "/api/system/orders") return { body: ORDERS_BODY };
    if (call.pathname === "/api/trading/executions/history") {
      const to = call.url.searchParams.get("to") ?? "";
      if (!to.startsWith("2026-11")) {
        return {
          body: {
            accountRef: "acc-1",
            today: "2026-11-27",
            from: call.url.searchParams.get("from") ?? "2026-12-01",
            to: to || "2026-12-31",
            days: [],
            pendingDays: 0,
          },
        };
      }
      novHistoryCalls += 1;
      if (novHistoryCalls === 1) {
        return {
          body: {
            accountRef: "acc-1",
            today: "2026-11-27",
            from: "2026-11-01",
            to: "2026-11-27",
            days: [
              {
                day: "2026-11-26",
                executions: [
                  { orderNo: "B1", code: "005930", name: "삼성전자", side: "buy", quantity: 10, price: 70_000, time: "09:10:00", venue: "krx" },
                  { orderNo: "S1", code: "005930", name: "삼성전자", side: "sell", quantity: 10, price: 71_000, time: "09:20:00", venue: "krx" },
                ],
              },
            ],
            pendingDays: 2,
          },
        };
      }
      return {
        body: {
          accountRef: "acc-1",
          today: "2026-11-27",
          from: "2026-11-01",
          to: "2026-11-27",
          days: [
            {
              day: "2026-11-26",
              executions: [
                { orderNo: "B1", code: "005930", name: "삼성전자", side: "buy", quantity: 10, price: 70_000, time: "09:10:00", venue: "krx" },
                { orderNo: "S1", code: "005930", name: "삼성전자", side: "sell", quantity: 10, price: 71_000, time: "09:20:00", venue: "krx" },
              ],
            },
            {
              day: "2026-11-27",
              executions: [
                { orderNo: "B2", code: "000660", name: "SK하이닉스", side: "buy", quantity: 5, price: 200_000, time: "10:05:00", venue: "krx" },
                { orderNo: "S2", code: "000660", name: "SK하이닉스", side: "sell", quantity: 5, price: 205_000, time: "10:15:00", venue: "krx" },
              ],
            },
          ],
          pendingDays: 0,
        },
      };
    }
    if (call.pathname === "/api/trading/executions/context") {
      contextCalls += 1;
      if (contextCalls === 1) {
        return {
          body: {
            accountRef: "acc-1",
            from: "2026-11-01",
            to: "2026-11-27",
            items: [],
            pendingDays: 1,
          },
        };
      }
      return {
        body: {
          accountRef: "acc-1",
          from: "2026-11-01",
          to: "2026-11-27",
          items: [],
          pendingDays: 0,
        },
      };
    }
    return undefined;
  });

  renderWithProviders(<MeJournalSection active onOpenJournalPage={() => {}} />);

  await waitFor(() => {
    expect(novHistoryCalls).toBe(2);
    expect(contextCalls).toBe(2);
  });
  expect(screen.getByText("삼성전자")).toBeTruthy();
  expect(screen.getByText("SK하이닉스")).toBeTruthy();
});

test("F26: 매매 차트를 열었다가 뒤로 돌아와도 이동한 월과 일자 필터가 유지된다", async () => {
  stubFetch((call) => {
    if (call.pathname === "/api/system/orders") return { body: ORDERS_BODY };
    if (call.pathname === "/api/trading/executions/history") {
      const to = call.url.searchParams.get("to") ?? "";
      if (to.startsWith("2026-10")) {
        return {
          body: {
            accountRef: "acc-1",
            today: "2026-11-27",
            from: "2026-10-01",
            to: "2026-10-31",
            days: [
              {
                day: "2026-10-15",
                executions: [
                  { orderNo: "OB1", code: "005930", name: "삼성전자", side: "buy", quantity: 10, price: 68_000, time: "09:15:00", venue: "krx" },
                  { orderNo: "OS1", code: "005930", name: "삼성전자", side: "sell", quantity: 10, price: 69_500, time: "09:40:00", venue: "krx" },
                ],
              },
              {
                day: "2026-10-20",
                executions: [
                  { orderNo: "OB2", code: "000660", name: "SK하이닉스", side: "buy", quantity: 5, price: 190_000, time: "10:15:00", venue: "krx" },
                  { orderNo: "OS2", code: "000660", name: "SK하이닉스", side: "sell", quantity: 5, price: 195_000, time: "10:40:00", venue: "krx" },
                ],
              },
            ],
            pendingDays: 0,
          },
        };
      }
      return {
        body: {
          accountRef: "acc-1",
          today: "2026-11-27",
          from: "2026-11-01",
          to: "2026-11-27",
          days: [
            {
              day: "2026-11-27",
              executions: [
                { orderNo: "NB1", code: "035420", name: "NAVER", side: "buy", quantity: 3, price: 210_000, time: "11:00:00", venue: "krx" },
                { orderNo: "NS1", code: "035420", name: "NAVER", side: "sell", quantity: 3, price: 215_000, time: "11:30:00", venue: "krx" },
              ],
            },
          ],
          pendingDays: 0,
        },
      };
    }
    if (call.pathname === "/api/trading/executions/context") {
      return {
        body: {
          accountRef: "acc-1",
          from: call.url.searchParams.get("from") ?? "2026-11-01",
          to: call.url.searchParams.get("to") ?? "2026-11-27",
          items: [],
          pendingDays: 0,
        },
      };
    }
    return undefined;
  });

  renderWithProviders(
    <PhoneMeScreen
      active
      liveActive
      scrollRef={createRef<HTMLDivElement | null>()}
      symbol="005930"
      section="journal"
      stockContext={null}
      onOpenStock={() => {}}
      onOpenTab={() => {}}
      onOpenFlow={() => {}}
      onSetSection={() => {}}
      onBack={() => {}}
      onOpenSearch={() => {}}
    />,
  );

  await waitFor(() => {
    expect(screen.getByText("NAVER")).toBeTruthy();
  });

  fireEvent.click(screen.getByRole("button", { name: "이전 달" }));

  await waitFor(() => {
    expect(screen.getByTestId("phone-me-journal-range").textContent).toContain("10월");
    expect(screen.getByText("삼성전자")).toBeTruthy();
    expect(screen.getByText("SK하이닉스")).toBeTruthy();
  });

  const oct15Cell = document.querySelector<HTMLButtonElement>("button[data-day='2026-10-15']");
  expect(oct15Cell).not.toBeNull();
  fireEvent.click(oct15Cell!);

  await waitFor(() => {
    expect(screen.getByTestId("phone-me-journal-filter")).toBeTruthy();
    expect(screen.getAllByTestId("phone-me-trade-row")).toHaveLength(1);
  });

  fireEvent.click(screen.getByTestId("phone-me-trade-row"));
  await waitFor(() => {
    expect(screen.getByTestId("phone-me-journal-chart")).toBeTruthy();
  });

  fireEvent.click(screen.getByRole("button", { name: "뒤로" }));

  await waitFor(() => {
    expect(screen.getByTestId("phone-me-journal-section")).toBeTruthy();
  });
  expect(screen.getByTestId("phone-me-journal-range").textContent).toContain("10월");
  expect(screen.getByTestId("phone-me-journal-filter")).toBeTruthy();
  expect(screen.getAllByTestId("phone-me-trade-row")).toHaveLength(1);
  expect(screen.getByText("삼성전자")).toBeTruthy();
});
