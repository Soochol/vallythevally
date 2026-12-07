// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, expect, test, vi } from "vitest";
import { quoteBook, useRealtimeStore } from "../../stores/realtime";
import { stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { ORDER_QUERY_KEY } from "../order/useOrderWrites";
import { PhoneLiveProvider } from "../phone-shell/usePhoneVisibility";
import { MeAccountSection } from "./MeAccountSection";

resetDomAfterEach();

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

class ImmediateIntersectionObserver implements IntersectionObserver {
  readonly root = null;
  readonly rootMargin = "";
  readonly scrollMargin = "";
  readonly thresholds = [0.01];
  private readonly callback: IntersectionObserverCallback;

  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
  }

  observe(target: Element): void {
    this.callback(
      [
        {
          target,
          isIntersecting: true,
          intersectionRatio: 1,
          boundingClientRect: target.getBoundingClientRect(),
          intersectionRect: target.getBoundingClientRect(),
          rootBounds: null,
          time: 0,
        },
      ],
      this,
    );
  }

  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}

test("F17: balanceQuery 캐시가 유지된 상태로 accountOpen이 false->true 및 true->false->true 전환 시 IntersectionObserver가 부착되어 시세 구독이 회복된다", async () => {
  installDomShims();
  vi.stubGlobal("IntersectionObserver", ImmediateIntersectionObserver);
  useRealtimeStore.setState({
    connection: { socket: "open", status: { realtime: "live", since: 1_794_186_000, backfilling: false } },
  });
  vi.spyOn(quoteBook, "lease").mockReturnValue(() => {});

  let accountState: "off" | "on" = "off";
  const balanceBody = {
    cash: 1_000_000,
    totalEvaluation: 2_000_000,
    totalProfit: 100_000,
    holdings: [
      {
        code: "005930",
        name: "삼성전자",
        quantity: 10,
        availableQuantity: 10,
        averagePrice: 70_000,
        currentPrice: 75_000,
        evaluationProfit: 50_000,
        profitRate: 7.14,
      },
      {
        code: "000660",
        name: "SK하이닉스",
        quantity: 5,
        availableQuantity: 5,
        averagePrice: 200_000,
        currentPrice: 210_000,
        evaluationProfit: 50_000,
        profitRate: 5.0,
      },
    ],
  };

  stubFetch((call) => {
    if (call.pathname === "/api/system/orders") {
      return {
        body: {
          state: accountState,
          accountRef: "acc-1",
          accountTail: "12",
          message: "",
          accounts: [
            {
              accountRef: "acc-1",
              broker: "kiwoom",
              keyId: "k1",
              alias: "주계좌",
              accountTail: "12",
              state: accountState,
              market: true,
            },
          ],
          capabilities: {},
        },
      };
    }
    if (call.pathname === "/api/orders/balance") return { body: balanceBody };
    if (call.pathname === "/api/orders/open") return { body: { orders: [] } };
    return undefined;
  });

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queryClient.setQueryData([...ORDER_QUERY_KEY, "acc-1", "phone-balance"], balanceBody);
  queryClient.setQueryData([...ORDER_QUERY_KEY, "acc-1", "phone-open"], { orders: [] });

  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <PhoneLiveProvider active visible resumeCount={0}>
          <MeAccountSection active liveActive onOpenStock={() => {}} />
        </PhoneLiveProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

  await waitFor(() => {
    expect(screen.getByTestId("phone-me-account-section").getAttribute("data-leased-quotes")).toBe("0");
    expect(screen.getByText(/계좌 조회를 켜면/)).toBeTruthy();
  });

  accountState = "on";
  await act(async () => {
    await queryClient.invalidateQueries({ queryKey: ["system", "orders"] });
  });

  await waitFor(() => {
    expect(screen.getByTestId("phone-me-holdings")).toBeTruthy();
    expect(screen.getByTestId("phone-me-account-section").getAttribute("data-leased-quotes")).toBe("2");
  });

  accountState = "off";
  await act(async () => {
    await queryClient.invalidateQueries({ queryKey: ["system", "orders"] });
  });
  await waitFor(() => {
    expect(screen.getByTestId("phone-me-account-section").getAttribute("data-leased-quotes")).toBe("0");
  });

  accountState = "on";
  await act(async () => {
    await queryClient.invalidateQueries({ queryKey: ["system", "orders"] });
  });
  await waitFor(() => {
    expect(screen.getByTestId("phone-me-holdings")).toBeTruthy();
    expect(screen.getByTestId("phone-me-account-section").getAttribute("data-leased-quotes")).toBe("2");
  });
});
