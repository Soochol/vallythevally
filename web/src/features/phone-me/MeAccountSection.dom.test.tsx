// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, expect, test, vi } from "vitest";
import { useServerModeStore } from "../../api/serverMode";
import { quoteBook, useRealtimeStore } from "../../stores/realtime";
import { stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { ORDER_QUERY_KEY } from "../order/useOrderWrites";
import { PhoneLiveProvider } from "../phone-shell/usePhoneVisibility";
import * as ordersStart from "../../orders/start";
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
    accountRef: "acc-1",
    totalPurchase: 1_900_000,
    totalEvaluation: 2_000_000,
    totalProfit: 100_000,
    estimatedAsset: null,
    creditHoldings: [],
    holdings: [
      {
        code: "005930",
        name: "삼성전자",
        quantity: 10,
        sellableQuantity: 10,
        averagePrice: 70_000,
        currentPrice: 75_000,
        evaluationProfit: 50_000,
        profitRateCenti: 714,
      },
      {
        code: "000660",
        name: "SK하이닉스",
        quantity: 5,
        sellableQuantity: 5,
        averagePrice: 200_000,
        currentPrice: 210_000,
        evaluationProfit: 50_000,
        profitRateCenti: 500,
      },
    ],
  };

  const spy = vi.spyOn(await import("../../orders/start"), "ordersRuntime").mockReturnValue({
    client: {
      watchLink: (listener: (view: { readonly link: "open"; readonly session: null }) => void) => {
        listener({ link: "open", session: null });
        return () => {};
      },
      watch: () => () => {},
      watchEvents: () => () => {},
    },
    orders: {
      status: async () => ({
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
      }),
      balance: async () => balanceBody,
      openOrders: async () => ({ accountRef: "acc-1", orders: [] }),
    },
  } as unknown as ReturnType<typeof import("../../orders/start").ordersRuntime>);
  stubFetch(() => undefined);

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
  spy.mockRestore();
});

test("M4: 공개 모드이면 게이트웨이가 있어도 계좌 구획이 이 기기에서 볼 수 없다는 막힘을 보인다", () => {
  useRealtimeStore.setState({
    connection: { socket: "open", status: { realtime: "live", since: 1_794_186_000, backfilling: false } },
  });
  useServerModeStore.setState({ kind: "public" });
  vi.spyOn(ordersStart, "ordersRuntime").mockReturnValue({} as unknown as ReturnType<typeof ordersStart.ordersRuntime>);
  stubFetch(() => undefined);

  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <PhoneLiveProvider active visible resumeCount={0}>
          <MeAccountSection active liveActive onOpenStock={() => {}} />
        </PhoneLiveProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

  expect(screen.getByText("이 기기에서는 계좌를 볼 수 없습니다")).toBeTruthy();
  useServerModeStore.setState({ kind: "local" });
});

test("M4: 게이트웨이가 없는 로컬 모드는 연결 안 됨 빈 상태를 보인다", () => {
  useRealtimeStore.setState({
    connection: { socket: "open", status: { realtime: "live", since: 1_794_186_000, backfilling: false } },
  });
  useServerModeStore.setState({ kind: "local" });
  vi.spyOn(ordersStart, "ordersRuntime").mockReturnValue(null);
  stubFetch(() => undefined);

  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <PhoneLiveProvider active visible resumeCount={0}>
          <MeAccountSection active liveActive onOpenStock={() => {}} />
        </PhoneLiveProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

  expect(screen.getByText("연결 안 됨")).toBeTruthy();
});
