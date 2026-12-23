// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createRef } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RankingPage } from "../../api/generated/RankingPage";
import { ApiRequestError } from "../../api/http";
import * as rankingsApi from "../../api/rankings";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { quoteBook, whaleBook } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import {
  PhoneHeaderSlotsProvider,
  PhoneLiveProvider,
  type PhoneScreenProps,
  PhoneShellHeader,
  usePhoneShellStore,
} from "../phone-shell";
import PhoneRankScreen from "./screen";

const TRADE_AMOUNT_PAGE: RankingPage = {
  rows: Array.from({ length: 10 }, (_, index) => ({
    rank: index + 1,
    code: String(100_000 + index),
    name: index === 0 ? "SK하이닉스" : index === 1 ? "삼성전자" : `종목 ${index + 1}`,
    listed: index !== 2,
    price: 70_000 + index * 1_000,
    changeRate: index % 2 === 0 ? 1.66 : -0.79,
    figures: {
      kind: "tradeAmount",
      tradeAmount: (1_000 - index * 50) * 100_000_000,
      volume: 1_200_000 + index * 10_000,
      placesGained: 0,
    },
  })),
  pages: 1,
  end: true,
  limited: false,
  hidden: 0,
  fetchedAt: Math.floor(Date.now() / 1000) - 12,
  source: "kiwoom",
};

const GAINERS_PAGE: RankingPage = {
  rows: [
    {
      rank: 1,
      code: "000660",
      name: "SK하이닉스",
      listed: true,
      price: 214_500,
      changeRate: 3.12,
      figures: { kind: "movers", priceChange: 6_500, volume: 4_000_000 },
    },
  ],
  pages: 1,
  end: true,
  limited: false,
  hidden: 0,
  fetchedAt: Math.floor(Date.now() / 1000) - 5,
  source: "kiwoom",
};

const PROGRAM_PAGE: RankingPage = {
  rows: [
    {
      rank: 1,
      code: "000660",
      name: "SK하이닉스",
      listed: true,
      price: 214_500,
      changeRate: 3.12,
      figures: { kind: "netAmounts", net: 1_500_000_000, buy: 2_000_000_000, sell: 500_000_000 },
    },
  ],
  pages: 1,
  end: true,
  limited: false,
  hidden: 0,
  fetchedAt: Math.floor(Date.now() / 1000) - 4,
  source: "kiwoom",
};

function makeProps(overrides: Partial<PhoneScreenProps> = {}): PhoneScreenProps {
  return {
    active: true,
    liveActive: true,
    scrollRef: createRef<HTMLDivElement>(),
    symbol: "005930",
    section: null,
    stockContext: null,
    onOpenStock: vi.fn(),
    onOpenScreen: vi.fn(),
    onOpenFlow: vi.fn(),
    onOpenMenu: vi.fn(),
    onSetSection: vi.fn(),
    onBack: vi.fn(),
    onOpenSearch: vi.fn(),
    ...overrides,
  };
}

function rankElement(
  props: PhoneScreenProps,
  options: { readonly queryClient: QueryClient; readonly live?: boolean; readonly resumeCount?: number },
) {
  const live = options.live ?? props.liveActive;
  return (
    <QueryClientProvider client={options.queryClient}>
      <MemoryRouter initialEntries={["/?screen=rank"]}>
        <PhoneHeaderSlotsProvider>
          <PhoneShellHeader
            menuOpen={false}
            title="순위"
            onOpenMenu={props.onOpenMenu}
            onOpenSearch={props.onOpenSearch}
          />
          <PhoneLiveProvider
            active={props.active}
            visible={live}
            resumeCount={options.resumeCount ?? 0}
          >
            <PhoneRankScreen {...props} />
          </PhoneLiveProvider>
        </PhoneHeaderSlotsProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function renderRank(overrides: Partial<PhoneScreenProps> = {}, live = true) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
  });
  const props = makeProps({ liveActive: live, ...overrides });
  const utils = render(rankElement(props, { queryClient, live }));
  return { ...utils, props, queryClient };
}

beforeEach(() => {
  installDomShims();
  useSelectionStore.setState({ dialog: null, toast: null });
  useKiwoomLinkStore.setState({ status: null, kiwoom: null, source: null });
  usePhoneShellStore.setState({ rankTab: "tradeAmount" });
  useUiStore.getState().setVenue("combined");
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
  vi.spyOn(rankingsApi, "fetchRanking").mockImplementation(async (ranking) => {
    if (ranking.kind === "gainers" || ranking.kind === "losers") return GAINERS_PAGE;
    if (ranking.kind === "program") return PROGRAM_PAGE;
    return TRADE_AMOUNT_PAGE;
  });
});

resetDomAfterEach();

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PhoneRankScreen", () => {
  it("예상체결가를 보이는 줄을 열면 종목 화면에는 마지막 체결가를 넘긴다", async () => {
    const lastTrade = { symbol: "100000", price: 214_500, change: 6_500, changeRate: 3.12, volume: 3_000_000, t: 1_794_186_000, source: "realtime" as const, venue: "combined" as const };
    const shown = { quote: { ...lastTrade, price: 220_000, change: 12_000, changeRate: 5.77, source: "expected" as const }, limited: false, stale: false, lastTrade };
    const empty = { quote: undefined, limited: false, stale: false };
    vi.spyOn(quoteBook, "get").mockImplementation((code) => (code === "100000" ? shown : empty));
    const { props, container } = renderRank();
    await waitFor(() => expect(container.querySelector("[data-rank-symbol='100000'] .phone-stock-row-price")?.textContent).toBe("220,000* 예상체결"));
    fireEvent.click(container.querySelector<HTMLElement>("[data-rank-symbol='100000']")!);
    expect(props.onOpenStock).toHaveBeenCalledWith("100000", { context: expect.objectContaining({ previewPrice: 214_500, previewChangeRate: 3.12 }) });
  });

  it("renders 5 bottom bar tabs, PhoneStockRow with HorizontalCandle, and switches subtext per tab", async () => {
    const leaseSpy = vi.spyOn(quoteBook, "lease").mockReturnValue(() => {});
    const liveEntry = {
      quote: {
        symbol: "100000",
        price: 214_500,
        change: 6_500,
        changeRate: 3.12,
        volume: 3_000_000,
        tradedMillionWon: 1_000_000,
        open: 209_500,
        high: 216_000,
        low: 208_500,
        t: 1_794_186_000,
        source: "realtime" as const,
        venue: "combined" as const,
      },
      expected: false,
      limited: false,
      stale: false,
    };
    const emptyEntry = { quote: undefined, expected: false, limited: false, stale: false };
    vi.spyOn(quoteBook, "get").mockImplementation((code) =>
      code === "100000" ? liveEntry : emptyEntry,
    );

    const { props, container } = renderRank();

    const bottomBar = screen.getByTestId("phone-bottom-bar");
    const tabs = within(bottomBar).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      "거래대금",
      "상승",
      "하락",
      "고래",
      "프로그램",
    ]);

    await waitFor(() => {
      expect(screen.getByText("SK하이닉스")).toBeTruthy();
    });

    expect(screen.getByTestId("rank-freshness")).toBeTruthy();
    const firstRow = container.querySelector<HTMLElement>("[data-rank-symbol='100000']")!;
    expect(firstRow.className).toContain("phone-stock-row");
    expect(firstRow.querySelector("[data-horizontal-candle]")).not.toBeNull();
    expect(firstRow.textContent).toContain("1.0조");

    const secondRow = container.querySelector<HTMLElement>("[data-rank-symbol='100001']")!;
    expect(secondRow.textContent).toContain("950억");

    await waitFor(() => {
      expect(leaseSpy).toHaveBeenCalledWith(
        expect.arrayContaining(["100000", "100001"]),
      );
      expect(leaseSpy.mock.calls.at(-1)?.[0]).not.toContain("100002");
    });

    const unlistedRow = container.querySelector<HTMLElement>("[data-rank-symbol='100002']")!;
    fireEvent.click(unlistedRow);
    expect(props.onOpenStock).not.toHaveBeenCalled();
    expect(useSelectionStore.getState().toast?.text).toBe("차트로 열 수 없는 종목입니다");

    fireEvent.click(firstRow);
    expect(props.onOpenStock).toHaveBeenCalledWith(
      "100000",
      expect.objectContaining({
        context: expect.objectContaining({
          previewName: "SK하이닉스",
          previewPrice: 214_500,
        }),
      }),
    );

    fireEvent.click(within(bottomBar).getByRole("tab", { name: "상승" }));
    expect(props.onSetSection).toHaveBeenCalledWith("gainers");
    await waitFor(() => {
      expect(screen.getByText("전일대비 +6,500")).toBeTruthy();
    });

    fireEvent.click(within(bottomBar).getByRole("tab", { name: "프로그램" }));
    expect(props.onSetSection).toHaveBeenCalledWith("program");
    await waitFor(() => {
      expect(screen.getByText("순매수 +15.00억")).toBeTruthy();
    });
  });

  it("changes market and program direction via header filter menu", async () => {
    const fetchSpy = vi.spyOn(rankingsApi, "fetchRanking");
    renderRank();

    await waitFor(() => {
      expect(screen.getByText("SK하이닉스")).toBeTruthy();
    });

    const trigger = screen.getByTestId("rank-filter-trigger");
    expect(trigger.textContent).toContain("전체 시장");
    fireEvent.click(trigger);

    const kospiOption = screen.getByRole("menuitemradio", { name: "코스피" });
    fireEvent.click(kospiOption);

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ kind: "tradeAmount", market: "kospi" }),
        1,
        expect.any(String),
      );
    });
    expect(screen.getByTestId("rank-filter-trigger").textContent).toContain("코스피");

    const bottomBar = screen.getByTestId("phone-bottom-bar");
    fireEvent.click(within(bottomBar).getByRole("tab", { name: "프로그램" }));
    await waitFor(() => {
      expect(screen.getByTestId("rank-filter-trigger").textContent).toContain("코스피 · 순매수");
    });

    fireEvent.click(screen.getByTestId("rank-filter-trigger"));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "순매도" }));
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ kind: "program", market: "kospi", direction: "netSell" }),
        1,
        expect.any(String),
      );
    });
  });

  it("subscribes to whaleBook only on the whale tab and renders whale net amount subtext", async () => {
    const whaleSubSpy = vi.spyOn(whaleBook, "subscribe");
    const whaleSnap = {
      initialized: true,
      availability: "ready" as const,
      watchedCount: 1,
      epoch: 1,
      events: [
        {
          id: 1,
          at: Math.floor(Date.now() / 1000) - 3,
          symbol: "000660",
          side: "buy" as const,
          price: 214_500,
          quantity: 10_000,
          amountWon: 3_100_000_000,
        },
      ],
      summaries: new Map([
        [
          "000660",
          {
            symbol: "000660",
            buyCount: 3,
            sellCount: 0,
            buyWon: 3_100_000_000,
            sellWon: 0,
            netWon: 3_100_000_000,
            maxBuyWon: 1_500_000_000,
            maxSellWon: 0,
            lastPrice: 214_500,
            lastAt: Math.floor(Date.now() / 1000) - 3,
            tiers: [],
          },
        ],
      ]),
    };
    vi.spyOn(whaleBook, "getSnapshot").mockReturnValue(whaleSnap);

    renderRank();
    expect(whaleSubSpy).not.toHaveBeenCalled();

    const bottomBar = screen.getByTestId("phone-bottom-bar");
    fireEvent.click(within(bottomBar).getByRole("tab", { name: "고래" }));

    await waitFor(() => {
      expect(whaleSubSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByText("순매수 +31.00억")).toBeTruthy();
    });
    expect(screen.queryByTestId("rank-filter-trigger")).toBeNull();
  });

  it("shows neutral not_prepared message without broker names and hides freshness when empty", async () => {
    vi.spyOn(rankingsApi, "fetchRanking").mockRejectedValue(
      new ApiRequestError("not_prepared", "공개 모드에서 준비되지 않은 조건입니다"),
    );
    renderRank();

    await waitFor(() => {
      expect(screen.getByText("미리 만든 조건만 볼 수 있습니다")).toBeTruthy();
    });
    expect(screen.queryByTestId("rank-freshness")).toBeNull();
    expect(document.body.textContent).not.toMatch(/키움|한투|한국투자|점검|장애/);
  });

  it("releases quote leases and blocks background fetches when liveActive becomes false, and refetches on resume", async () => {
    const release = vi.fn();
    vi.spyOn(quoteBook, "lease").mockReturnValue(release);
    const fetchSpy = vi.spyOn(rankingsApi, "fetchRanking");
    const { rerender, props, queryClient } = renderRank({}, true);

    await waitFor(() => {
      expect(screen.getByText("SK하이닉스")).toBeTruthy();
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    rerender(
      rankElement(
        { ...props, active: false, liveActive: false },
        { queryClient, live: false, resumeCount: 0 },
      ),
    );
    expect(release).toHaveBeenCalledTimes(1);

    fetchSpy.mockClear();
    act(() => {
      useUiStore.getState().setVenue("krx");
    });
    await Promise.resolve();
    expect(fetchSpy).toHaveBeenCalledTimes(0);

    act(() => {
      useUiStore.getState().setVenue("combined");
    });
    rerender(
      rankElement(
        { ...props, active: true, liveActive: true },
        { queryClient, live: true, resumeCount: 1 },
      ),
    );

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });
  });

  it("keeps the newly tapped tab even before the parent URL section prop catches up", async () => {
    const onSetSection = vi.fn();
    renderRank({ section: "gainers", onSetSection }, true);

    await waitFor(() => {
      expect(screen.getByRole("tab", { name: "상승" }).getAttribute("aria-selected")).toBe("true");
    });

    fireEvent.click(screen.getByRole("tab", { name: "거래대금" }));

    expect(onSetSection).toHaveBeenCalledWith("tradeAmount");
    expect(usePhoneShellStore.getState().rankTab).toBe("tradeAmount");
    expect(screen.getByRole("tab", { name: "거래대금" }).getAttribute("aria-selected")).toBe("true");
  });
});
