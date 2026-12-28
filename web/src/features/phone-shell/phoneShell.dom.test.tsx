// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { type ReactNode, useCallback } from "react";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useServerModeStore } from "../../api/serverMode";
import { applyTheme } from "../../persist/theme";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { useSessionCapabilitiesStore } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { preloadPage } from "../page-rail/PageStage";
import { getPhoneSurface } from "../surface/surfacePort";
import {
  createScreenRegistry,
  PHONE_VISIBILITY_GRACE_MS,
  PhoneHeaderPortal,
  type PhoneScreenProps,
  PhoneShell,
  usePhoneLive,
  usePhoneShellStore,
  usePhoneSubscription,
} from "./index";

let originalVisibilityState: PropertyDescriptor | undefined;

function setDocumentVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: state,
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

const findScreen = async () => import("../phone-find/screen");
const meScreen = async () => import("../phone-me/screen");

const tapTab = (label: string) =>
  fireEvent.click(within(screen.getByTestId("phone-tab-bar")).getByRole("button", { name: label }));
const tapView = (label: string) =>
  fireEvent.click(within(screen.getByTestId("phone-view-row")).getByRole("tab", { name: label }));
const currentTab = () =>
  within(screen.getByTestId("phone-tab-bar"))
    .getAllByRole("button")
    .filter((button) => button.getAttribute("aria-current") === "page")
    .map((button) => button.textContent);
const meRows = () =>
  within(screen.getByRole("navigation", { name: "내 것" }))
    .getAllByRole("button")
    .map((button) => button.textContent);

function LocationProbe() {
  const loc = useLocation();
  return <span data-testid="probe-url">{`${loc.pathname}${loc.search}`}</span>;
}

function renderWithQuery(initialEntries: string[], ui: ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeAll(async () => {
  await Promise.all([findScreen(), meScreen(), ...(["heatmap", "market", "etf", "journal", "board"] as const).map(preloadPage)]);
}, 30_000);

beforeEach(() => {
  originalVisibilityState = Object.getOwnPropertyDescriptor(document, "visibilityState");
  installDomShims();
  setDocumentVisibility("visible");
  applyTheme({ mode: "dark" });
  stubFetch(({ pathname }) => {
    if (pathname.startsWith("/api/symbols/")) {
      const code = decodeURIComponent(pathname.slice("/api/symbols/".length));
      const name = code === "000660" ? "SK하이닉스" : "삼성전자";
      return { body: { code, name, market: "KOSPI" } };
    }
    if (pathname === "/api/quotes") {
      return {
        body: [
          {
            symbol: "005930",
            price: 193500,
            change: -4000,
            changeRate: -2.03,
            volume: 1000000,
            t: 1_794_186_000,
            source: "rest",
            venue: "krx",
          },
        ],
      };
    }
    return { body: {} };
  });
  useServerModeStore.setState({ kind: "local", marketClosedToday: null });
  useAccountStore.setState({ status: null, pushes: 0, loginFailure: null });
  useSessionCapabilitiesStore.setState({ catalogEditor: false, roles: [], accountId: null });
  useSelectionStore.setState({ dialog: null });
  usePhoneShellStore.setState({
    symbol: "005930",
    stockSection: "chart",
    watchTab: "list",
    rankTab: "tradeAmount",
    lastStockQuote: null,
    lastScreen: "home",
    marketTab: "flow",
    watchListId: null,
  });
  useUiStore.setState({ prefs: DEFAULT_UI_PREFS });
});

resetDomAfterEach();

afterEach(() => {
  if (originalVisibilityState) {
    Object.defineProperty(document, "visibilityState", originalVisibilityState);
  } else {
    delete (document as { visibilityState?: unknown }).visibilityState;
  }
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("PhoneShell 사이트 헤더 · 아래 다섯 칸 · 구독 수 상한", () => {
  it("목록 화면이 뜨면 종목 화면 코드를 미리 받아 첫 종목을 대기 화면 없이 그린다", async () => {
    vi.stubGlobal("requestIdleCallback", (run: () => void) => {
      run();
      return 0;
    });
    const registry = createScreenRegistry({
      "../phone-stock/screen.tsx": async () => ({ default: () => <p>종목 본문</p> }),
    });
    renderWithQuery(["/?screen=home"], <PhoneShell page="workspace" registry={registry} />);
    await act(async () => {});

    act(() => getPhoneSurface()?.openStock({ code: "005930", name: "삼성전자" }));
    expect(screen.getByText("종목 본문")).toBeTruthy();
  });

  it("단일 행 헤더와 아래 다섯 칸으로 화면을 전환하고 숨긴 화면의 구독을 0으로 끊는다", async () => {
    const activeSubs = { home: 0, watch: 0 };
    const subEvents: string[] = [];

    const HomeScreen = ({ scrollRef }: PhoneScreenProps) => {
      const subscribe = useCallback(() => {
        activeSubs.home += 1;
        subEvents.push("sub:home");
        return () => {
          activeSubs.home -= 1;
          subEvents.push("unsub:home");
        };
      }, []);
      usePhoneSubscription(true, subscribe);
      return (
        <div className="phone-shell-screen">
          <div ref={scrollRef} data-testid="home-scroll">홈 본문</div>
        </div>
      );
    };

    const WatchScreen = ({ scrollRef }: PhoneScreenProps) => {
      const subscribe = useCallback(() => {
        activeSubs.watch += 1;
        subEvents.push("sub:watch");
        return () => {
          activeSubs.watch -= 1;
          subEvents.push("unsub:watch");
        };
      }, []);
      usePhoneSubscription(true, subscribe);
      return (
        <div className="phone-shell-screen">
          <div ref={scrollRef}>관심 본문</div>
        </div>
      );
    };

    const registry = createScreenRegistry({
      "../phone-home/screen.tsx": async () => ({ default: HomeScreen }),
      "../phone-watch/screen.tsx": async () => ({ default: WatchScreen }),
      "../phone-me/screen.tsx": meScreen,
    });

    const { container } = renderWithQuery(["/"], <PhoneShell page="workspace" registry={registry} />);

    await waitFor(() => expect(screen.getByText("홈 본문")).toBeTruthy());
    expect(within(screen.getByTestId("phone-tab-bar")).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "시장",
      "관심",
      "찾기",
      "순위",
      "내 것",
    ]);
    expect(currentTab()).toEqual(["시장"]);
    expect(screen.queryByRole("button", { name: "메뉴" })).toBeNull();
    expect(screen.getByTestId("phone-site-header")).toBeTruthy();
    expect(screen.getByTestId("phone-brand-home")).toBeTruthy();
    expect(screen.queryByTestId("phone-header-avatar")).toBeNull();
    expect(activeSubs).toEqual({ home: 1, watch: 0 });

    tapTab("관심");
    await waitFor(() => expect(screen.getByText("관심 본문")).toBeTruthy());
    expect(screen.getByTestId("phone-header-title").textContent).toBe("관심종목");
    expect(screen.queryByTestId("phone-brand-home")).toBeNull();
    expect(currentTab()).toEqual(["관심"]);
    expect(activeSubs).toEqual({ home: 0, watch: 1 });
    expect(container.querySelector<HTMLElement>("[data-phone-tab-pane='market']")?.style.display).toBe("none");

    tapTab("내 것");
    await waitFor(() => expect(screen.getByTestId("phone-me-screen")).toBeTruthy());
    expect(screen.getByTestId("phone-header-title").textContent).toBe("내 것");
    expect(meRows()).toEqual(["매매 복기", "백테스트", "채팅", "게시판", "설정"]);
    expect(activeSubs).toEqual({ home: 0, watch: 0 });

    tapTab("시장");
    await waitFor(() => expect(activeSubs).toEqual({ home: 1, watch: 0 }));

    expect(subEvents).toEqual(["sub:home", "unsub:home", "sub:watch", "unsub:watch", "sub:home"]);
  });

  it("이름 줄로 옮기면 보이는 보기만 구독하고 방문한 다른 보기와 다른 칸은 0으로 끊는다", async () => {
    const activeSubs = new Set<string>();
    const RankScreen = ({ section, liveActive, scrollRef }: PhoneScreenProps) => {
      const subscribe = useCallback(() => {
        activeSubs.add(section!);
        return () => {
          activeSubs.delete(section!);
        };
      }, [section]);
      usePhoneSubscription(liveActive, subscribe);
      return <div ref={scrollRef}>{`순위 본문 ${section}`}</div>;
    };
    const HomeScreen = ({ scrollRef }: PhoneScreenProps) => <div ref={scrollRef}>홈</div>;
    const registry = createScreenRegistry({
      "../phone-home/screen.tsx": async () => ({ default: HomeScreen }),
      "../phone-rank/screen.tsx": async () => ({ default: RankScreen }),
    });

    renderWithQuery(["/?screen=rank"], <PhoneShell page="workspace" registry={registry} />);

    await waitFor(() => expect([...activeSubs]).toEqual(["tradeAmount"]));
    tapView("상승");
    await waitFor(() => expect([...activeSubs]).toEqual(["gainers"]));
    tapView("고래");
    await waitFor(() => expect([...activeSubs]).toEqual(["whale"]));
    tapView("상승");
    await waitFor(() => expect([...activeSubs]).toEqual(["gainers"]));
    tapTab("시장");
    await waitFor(() => expect(screen.getByText("홈")).toBeTruthy());
    expect([...activeSubs]).toEqual([]);
    tapTab("순위");
    await waitFor(() => expect([...activeSubs]).toEqual(["gainers"]));
  });

  it("공개 모드에서 운영자에게만 운영 줄을 보이고 설정의 색상이 테마를 전환한다", async () => {
    const HomeScreen = ({ scrollRef }: PhoneScreenProps) => <div ref={scrollRef}>홈</div>;
    const registry = createScreenRegistry({
      "../phone-home/screen.tsx": async () => ({ default: HomeScreen }),
      "../phone-me/screen.tsx": meScreen,
    });

    useServerModeStore.setState({ kind: "public", marketClosedToday: null });
    useAccountStore.setState({
      status: {
        state: "signed_in",
        accountId: "acc-1",
        provider: "naver",
        signedInAt: 1_794_186_000,
        sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
      },
      pushes: 1,
      loginFailure: null,
    });
    useSessionCapabilitiesStore.setState({ catalogEditor: false, roles: [], accountId: "acc-1" });

    renderWithQuery(["/?screen=me"], <PhoneShell page="workspace" registry={registry} />);

    await waitFor(() => expect(screen.getByTestId("phone-me-screen")).toBeTruthy());
    expect(meRows()).toContain("요청사항");
    expect(meRows()).not.toContain("운영");

    act(() => {
      useSessionCapabilitiesStore.setState({ catalogEditor: true, roles: ["operator"], accountId: "acc-1" });
    });
    expect(meRows()).toContain("운영");

    fireEvent.click(screen.getByRole("button", { name: "설정" }));
    const colors = await screen.findByRole("group", { name: "색상" });
    expect(document.documentElement.dataset.theme).toBe("dark");
    fireEvent.click(within(colors).getByRole("button", { name: "화이트" }));
    expect(document.documentElement.dataset.theme).toBe("light");

    tapTab("내 것");
    await waitFor(() => expect(screen.getByRole("navigation", { name: "내 것" })).toBeTruthy());
  });

  it("사이트 헤더 검색 버튼이 검색 대화상자를 열고 아바타 버튼은 두지 않는다", async () => {
    const HomeScreen = ({ scrollRef }: PhoneScreenProps) => <div ref={scrollRef}>홈 화면</div>;
    const registry = createScreenRegistry({
      "../phone-home/screen.tsx": async () => ({ default: HomeScreen }),
    });

    renderWithQuery(["/?screen=home"], <PhoneShell page="workspace" registry={registry} />);

    await waitFor(() => expect(screen.getByText("홈 화면")).toBeTruthy());
    expect(screen.queryByTestId("phone-header-avatar")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "종목 검색" }));
    expect(useSelectionStore.getState().dialog).toEqual({ kind: "search", purpose: "open" });
  });

  it("마지막에 보던 종목 탭을 기억하고 찾기의 최근 본 종목으로 돌아올 때 복원하며 옛 ?screen=chart 주소는 차트 탭을 연다", async () => {
    const HomeScreen = ({ scrollRef }: PhoneScreenProps) => <div ref={scrollRef}>홈 화면</div>;
    const StockScreen = ({ symbol, section, onSetSection, onSelectStockSymbol, onOpenScreen }: PhoneScreenProps) => (
      <div>
        <button type="button" onClick={() => onOpenScreen("home")}>
          시장으로
        </button>
        <span data-testid="stock-code">{symbol}</span>
        <span data-testid="stock-section">{section ?? "none"}</span>
        <button type="button" onClick={() => onSetSection("flow")}>
          수급 탭
        </button>
        <button type="button" onClick={() => onSelectStockSymbol?.("000660")}>
          하이닉스로 변경
        </button>
      </div>
    );

    const registry = createScreenRegistry({
      "../phone-home/screen.tsx": async () => ({ default: HomeScreen }),
      "../phone-stock/screen.tsx": async () => ({ default: StockScreen }),
      "../phone-find/screen.tsx": findScreen,
    });

    renderWithQuery(
      ["/?screen=chart&code=005930"],
      <>
        <PhoneShell page="workspace" registry={registry} />
        <LocationProbe />
      </>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("stock-code").textContent).toBe("005930");
      expect(screen.getByTestId("stock-section").textContent).toBe("chart");
    });

    fireEvent.click(screen.getByRole("button", { name: "수급 탭" }));
    await waitFor(() => {
      expect(screen.getByTestId("stock-section").textContent).toBe("flow");
    });
    expect(usePhoneShellStore.getState().stockSection).toBe("flow");

    fireEvent.click(screen.getByRole("button", { name: "하이닉스로 변경" }));
    await waitFor(() => {
      expect(screen.getByTestId("stock-code").textContent).toBe("000660");
      expect(screen.getByTestId("stock-section").textContent).toBe("flow");
    });

    expect(screen.getByTestId("phone-tab-bar").closest("[inert]")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "시장으로" }));
    await waitFor(() => expect(screen.getByText("홈 화면")).toBeTruthy());

    tapTab("찾기");
    const lastSeen = () => document.querySelector<HTMLElement>("[data-recent-symbol]")!;
    await waitFor(() => {
      expect(lastSeen().getAttribute("data-recent-symbol")).toBe("000660");
      expect(lastSeen().textContent).toContain("SK하이닉스");
    });
    fireEvent.click(document.querySelector<HTMLElement>("[data-recent-symbol='005930']")!);
    await waitFor(() => {
      expect(screen.getByTestId("stock-code").textContent).toBe("005930");
      expect(screen.getByTestId("stock-section").textContent).toBe("flow");
    });
    expect(screen.getByTestId("probe-url").textContent).toBe("/?screen=stock&code=005930&section=flow");
  });

  it("찾기의 최근 본 종목 줄은 종목 이름·현재가·등락률을 보인다", async () => {
    const registry = createScreenRegistry({ "../phone-find/screen.tsx": findScreen });
    useUiStore.getState().pushRecent("005930");

    renderWithQuery(["/?screen=find"], <PhoneShell page="workspace" registry={registry} />);

    await waitFor(() => {
      const row = document.querySelector("[data-recent-symbol='005930']")!;
      expect(row.textContent).toContain("삼성전자");
      expect(row.textContent).toContain("193,500");
      expect(row.textContent).toContain("2.03%");
    });
    expect(screen.getByRole("combobox", { name: "종목 검색" })).not.toBe(document.activeElement);
    expect(screen.queryByRole("button", { name: "종목 검색" })).toBeNull();
    expect(useSelectionStore.getState().dialog).toBeNull();
  });

  it("화면이 숨겨진 뒤 5초가 지나면 구독이 0이 되고 복귀 시 다시 잇는다", async () => {
    let activeCount = 0;
    let seenResumeCount = 0;

    const HomeScreen = ({ scrollRef }: PhoneScreenProps) => {
      const { resumeCount } = usePhoneLive();
      seenResumeCount = resumeCount;
      const subscribe = useCallback(() => {
        activeCount += 1;
        return () => {
          activeCount -= 1;
        };
      }, []);
      usePhoneSubscription(true, subscribe);
      return (
        <div className="phone-shell-screen">
          <div ref={scrollRef}>홈 가시성</div>
        </div>
      );
    };

    const registry = createScreenRegistry({
      "../phone-home/screen.tsx": async () => ({ default: HomeScreen }),
    });

    renderWithQuery(["/?screen=home"], <PhoneShell page="workspace" registry={registry} />);

    await waitFor(() => expect(screen.getByText("홈 가시성")).toBeTruthy());
    expect(activeCount).toBe(1);

    vi.useFakeTimers();
    act(() => {
      setDocumentVisibility("hidden");
      vi.advanceTimersByTime(PHONE_VISIBILITY_GRACE_MS);
    });
    expect(activeCount).toBe(0);

    act(() => {
      setDocumentVisibility("visible");
    });
    expect(activeCount).toBe(1);
    expect(seenResumeCount).toBe(1);
  });

  it("랜딩 페이지(page=home)에서는 사이트 헤더와 하단 탭 줄을 모두 보이지 않는다", () => {
    const registry = createScreenRegistry({});
    renderWithQuery(["/home"], <PhoneShell page="home" registry={registry} />);
    expect(screen.queryByTestId("phone-site-header")).toBeNull();
    expect(screen.queryByTestId("phone-tab-bar")).toBeNull();
    expect(screen.queryByTestId("phone-view-row")).toBeNull();
  });

  it.each<[string, "board" | "journal", string, boolean]>([
    ["/board", "board", "게시판", true],
    ["/board/post-1", "board", "게시판", false],
    ["/journal", "journal", "매매 복기", true],
    ["/journal/analytics", "journal", "수익 분석", true],
  ])("%s는 틀이 머리를 그리고 검색 단추는 글 읽기에서만 뺀다", (address, page, title, searchShown) => {
    renderWithQuery([address], <PhoneShell page={page} registry={createScreenRegistry({})} />);
    const header = screen.getByTestId("phone-site-header");
    expect(within(header).getByTestId("phone-header-title").textContent).toBe(title);
    expect(within(header).queryByRole("button", { name: "종목 검색" }) !== null).toBe(searchShown);
    expect(currentTab()).toEqual(["내 것"]);
  });

  it("F23: URL ?list= 종목 허브에서 구획 전환 시 list=를 보존하고 다른 종목 URL 복귀 시 이전 stockContext를 비운다", async () => {
    const seen: { readonly list: string | null; readonly previewName: string | undefined }[] = [];
    const stockScreen = (props: PhoneScreenProps) => {
      const search = new URLSearchParams(window.location.search);
      return (
        <div>
          <span data-testid="stock-symbol">{props.symbol}</span>
          <span data-testid="stock-section">{props.section ?? "none"}</span>
          <span data-testid="stock-preview">{props.stockContext?.previewName ?? "none"}</span>
          <button
            type="button"
            onClick={() => {
              seen.push({ list: search.get("list"), previewName: props.stockContext?.previewName });
              props.onSetSection("trades");
            }}
          >
            체결 구획
          </button>
          <button
            type="button"
            onClick={() =>
              props.onOpenStock("000660", {
                context: { previewName: "SK하이닉스" },
              })
            }
          >
            하이닉스 열기
          </button>
          <button type="button" onClick={props.onBack}>
            뒤로
          </button>
        </div>
      );
    };

    const registry = createScreenRegistry({
      "../phone-stock/screen.tsx": async () => ({ default: stockScreen }),
    });

    const LocationProbe = () => {
      const loc = useLocation();
      const nav = useNavigate();
      return (
        <>
          <span data-testid="probe-search">{loc.search}</span>
          <button type="button" onClick={() => nav("/?screen=stock&code=005930")}>
            다른 종목 주소
          </button>
        </>
      );
    };

    renderWithQuery(
      ["/?screen=stock&code=005930&list=005930,000660"],
      <>
        <PhoneShell page="workspace" registry={registry} />
        <LocationProbe />
      </>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("stock-symbol").textContent).toBe("005930");
    });

    fireEvent.click(screen.getByRole("button", { name: "체결 구획" }));
    await waitFor(() => {
      expect(screen.getByTestId("stock-section").textContent).toBe("trades");
    });
    expect(screen.getByTestId("probe-search").textContent).toContain("list=005930%2C000660");
    expect(usePhoneShellStore.getState().stockSection).toBe("book");

    fireEvent.click(screen.getByRole("button", { name: "하이닉스 열기" }));
    await waitFor(() => {
      expect(screen.getByTestId("stock-symbol").textContent).toBe("000660");
      expect(screen.getByTestId("stock-preview").textContent).toBe("SK하이닉스");
    });

    fireEvent.click(screen.getByRole("button", { name: "다른 종목 주소" }));
    await waitFor(() => {
      expect(screen.getByTestId("stock-symbol").textContent).toBe("005930");
      expect(screen.getByTestId("stock-preview").textContent).toBe("none");
    });

    expect(seen).toHaveLength(1);
  });

  it("검색 surface로 종목을 열면 마지막에 보던 종목 탭을 유지한 채 이동한다", async () => {
    const StockScreen = ({ symbol, section }: PhoneScreenProps) => (
      <div>
        <span data-testid="stock-code">{symbol}</span>
        <span data-testid="stock-section">{section ?? "none"}</span>
      </div>
    );

    const registry = createScreenRegistry({
      "../phone-stock/screen.tsx": async () => ({ default: StockScreen }),
    });

    const LocationProbe = () => {
      const loc = useLocation();
      return <span data-testid="probe-url">{`${loc.pathname}${loc.search}`}</span>;
    };

    usePhoneShellStore.setState({ stockSection: "info" });

    renderWithQuery(
      ["/?screen=stock&code=005930&section=info"],
      <>
        <PhoneShell page="workspace" registry={registry} />
        <LocationProbe />
      </>,
    );

    await waitFor(() => expect(screen.getByTestId("stock-code").textContent).toBe("005930"));

    act(() => {
      getPhoneSurface()?.openStock({ code: "000660", name: "SK하이닉스" });
    });
    await waitFor(() => expect(screen.getByTestId("stock-code").textContent).toBe("000660"));
    expect(screen.getByTestId("stock-section").textContent).toBe("info");
    expect(screen.getByTestId("probe-url").textContent).toBe("/?screen=stock&code=000660&section=info");
  });

  it("PhoneHeaderPortal이 활성 화면의 제목·상태·동작을 단일 헤더에 포털하고 비활성 시 기본 제목으로 복원한다", async () => {
    const WatchScreen = ({ active }: PhoneScreenProps) => (
      <div>
        <PhoneHeaderPortal
          owner="watch"
          active={active}
          titleSlot={<button type="button" data-testid="watch-list-picker">내 관심 목록 ▾</button>}
          statusSlot={<span data-testid="watch-status-dot">연결됨</span>}
          actions={<button type="button" data-testid="watch-add-btn">종목 추가</button>}
        />
        <div>관심 화면</div>
      </div>
    );
    const RankScreen = ({ active }: PhoneScreenProps) => (
      <div>
        <PhoneHeaderPortal
          owner="rank"
          active={active}
          titleSlot={<button type="button" data-testid="rank-tab-picker">거래대금 ▾</button>}
        />
        <div>순위 화면</div>
      </div>
    );
    const MeScreen = () => <div>계정 화면</div>;

    const registry = createScreenRegistry({
      "../phone-watch/screen.tsx": async () => ({ default: WatchScreen }),
      "../phone-rank/screen.tsx": async () => ({ default: RankScreen }),
      "../phone-me/screen.tsx": async () => ({ default: MeScreen }),
    });

    renderWithQuery(["/?screen=watch"], <PhoneShell page="workspace" registry={registry} />);

    await waitFor(() => expect(screen.getByText("관심 화면")).toBeTruthy());
    const header = screen.getByTestId("phone-site-header");
    expect(within(header).getByTestId("watch-list-picker")).toBeTruthy();
    expect(within(header).getByTestId("watch-status-dot")).toBeTruthy();
    expect(within(header).getByTestId("watch-add-btn")).toBeTruthy();
    expect(within(header).queryByTestId("phone-header-title")).toBeNull();

    tapTab("순위");
    await waitFor(() => expect(screen.getByText("순위 화면")).toBeTruthy());
    expect(within(header).queryByTestId("watch-list-picker")).toBeNull();
    expect(within(header).queryByTestId("watch-add-btn")).toBeNull();
    expect(within(header).getByTestId("rank-tab-picker")).toBeTruthy();
    expect(within(header).queryByTestId("phone-header-title")).toBeNull();

    tapTab("내 것");
    await waitFor(() => expect(screen.getByText("계정 화면")).toBeTruthy());
    expect(within(header).queryByTestId("rank-tab-picker")).toBeNull();
    expect(within(header).getByTestId("phone-header-title").textContent).toBe("내 것");
  });

  it("관심종목 편집 탭은 다른 화면으로 떠나거나 조건검색을 열면 목록 탭으로 돌아간다", async () => {
    const WatchScreen = () => <div>관심 본문</div>;
    const RankScreen = () => <div>순위 본문</div>;

    const registry = createScreenRegistry({
      "../phone-watch/screen.tsx": async () => ({ default: WatchScreen }),
      "../phone-rank/screen.tsx": async () => ({ default: RankScreen }),
    });

    renderWithQuery(
      ["/?screen=watch"],
      <>
        <PhoneShell page="workspace" registry={registry} />
        <LocationProbe />
      </>,
    );

    await waitFor(() => expect(screen.getByText("관심 본문")).toBeTruthy());
    act(() => {
      usePhoneShellStore.getState().setWatchTab("edit");
    });
    expect(usePhoneShellStore.getState().watchTab).toBe("edit");

    act(() => {
      getPhoneSurface()?.openScreener();
    });
    await waitFor(() => expect(usePhoneShellStore.getState().watchTab).toBe("list"));
    expect(screen.getByTestId("probe-url").textContent).toBe("/?screen=find&section=screener");
    expect(screen.getByTestId("phone-header-title").textContent).toBe("찾기");
    expect(currentTab()).toEqual(["찾기"]);

    tapTab("순위");
    await waitFor(() => expect(screen.getByText("순위 본문")).toBeTruthy());
    expect(screen.getByTestId("probe-url").textContent).toBe("/?screen=rank&section=tradeAmount");
  });
  it("로그인 상태가 늦게 정해지면 그동안 바탕은 시장 오늘이고 정해진 뒤에는 마지막 화면이다", async () => {
    const HomeScreen = ({ scrollRef }: PhoneScreenProps) => <div ref={scrollRef}>홈 화면</div>;
    const StockScreen = () => <div>종목</div>;
    const registry = createScreenRegistry({
      "../phone-home/screen.tsx": async () => ({ default: HomeScreen }),
      "../phone-stock/screen.tsx": async () => ({ default: StockScreen }),
    });
    useServerModeStore.setState({ kind: "public", marketClosedToday: null });
    usePhoneShellStore.setState({ lastPlaceHref: "/requests" });

    const { container } = renderWithQuery(["/?screen=stock&code=005930"], <PhoneShell page="workspace" registry={registry} />);
    await waitFor(() => expect(container.querySelector("[data-phone-pane='home']")).not.toBeNull());
    expect(container.querySelector("[data-phone-pane='page-requests']")).toBeNull();

    act(() => {
      useAccountStore.setState({
        status: {
          state: "signed_in",
          accountId: "acc-1",
          provider: "naver",
          signedInAt: 1_794_186_000,
          sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
        },
      });
    });
    expect(container.querySelector("[data-phone-pane='page-requests']")).not.toBeNull();
  });

});
