// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { type ReactNode, useCallback } from "react";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useServerModeStore } from "../../api/serverMode";
import { applyTheme } from "../../persist/theme";
import { useSessionCapabilitiesStore } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import { useSelectionStore } from "../../stores/selection";
import { stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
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
    screenerOpen: false,
  });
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

describe("PhoneShell 사이트 헤더 · 아래쪽 메뉴 판 · 구독 수 상한", () => {
  it("단일 행 헤더와 묶음 메뉴 판으로 화면을 전환하고 숨긴 화면의 구독을 0으로 끊는다", async () => {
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
    });

    const { container } = renderWithQuery(["/"], <PhoneShell page="workspace" registry={registry} />);

    await waitFor(() => expect(screen.getByText("홈 본문")).toBeTruthy());
    expect(screen.queryByRole("navigation", { name: "휴대폰 탭" })).toBeNull();
    expect(screen.getByTestId("phone-site-header")).toBeTruthy();
    expect(screen.getByTestId("phone-brand-home")).toBeTruthy();
    expect(screen.queryByTestId("phone-header-avatar")).toBeNull();
    expect(activeSubs).toEqual({ home: 1, watch: 0 });

    fireEvent.click(screen.getByTestId("phone-menu-button"));
    const sheet = screen.getByTestId("phone-menu-sheet");
    expect(sheet.getAttribute("role")).toBe("dialog");
    expect(within(sheet).getByText("내 화면")).toBeTruthy();
    expect(within(sheet).getAllByText("시장")).toHaveLength(2);
    expect(within(sheet).getByText("그 밖")).toBeTruthy();
    expect(within(sheet).getByTestId("phone-menu-last-stock")).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "시장" }).getAttribute("data-current")).toBe("true");
    expect(within(sheet).getByRole("button", { name: "관심종목" })).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "매매 복기" })).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "시장 종합" })).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "히트맵" })).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "순위" })).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "시장 수급" })).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "ETF" })).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "스크리너" })).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "커뮤니티" })).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "백테스트" })).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "계정 · 설정" })).toBeTruthy();
    expect(within(sheet).queryByRole("button", { name: "운영" })).toBeNull();

    await waitFor(() => {
      expect(within(sheet).getByTestId("phone-menu-last-stock").textContent).toContain("삼성전자");
      expect(within(sheet).getByTestId("phone-menu-last-stock").textContent).toContain("193,500 ▼ 2.03%");
    });

    fireEvent.click(within(sheet).getByRole("button", { name: "관심종목" }));
    await waitFor(() => expect(screen.getByText("관심 본문")).toBeTruthy());
    expect(screen.getByTestId("phone-header-title").textContent).toBe("관심종목");
    expect(screen.queryByTestId("phone-brand-home")).toBeNull();
    expect(activeSubs).toEqual({ home: 0, watch: 1 });
    expect(container.querySelector("[data-phone-pane='home']")?.hasAttribute("hidden")).toBe(true);

    fireEvent.click(screen.getByTestId("phone-menu-button"));
    const reopened = screen.getByTestId("phone-menu-sheet");
    const activeWatchTile = within(reopened).getByRole("button", { name: "관심종목" });
    expect(activeWatchTile.getAttribute("aria-current")).toBe("page");
    expect(activeWatchTile.getAttribute("data-current")).toBe("true");

    fireEvent.click(within(reopened).getByRole("button", { name: "계정 · 설정" }));
    await waitFor(() => expect(screen.getByText("준비 중입니다")).toBeTruthy());
    expect(screen.getByTestId("phone-header-title").textContent).toBe("계정 · 설정");
    expect(activeSubs).toEqual({ home: 0, watch: 0 });

    fireEvent.click(screen.getByTestId("phone-menu-button"));
    fireEvent.click(within(screen.getByTestId("phone-menu-sheet")).getByRole("button", { name: "시장" }));
    await waitFor(() => expect(activeSubs).toEqual({ home: 1, watch: 0 }));

    expect(subEvents).toEqual(["sub:home", "unsub:home", "sub:watch", "unsub:watch", "sub:home"]);
  });

  it("공개 모드에서 운영자에게만 운영 메뉴를 보이고 다크 테마 스위치가 테마를 전환한다", async () => {
    const HomeScreen = ({ scrollRef }: PhoneScreenProps) => <div ref={scrollRef}>홈</div>;
    const registry = createScreenRegistry({
      "../phone-home/screen.tsx": async () => ({ default: HomeScreen }),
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

    renderWithQuery(["/?screen=home"], <PhoneShell page="workspace" registry={registry} />);

    await waitFor(() => expect(screen.getByText("홈")).toBeTruthy());

    fireEvent.click(screen.getByTestId("phone-menu-button"));
    let sheet = screen.getByTestId("phone-menu-sheet");
    expect(within(sheet).getByRole("button", { name: "요청사항" })).toBeTruthy();
    expect(within(sheet).queryByRole("button", { name: "운영" })).toBeNull();

    const themeSwitch = within(sheet).getByRole("switch", { name: "다크 테마" });
    expect(themeSwitch.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(themeSwitch);
    expect(themeSwitch.getAttribute("aria-checked")).toBe("false");
    expect(document.documentElement.dataset.theme).toBe("light");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("phone-menu-sheet")).toBeNull();

    act(() => {
      useSessionCapabilitiesStore.setState({ catalogEditor: true, roles: ["operator"], accountId: "acc-1" });
    });

    fireEvent.click(screen.getByTestId("phone-menu-button"));
    sheet = screen.getByTestId("phone-menu-sheet");
    expect(within(sheet).getByRole("button", { name: "운영" })).toBeTruthy();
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

  it("마지막에 보던 종목 탭을 기억하고 메뉴의 종목 띠로 돌아올 때 복원하며 옛 ?screen=chart 주소는 차트 탭을 연다", async () => {
    const HomeScreen = ({ scrollRef }: PhoneScreenProps) => <div ref={scrollRef}>홈 화면</div>;
    const StockScreen = ({ symbol, section, onSetSection, onSelectStockSymbol, onOpenMenu }: PhoneScreenProps) => (
      <div>
        <button type="button" data-testid="phone-menu-button" onClick={onOpenMenu}>
          메뉴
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
    });

    const LocationProbe = () => {
      const loc = useLocation();
      return <span data-testid="probe-url">{`${loc.pathname}${loc.search}`}</span>;
    };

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

    fireEvent.click(screen.getByTestId("phone-menu-button"));
    const menuOnStock = screen.getByTestId("phone-menu-sheet");
    expect(within(menuOnStock).getByTestId("phone-menu-last-stock").getAttribute("data-current")).toBe("true");
    fireEvent.click(within(menuOnStock).getByRole("button", { name: "시장" }));
    await waitFor(() => expect(screen.getByText("홈 화면")).toBeTruthy());

    fireEvent.click(screen.getByTestId("phone-menu-button"));
    fireEvent.click(within(screen.getByTestId("phone-menu-sheet")).getByTestId("phone-menu-last-stock"));
    await waitFor(() => {
      expect(screen.getByTestId("stock-code").textContent).toBe("000660");
      expect(screen.getByTestId("stock-section").textContent).toBe("flow");
    });
    expect(screen.getByTestId("probe-url").textContent).toBe("/?screen=stock&code=000660&section=flow");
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
    expect(screen.queryByRole("navigation", { name: "휴대폰 탭" })).toBeNull();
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
          <button type="button" onClick={() => nav(-1)}>
            히스토리 뒤로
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

    fireEvent.click(screen.getByRole("button", { name: "히스토리 뒤로" }));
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

  it("메뉴 판이 열리면 배경 헤더와 본문이 inert가 되고 스크림 클릭·Escape 시 원래 버튼으로 초점을 되돌린다", async () => {
    const HomeScreen = ({ scrollRef }: PhoneScreenProps) => <div ref={scrollRef}>홈</div>;
    const registry = createScreenRegistry({
      "../phone-home/screen.tsx": async () => ({ default: HomeScreen }),
    });

    const view = renderWithQuery(["/?screen=home"], <PhoneShell page="workspace" registry={registry} />);

    await waitFor(() => expect(screen.getByText("홈")).toBeTruthy());
    const headerMenuBtn = screen.getByTestId("phone-menu-button");
    const headerEl = screen.getByTestId("phone-site-header");
    const bodyEl = view.container.querySelector<HTMLElement>(".phone-shell-body")!;

    headerMenuBtn.focus();
    fireEvent.click(headerMenuBtn);
    expect(headerEl.hasAttribute("inert")).toBe(true);
    expect(bodyEl.hasAttribute("inert")).toBe(true);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(headerEl.hasAttribute("inert")).toBe(false);
    expect(bodyEl.hasAttribute("inert")).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(headerMenuBtn));

    fireEvent.click(headerMenuBtn);
    const scrim = view.container.querySelector<HTMLElement>(".phone-menu-scrim")!;
    fireEvent.click(scrim);
    expect(screen.queryByTestId("phone-menu-sheet")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(headerMenuBtn));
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

    fireEvent.click(screen.getByTestId("phone-menu-button"));
    fireEvent.click(within(screen.getByTestId("phone-menu-sheet")).getByRole("button", { name: "순위" }));
    await waitFor(() => expect(screen.getByText("순위 화면")).toBeTruthy());
    expect(within(header).queryByTestId("watch-list-picker")).toBeNull();
    expect(within(header).queryByTestId("watch-add-btn")).toBeNull();
    expect(within(header).getByTestId("rank-tab-picker")).toBeTruthy();
    expect(within(header).queryByTestId("phone-header-title")).toBeNull();

    fireEvent.click(screen.getByTestId("phone-menu-button"));
    fireEvent.click(within(screen.getByTestId("phone-menu-sheet")).getByRole("button", { name: "계정 · 설정" }));
    await waitFor(() => expect(screen.getByText("계정 화면")).toBeTruthy());
    expect(within(header).queryByTestId("rank-tab-picker")).toBeNull();
    expect(within(header).getByTestId("phone-header-title").textContent).toBe("계정 · 설정");
  });

  it("관심종목 편집 탭은 다른 화면으로 떠나거나 스크리너를 열면 목록 탭으로 돌아간다", async () => {
    const WatchScreen = () => <div>관심 본문</div>;
    const RankScreen = () => <div>순위 본문</div>;

    const registry = createScreenRegistry({
      "../phone-watch/screen.tsx": async () => ({ default: WatchScreen }),
      "../phone-rank/screen.tsx": async () => ({ default: RankScreen }),
    });

    const LocationProbe = () => {
      const loc = useLocation();
      return <span data-testid="probe-url">{`${loc.pathname}${loc.search}`}</span>;
    };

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

    fireEvent.click(screen.getByTestId("phone-menu-button"));
    fireEvent.click(within(screen.getByTestId("phone-menu-sheet")).getByRole("button", { name: "스크리너" }));
    await waitFor(() => {
      expect(usePhoneShellStore.getState().screenerOpen).toBe(true);
      expect(usePhoneShellStore.getState().watchTab).toBe("list");
    });
    expect(screen.getByTestId("probe-url").textContent).toBe("/?screen=watch");
    expect(screen.getByTestId("phone-header-title").textContent).toBe("스크리너");

    fireEvent.click(screen.getByTestId("phone-menu-button"));
    fireEvent.click(within(screen.getByTestId("phone-menu-sheet")).getByRole("button", { name: "순위" }));
    await waitFor(() => expect(screen.getByText("순위 본문")).toBeTruthy());
    expect(usePhoneShellStore.getState().screenerOpen).toBe(false);
    expect(screen.getByTestId("probe-url").textContent).toBe("/?screen=rank");
  });
});
