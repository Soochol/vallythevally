// @vitest-environment happy-dom
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { createRef, useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { useServerModeStore } from "../../api/serverMode";
import * as gatewayStart from "../../gateway/start";
import * as journalDocs from "../../journal/journalDocuments";
import * as publicHistory from "../../journal/publicHistory";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { MeJournalSection, type MeJournalViewState } from "./MeJournalSection";
import PhoneMeScreen from "./screen";

vi.mock("../journal-page/JournalCandleChart", () => ({
  JournalCandleChart: () => <div data-testid="journal-candle-chart" />,
}));

resetDomAfterEach();

afterEach(() => {
  vi.restoreAllMocks();
});

const ORDERS_BODY = {
  state: "on" as const,
  accountRef: "acc-1",
  accountTail: "12",
  message: "",
  accounts: [
    {
      accountRef: "acc-1",
      broker: "kiwoom" as const,
      keyId: "k1",
      alias: "주계좌",
      accountTail: "12",
      state: "on" as const,
      market: true,
    },
  ],
};

function installGateway(getStatus = () => ORDERS_BODY) {
  useServerModeStore.setState({ kind: "local" });
  return vi.spyOn(gatewayStart, "gatewayRuntime").mockReturnValue({
    client: {
      watchLink: (listener: (view: { readonly link: "open"; readonly session: null }) => void) => {
        listener({ link: "open", session: null });
        return () => {};
      },
      watch: () => () => {},
      watchEvents: () => () => {},
    },
    orders: {
      status: async () => getStatus(),
    },
  } as unknown as ReturnType<typeof gatewayStart.gatewayRuntime>);
}

test("F21: history와 entry-contexts가 pendingDays>0을 반환하면 0이 될 때까지 후속 backfill을 이어간다", async () => {
  let novHistoryCalls = 0;
  let contextCalls = 0;

  installGateway();
  vi.spyOn(publicHistory, "fetchPublicExecutionHistory").mockImplementation(async (_accountRef, range) => {
    const to = range?.[1] ?? "";
    if (!to.startsWith("2026-11")) {
      return {
        history: {
          accountRef: "acc-1",
          today: "2026-11-27",
          from: range?.[0] ?? "2026-12-01",
          to: to || "2026-12-31",
          days: [],
          pendingDays: 0,
        },
        past: { kind: "full" },
      };
    }
    novHistoryCalls += 1;
    if (novHistoryCalls === 1) {
      return {
        history: {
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
        past: { kind: "full" },
      };
    }
    return {
      history: {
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
      past: { kind: "full" },
    };
  });
  vi.spyOn(journalDocs, "fetchPublicEntryContexts").mockImplementation(async () => {
    contextCalls += 1;
    if (contextCalls === 1) {
      return { accountRef: "acc-1", from: "2026-11-01", to: "2026-11-27", items: [], pendingDays: 1 };
    }
    return { accountRef: "acc-1", from: "2026-11-01", to: "2026-11-27", items: [], pendingDays: 0 };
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
  installGateway();
  vi.spyOn(publicHistory, "fetchPublicExecutionHistory").mockImplementation(async (_accountRef, range) => {
    const to = range?.[1] ?? "";
    if (to.startsWith("2026-10")) {
      return {
        history: {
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
        past: { kind: "full" },
      };
    }
    return {
      history: {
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
      past: { kind: "full" },
    };
  });
  vi.spyOn(journalDocs, "fetchPublicEntryContexts").mockResolvedValue({
    accountRef: "acc-1",
    from: "2026-11-01",
    to: "2026-11-27",
    items: [],
    pendingDays: 0,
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

test("F8: pendingDays 백필 중 일시적 오류 뒤 재시도·복구 시 pending 가드가 해제되어 백필을 완료한다", async () => {
  let failHistory = false;
  let failedCalls = 0;
  let recoveredCalls = 0;
  let contextCalls = 0;

  installGateway();
  vi.spyOn(publicHistory, "fetchPublicExecutionHistory").mockImplementation(async () => {
    if (failHistory) {
      failedCalls += 1;
      throw new Error("temporary");
    }
    if (failedCalls === 0) {
      failHistory = true;
      return {
        history: {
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
        past: { kind: "full" },
      };
    }
    recoveredCalls += 1;
    if (recoveredCalls === 1) {
      return {
        history: {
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
        past: { kind: "full" },
      };
    }
    return {
      history: {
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
              { orderNo: "B2", code: "000660", name: "SK하이닉스", side: "buy", quantity: 5, price: 180_000, time: "10:10:00", venue: "krx" },
              { orderNo: "S2", code: "000660", name: "SK하이닉스", side: "sell", quantity: 5, price: 185_000, time: "10:30:00", venue: "krx" },
            ],
          },
        ],
        pendingDays: 0,
      },
      past: { kind: "full" },
    };
  });
  vi.spyOn(journalDocs, "fetchPublicEntryContexts").mockImplementation(async () => {
    contextCalls += 1;
    return { accountRef: "acc-1", from: "2026-11-01", to: "2026-11-27", items: [], pendingDays: 0 };
  });

  function ToggleActiveHarness() {
    const [active, setActive] = useState(true);
    const [viewState, setViewState] = useState<MeJournalViewState>(() => ({
      accountKey: "acc-1",
      period: { type: "month", anchor: "2026-11-27" },
      anchorTouched: true,
      filter: { kind: "none" },
    }));
    return (
      <>
        <button type="button" onClick={() => setActive((prev) => !prev)}>
          탭 전환
        </button>
        <MeJournalSection
          active={active}
          onOpenJournalPage={() => {}}
          viewState={viewState}
          onViewStateChange={setViewState}
        />
      </>
    );
  }

  renderWithProviders(<ToggleActiveHarness />);

  await waitFor(() => {
    expect(failedCalls).toBeGreaterThanOrEqual(1);
  });
  await new Promise((resolve) => setTimeout(resolve, 25));
  failHistory = false;

  fireEvent.click(screen.getByRole("button", { name: "탭 전환" }));
  fireEvent.click(screen.getByRole("button", { name: "탭 전환" }));

  await waitFor(() => {
    expect(screen.getByText("SK하이닉스")).toBeTruthy();
    expect(contextCalls).toBeGreaterThanOrEqual(1);
  });
  expect(recoveredCalls).toBeGreaterThanOrEqual(2);
});

test("F23: 계좌 전환 시 직전 계좌의 과거 월 범위로 새 계좌 실행 이력을 불필요 조회하지 않는다", async () => {
  let currentAccount = "acc-1";
  const acc2ToDates: string[] = [];

  installGateway(() => ({
    state: "on",
    accountRef: currentAccount,
    accountTail: currentAccount === "acc-1" ? "12" : "34",
    message: "",
    accounts: [
      {
        accountRef: currentAccount,
        broker: "kiwoom",
        keyId: "k1",
        alias: currentAccount === "acc-1" ? "주계좌" : "부계좌",
        accountTail: currentAccount === "acc-1" ? "12" : "34",
        state: "on",
        market: true,
      },
    ],
  }));
  vi.spyOn(publicHistory, "fetchPublicExecutionHistory").mockImplementation(async (account, range) => {
    const accountRef = account ?? "";
    const from = range?.[0] ?? "";
    const to = range?.[1] ?? "";
    if (accountRef === "acc-2") {
      acc2ToDates.push(to);
    }
    return {
      history: {
        accountRef,
        today: "2026-11-27",
        from: from || "2026-11-01",
        to: to || "2026-11-27",
        days: [
          {
            day: to.startsWith("2026-10") ? "2026-10-15" : "2026-11-27",
            executions: [
              {
                orderNo: `${accountRef}-B1`,
                code: "005930",
                name: accountRef === "acc-1" ? "삼성전자" : "NAVER",
                side: "buy",
                quantity: 10,
                price: 70_000,
                time: "09:15:00",
                venue: "krx",
              },
              {
                orderNo: `${accountRef}-S1`,
                code: "005930",
                name: accountRef === "acc-1" ? "삼성전자" : "NAVER",
                side: "sell",
                quantity: 10,
                price: 71_000,
                time: "09:30:00",
                venue: "krx",
              },
            ],
          },
        ],
        pendingDays: 0,
      },
      past: { kind: "full" },
    };
  });
  vi.spyOn(journalDocs, "fetchPublicEntryContexts").mockImplementation(async (account) => ({
    accountRef: account ?? "acc-1",
    from: "2026-11-01",
    to: "2026-11-27",
    items: [],
    pendingDays: 0,
  }));

  const view = renderWithProviders(<MeJournalSection active onOpenJournalPage={() => {}} />);

  await waitFor(() => {
    expect(screen.getByText("삼성전자")).toBeTruthy();
  });

  fireEvent.click(screen.getByRole("button", { name: "이전 달" }));
  await waitFor(() => {
    expect(screen.getByTestId("phone-me-journal-range").textContent).toContain("10월");
  });

  currentAccount = "acc-2";
  await view.client.invalidateQueries({ queryKey: ["system", "orders"] });

  await waitFor(() => {
    expect(screen.getByText("NAVER")).toBeTruthy();
  });
  expect(acc2ToDates.length).toBeGreaterThan(0);
  expect(acc2ToDates.some((to) => to.startsWith("2026-10"))).toBe(false);
});

test("M4: 공개 모드이면 게이트웨이가 있어도 일지 구획이 이 기기에서 볼 수 없다는 막힘을 보인다", async () => {
  installGateway();
  useServerModeStore.setState({ kind: "public" });

  renderWithProviders(<MeJournalSection active onOpenJournalPage={() => {}} />);

  expect(screen.getByText("이 기기에서는 일지를 볼 수 없습니다")).toBeTruthy();
});

test("M4: 게이트웨이가 없는 로컬 모드도 같은 막힘을 보인다", async () => {
  useServerModeStore.setState({ kind: "local" });
  vi.spyOn(gatewayStart, "gatewayRuntime").mockReturnValue(null);

  renderWithProviders(<MeJournalSection active onOpenJournalPage={() => {}} />);

  expect(screen.getByText("이 기기에서는 일지를 볼 수 없습니다")).toBeTruthy();
});
