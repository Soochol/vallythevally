// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createRef } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RankingPage } from "../../api/generated/RankingPage";
import { ApiRequestError } from "../../api/http";
import * as rankingsApi from "../../api/rankings";
import { screensQuery } from "../../api/screener";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { quoteBook } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { PhoneLiveProvider, type PhoneScreenProps } from "../phone-shell";
import { ExploreRankingCard } from "./ExploreRankingCard";
import PhoneExploreScreen from "./screen";

const SAMPLE_PAGE: RankingPage = {
  rows: Array.from({ length: 12 }, (_, index) => ({
    rank: index + 1,
    code: String(100_000 + index),
    name: index === 0 ? "SK하이닉스" : index === 1 ? "삼성전자" : `종목 ${index + 1}`,
    listed: true,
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

function renderExplore(overrides: Partial<PhoneScreenProps> = {}, live = true) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
  });
  queryClient.setQueryData(screensQuery.queryKey, {
    revision: 1,
    screens: [
      { id: "s1", name: "신고가 돌파", markets: [], exclude: [], conditions: [] },
      { id: "s2", name: "거래대금 급증", markets: [], exclude: [], conditions: [] },
    ],
  });
  const props: PhoneScreenProps = {
    active: true,
    liveActive: live,
    scrollRef: createRef<HTMLDivElement>(),
    symbol: "005930",
    section: null,
    stockContext: null,
    onOpenStock: vi.fn(),
    onOpenChart: vi.fn(),
    onCloseChart: vi.fn(),
    onOpenScreen: vi.fn(),
    onOpenFlow: vi.fn(),
    onOpenMenu: vi.fn(),
    onSetSection: vi.fn(),
    onBack: vi.fn(),
    onOpenSearch: vi.fn(),
    ...overrides,
  };
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/?tab=explore"]}>
        <PhoneLiveProvider active={props.active} visible={live} resumeCount={0}>
          <PhoneExploreScreen {...props} />
        </PhoneLiveProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...utils, props, queryClient };
}

beforeEach(() => {
  installDomShims();
  useSelectionStore.setState({ dialog: null });
  useKiwoomLinkStore.setState({ status: null, kiwoom: null, source: null });
  vi.spyOn(rankingsApi, "fetchRanking").mockResolvedValue(SAMPLE_PAGE);
});

resetDomAfterEach();

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PhoneExploreScreen", () => {
  it("renders 8 shortcuts, limits preview rows and quote leases to visible rows, and opens stock on row click", async () => {
    const leaseSpy = vi.spyOn(quoteBook, "lease").mockReturnValue(() => {});
    const { props, container } = renderExplore();

    const shortcuts = screen.getByRole("group", { name: "탐색 바로가기" });
    expect(shortcuts.querySelectorAll("button")).toHaveLength(8);
    expect(screen.getByRole("button", { name: "스크리너" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "수급" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "히트맵" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "ETF" })).toBeTruthy();

    await waitFor(() => {
      expect(screen.getByText("SK하이닉스")).toBeTruthy();
    });

    const rankingSection = container.querySelector("#phone-explore-ranking");
    expect(rankingSection).not.toBeNull();
    expect(rankingSection?.getAttribute("data-explore-rendered-rows")).toBe("6");
    expect(rankingSection?.getAttribute("data-explore-quote-leases")).toBe("6");
    await waitFor(() => {
      expect(leaseSpy).toHaveBeenCalledWith(["100000", "100001", "100002", "100003", "100004", "100005"]);
    });

    fireEvent.click(screen.getByRole("button", { name: "종목 · 조건식 · 기능 찾기" }));
    expect(props.onOpenSearch).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "수급" }));
    expect(props.onOpenFlow).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "장전" }));
    expect(screen.getByTestId("explore-pending-notice").textContent).toContain("준비 중입니다");

    fireEvent.click(screen.getByRole("button", { name: /SK하이닉스/ }));
    expect(props.onOpenStock).toHaveBeenCalledWith(
      "100000",
      expect.objectContaining({
        context: expect.objectContaining({
          previewName: "SK하이닉스",
          listSymbols: ["100000", "100001", "100002", "100003", "100004", "100005"],
        }),
      }),
    );

    expect(screen.getByText("신고가 돌파")).toBeTruthy();
    expect(screen.getByText("거래대금 급증")).toBeTruthy();
  });

  it("shows public mode not_prepared message neutrally without broker names", async () => {
    vi.spyOn(rankingsApi, "fetchRanking").mockRejectedValue(
      new ApiRequestError("not_prepared", "공개 모드에서 준비되지 않은 조건입니다"),
    );
    renderExplore();

    await waitFor(() => {
      expect(screen.getByText("미리 만든 조건만 볼 수 있습니다")).toBeTruthy();
    });
    expect(document.body.textContent).not.toMatch(/키움|한투|한국투자|점검|장애/);
  });

  it("releases quote leases when liveActive becomes false", async () => {
    const release = vi.fn();
    vi.spyOn(quoteBook, "lease").mockReturnValue(release);
    const { rerender, props, queryClient } = renderExplore({}, true);

    await waitFor(() => {
      expect(screen.getByText("SK하이닉스")).toBeTruthy();
    });

    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/?tab=explore"]}>
          <PhoneLiveProvider active={false} visible={false} resumeCount={0}>
            <PhoneExploreScreen {...props} active={false} liveActive={false} />
          </PhoneLiveProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(release).toHaveBeenCalledTimes(1);
  });

  it("F28: 숨겨진 상태(liveActive=false)에서 거래소를 바꿔도 백그라운드 /api/rankings 요청이 발생하지 않는다", async () => {
    const fetchSpy = vi.spyOn(rankingsApi, "fetchRanking");
    const { rerender, props, queryClient } = renderExplore({}, true);

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/?tab=explore"]}>
          <PhoneLiveProvider active={false} visible={false} resumeCount={0}>
            <PhoneExploreScreen {...props} active={false} liveActive={false} />
          </PhoneLiveProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fetchSpy.mockClear();
    useUiStore.getState().setVenue("krx");
    await Promise.resolve();
    expect(fetchSpy).toHaveBeenCalledTimes(0);
    useUiStore.getState().setVenue("combined");
  });

  it("F3: 숨김 전환(liveActive false->true) 시 순위 행과 사용자 정렬을 초기화하지 않고 resumeCount 증가 시에만 1회 재조회한다", async () => {
    const fetchSpy = vi.spyOn(rankingsApi, "fetchRanking");
    const { rerender, props, queryClient } = renderExplore({}, true);

    await waitFor(() => {
      expect(screen.getByText("SK하이닉스")).toBeTruthy();
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const table = screen.getByRole("table", { name: "순위 미리보기" });
    const nameSortBtn = within(table).getByRole("button", { name: "종목" });
    fireEvent.click(nameSortBtn);
    const sortHeader = nameSortBtn.closest("th")!;
    expect(sortHeader.getAttribute("aria-sort")).toBe("ascending");
    const firstSortedName = within(table).getAllByRole("row")[1]?.textContent ?? "";
    expect(firstSortedName.length).toBeGreaterThan(0);

    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/?tab=explore"]}>
          <PhoneLiveProvider active={false} visible={false} resumeCount={0}>
            <PhoneExploreScreen {...props} active={false} liveActive={false} />
          </PhoneLiveProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(within(table).getAllByRole("row")[1]?.textContent).toBe(firstSortedName);
    expect(sortHeader.getAttribute("aria-sort")).toBe("ascending");

    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/?tab=explore"]}>
          <PhoneLiveProvider active visible resumeCount={0}>
            <PhoneExploreScreen {...props} active liveActive />
          </PhoneLiveProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(within(table).getAllByRole("row")[1]?.textContent).toBe(firstSortedName);
    expect(sortHeader.getAttribute("aria-sort")).toBe("ascending");
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/?tab=explore"]}>
          <PhoneLiveProvider active visible resumeCount={1}>
            <PhoneExploreScreen {...props} active liveActive />
          </PhoneLiveProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });
    expect(within(table).getAllByRole("row")[1]?.textContent).toBe(firstSortedName);
    expect(sortHeader.getAttribute("aria-sort")).toBe("ascending");
  });

  it("F18: 10초 이상 숨김 뒤 resumeCount 복귀 시 이중 조회가 발생하지 않고, 비활성 중 증가한 resumeCount를 보존하며, 초기 오류 뒤 복귀 시 재시도한다", async () => {
    const nowSpy = vi.spyOn(Date, "now");
    let now = 1_794_186_000_000;
    nowSpy.mockImplementation(() => now);
    const fetchSpy = vi.spyOn(rankingsApi, "fetchRanking");
    const { rerender, props, queryClient } = renderExplore({}, true);

    await waitFor(() => {
      expect(screen.getByText("SK하이닉스")).toBeTruthy();
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/?tab=explore"]}>
          <PhoneLiveProvider active={false} visible={false} resumeCount={0}>
            <PhoneExploreScreen {...props} active={false} liveActive={false} />
          </PhoneLiveProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    now += 12_000;

    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/?tab=explore"]}>
          <PhoneLiveProvider active visible resumeCount={1}>
            <PhoneExploreScreen {...props} active liveActive />
          </PhoneLiveProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/?tab=explore"]}>
          <PhoneLiveProvider active={false} visible={false} resumeCount={2}>
            <PhoneExploreScreen {...props} active={false} liveActive={false} />
          </PhoneLiveProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    now += 1_000;
    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/?tab=explore"]}>
          <PhoneLiveProvider active visible resumeCount={2}>
            <PhoneExploreScreen {...props} active liveActive />
          </PhoneLiveProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(3);
    });
  });

  it("F18: 초기 순위 조회 실패(page=null) 뒤 resumeCount 복귀 시 자동으로 재시도해 복구한다", async () => {
    const fetchSpy = vi
      .spyOn(rankingsApi, "fetchRanking")
      .mockRejectedValueOnce(new ApiRequestError("network", "fail"))
      .mockResolvedValueOnce(SAMPLE_PAGE);
    const { rerender, props, queryClient } = renderExplore({}, true);

    await waitFor(() => {
      expect(screen.getByText("순위를 받지 못했습니다")).toBeTruthy();
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/?tab=explore"]}>
          <PhoneLiveProvider active visible resumeCount={1}>
            <PhoneExploreScreen {...props} active liveActive />
          </PhoneLiveProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("SK하이닉스")).toBeTruthy();
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("cardId={null}인 순위 카드는 id 속성을 생략하고 homeCard 액션 버튼에 ph-card-action 클래스를 쓴다", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
    });
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/?screen=home"]}>
          <PhoneLiveProvider active visible resumeCount={0}>
            <ExploreRankingCard
              slice="tradeAmount"
              onSliceChange={vi.fn()}
              expanded={false}
              onToggleExpanded={vi.fn()}
              onOpenStock={vi.fn()}
              showControls={false}
              moreAction={{ label: "모두 보기 ›", onClick: vi.fn() }}
              cardId={null}
              homeCard="ranking"
            />
            <ExploreRankingCard
              slice="tradeAmount"
              onSliceChange={vi.fn()}
              expanded={false}
              onToggleExpanded={vi.fn()}
              onOpenStock={vi.fn()}
            />
          </PhoneLiveProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const homeRanking = container.querySelector<HTMLElement>("[data-home-card='ranking']")!;
    expect(homeRanking.hasAttribute("id")).toBe(false);
    expect(container.querySelectorAll("#phone-explore-ranking")).toHaveLength(1);
    const moreBtn = within(homeRanking).getByRole("button", { name: "모두 보기 ›" });
    expect(moreBtn.className).toBe("ph-card-action");
  });
});
