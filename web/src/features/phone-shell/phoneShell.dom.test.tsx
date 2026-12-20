// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useCallback, useEffect } from "react";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useServerModeStore } from "../../api/serverMode";
import { applyTheme } from "../../persist/theme";
import { useSessionCapabilitiesStore } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import { useSelectionStore } from "../../stores/selection";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { getPhoneSurface } from "../surface/surfacePort";
import {
  createScreenRegistry,
  PHONE_VISIBILITY_GRACE_MS,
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

beforeEach(() => {
  originalVisibilityState = Object.getOwnPropertyDescriptor(document, "visibilityState");
  installDomShims();
  setDocumentVisibility("visible");
  applyTheme({ mode: "dark" });
  useServerModeStore.setState({ kind: "local", marketClosedToday: null });
  useAccountStore.setState({ status: null, pushes: 0, loginFailure: null });
  useSessionCapabilitiesStore.setState({ catalogEditor: false, roles: [], accountId: null });
  useSelectionStore.setState({ dialog: null });
  usePhoneShellStore.setState({ symbol: "005930", lastScreen: "home", screenerOpen: false });
});

resetDomAfterEach();

afterEach(() => {
  if (originalVisibilityState) {
    Object.defineProperty(document, "visibilityState", originalVisibilityState);
  } else {
    delete (document as { visibilityState?: unknown }).visibilityState;
  }
  vi.useRealTimers();
});

describe("PhoneShell 사이트 헤더 · 메뉴 시트 · 구독 수 상한", () => {
  it("하단 탭 줄 없이 사이트 헤더와 메뉴로 화면을 전환하고 숨긴 화면의 구독을 0으로 끊는다", async () => {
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

    const { container } = render(
      <MemoryRouter initialEntries={["/"]}>
        <PhoneShell page="workspace" registry={registry} />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByText("홈 본문")).toBeTruthy());
    expect(screen.queryByRole("navigation", { name: "휴대폰 탭" })).toBeNull();
    expect(screen.getByTestId("phone-site-header")).toBeTruthy();
    expect(activeSubs).toEqual({ home: 1, watch: 0 });

    fireEvent.click(screen.getByTestId("phone-menu-button"));
    const sheet = screen.getByTestId("phone-menu-sheet");
    expect(sheet.getAttribute("role")).toBe("dialog");
    expect(within(sheet).getByRole("button", { name: "차트" })).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "관심종목" })).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "시장 종합" })).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "히트맵" })).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "ETF" })).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "커뮤니티" })).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "스크리너" })).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "수급" })).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "매매 복기" })).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "백테스트" })).toBeTruthy();
    expect(within(sheet).queryByRole("button", { name: "운영" })).toBeNull();

    fireEvent.click(within(sheet).getByRole("button", { name: "관심종목" }));
    await waitFor(() => expect(screen.getByText("관심 본문")).toBeTruthy());
    expect(activeSubs).toEqual({ home: 0, watch: 1 });
    expect(container.querySelector("[data-phone-pane='home']")?.hasAttribute("hidden")).toBe(true);

    fireEvent.click(screen.getByTestId("phone-menu-button"));
    const reopened = screen.getByTestId("phone-menu-sheet");
    const activeWatchRow = within(reopened).getByRole("button", { name: "관심종목" });
    expect(activeWatchRow.getAttribute("aria-current")).toBe("page");
    expect(activeWatchRow.getAttribute("data-current")).toBe("true");

    fireEvent.click(within(reopened).getByRole("button", { name: "계정 · 설정" }));
    await waitFor(() => expect(screen.getByText("준비 중입니다")).toBeTruthy());
    expect(activeSubs).toEqual({ home: 0, watch: 0 });

    fireEvent.click(screen.getByTestId("phone-brand-home"));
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

    render(
      <MemoryRouter initialEntries={["/?screen=home"]}>
        <PhoneShell page="workspace" registry={registry} />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByText("홈")).toBeTruthy());

    fireEvent.click(screen.getByTestId("phone-menu-button"));
    let sheet = screen.getByTestId("phone-menu-sheet");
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

  it("사이트 헤더의 검색과 아바타 버튼이 검색 대화상자와 계정 화면을 연다", async () => {
    const HomeScreen = ({ scrollRef }: PhoneScreenProps) => <div ref={scrollRef}>홈 화면</div>;
    const MeScreen = ({ scrollRef }: PhoneScreenProps) => <div ref={scrollRef}>내 것 화면</div>;
    const registry = createScreenRegistry({
      "../phone-home/screen.tsx": async () => ({ default: HomeScreen }),
      "../phone-me/screen.tsx": async () => ({ default: MeScreen }),
    });

    render(
      <MemoryRouter initialEntries={["/?screen=home"]}>
        <PhoneShell page="workspace" registry={registry} />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByText("홈 화면")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "종목 검색" }));
    expect(useSelectionStore.getState().dialog).toEqual({ kind: "search", purpose: "open" });

    fireEvent.click(screen.getByTestId("phone-header-avatar"));
    await waitFor(() => expect(screen.getByText("내 것 화면")).toBeTruthy());
  });

  it("종목 페이지에서 전체 차트로 오갈 때 차트 화면을 언마운트하지 않고 사이트 헤더만 숨긴다", async () => {
    let mountCount = 0;

    const StockScreen = ({ mode, symbol, onOpenChart, onCloseChart }: PhoneScreenProps) => {
      useEffect(() => {
        mountCount += 1;
      }, []);
      return (
        <div>
          <span data-testid="stock-mode">{mode}</span>
          <span data-testid="stock-code">{symbol}</span>
          <button type="button" onClick={() => onOpenChart(symbol)}>
            전체 차트 열기
          </button>
          <button type="button" onClick={onCloseChart}>
            전체 차트 닫기
          </button>
        </div>
      );
    };

    const registry = createScreenRegistry({
      "../phone-stock/screen.tsx": async () => ({ default: StockScreen }),
    });

    render(
      <MemoryRouter initialEntries={["/?screen=stock&code=005930"]}>
        <PhoneShell page="workspace" registry={registry} />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByTestId("stock-mode").textContent).toBe("page"));
    expect(screen.getByTestId("phone-site-header")).toBeTruthy();
    expect(mountCount).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: "전체 차트 열기" }));
    await waitFor(() => expect(screen.getByTestId("stock-mode").textContent).toBe("chart"));
    expect(screen.queryByTestId("phone-site-header")).toBeNull();
    expect(mountCount).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: "전체 차트 닫기" }));
    await waitFor(() => expect(screen.getByTestId("stock-mode").textContent).toBe("page"));
    expect(screen.getByTestId("phone-site-header")).toBeTruthy();
    expect(mountCount).toBe(1);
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

    render(
      <MemoryRouter initialEntries={["/?screen=home"]}>
        <PhoneShell page="workspace" registry={registry} />
      </MemoryRouter>,
    );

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
    render(
      <MemoryRouter initialEntries={["/home"]}>
        <PhoneShell page="home" registry={registry} />
      </MemoryRouter>,
    );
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

    render(
      <MemoryRouter initialEntries={["/?screen=stock&code=005930&list=005930,000660"]}>
        <PhoneShell page="workspace" registry={registry} />
        <LocationProbe />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("stock-symbol").textContent).toBe("005930");
    });

    fireEvent.click(screen.getByRole("button", { name: "체결 구획" }));
    await waitFor(() => {
      expect(screen.getByTestId("stock-section").textContent).toBe("trades");
    });
    expect(screen.getByTestId("probe-search").textContent).toContain("list=005930%2C000660");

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

  it("전체 차트에서 검색으로 종목을 바꾼 뒤 닫으면 새 종목 페이지로 이동한다", async () => {
    const StockScreen = ({ mode, symbol, onOpenChart, onCloseChart }: PhoneScreenProps) => (
      <div>
        <span data-testid="stock-mode">{mode}</span>
        <span data-testid="stock-code">{symbol}</span>
        <button type="button" onClick={() => onOpenChart(symbol)}>
          전체 차트 열기
        </button>
        <button type="button" onClick={onCloseChart}>
          전체 차트 닫기
        </button>
      </div>
    );

    const registry = createScreenRegistry({
      "../phone-stock/screen.tsx": async () => ({ default: StockScreen }),
    });

    const LocationProbe = () => {
      const loc = useLocation();
      return <span data-testid="probe-url">{`${loc.pathname}${loc.search}`}</span>;
    };

    render(
      <MemoryRouter initialEntries={["/?screen=stock&code=005930&list=005930,035420"]}>
        <PhoneShell page="workspace" registry={registry} />
        <LocationProbe />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByTestId("stock-mode").textContent).toBe("page"));

    fireEvent.click(screen.getByRole("button", { name: "전체 차트 열기" }));
    await waitFor(() => expect(screen.getByTestId("stock-mode").textContent).toBe("chart"));
    expect(screen.getByTestId("stock-code").textContent).toBe("005930");

    act(() => {
      getPhoneSurface()?.openStock({ code: "000660", name: "SK하이닉스" });
    });
    await waitFor(() => expect(screen.getByTestId("stock-code").textContent).toBe("000660"));
    expect(screen.getByTestId("stock-mode").textContent).toBe("chart");
    expect(screen.getByTestId("probe-url").textContent).toBe("/?screen=chart&code=000660");

    fireEvent.click(screen.getByRole("button", { name: "전체 차트 닫기" }));
    await waitFor(() => expect(screen.getByTestId("stock-mode").textContent).toBe("page"));
    expect(screen.getByTestId("stock-code").textContent).toBe("000660");
    expect(screen.getByTestId("probe-url").textContent).toBe("/?screen=stock&code=000660");
  });

  it("메뉴 시트가 열리면 배경 헤더와 본문이 inert가 되고 닫을 때 원래 연 버튼으로 초점을 되돌린다", async () => {
    const HomeScreen = ({ scrollRef }: PhoneScreenProps) => <div ref={scrollRef}>홈</div>;
    const StockScreen = ({ onOpenMenu }: PhoneScreenProps) => (
      <button type="button" data-testid="full-chart-menu-trigger" onClick={onOpenMenu}>
        차트 메뉴
      </button>
    );
    const registry = createScreenRegistry({
      "../phone-home/screen.tsx": async () => ({ default: HomeScreen }),
      "../phone-stock/screen.tsx": async () => ({ default: StockScreen }),
    });

    const homeView = render(
      <MemoryRouter initialEntries={["/?screen=home"]}>
        <PhoneShell page="workspace" registry={registry} />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByText("홈")).toBeTruthy());
    const headerMenuBtn = screen.getByTestId("phone-menu-button");
    const headerEl = screen.getByTestId("phone-site-header");
    const bodyEl = homeView.container.querySelector<HTMLElement>(".phone-shell-body")!;

    headerMenuBtn.focus();
    fireEvent.click(headerMenuBtn);
    expect(headerEl.hasAttribute("inert")).toBe(true);
    expect(bodyEl.hasAttribute("inert")).toBe(true);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(headerEl.hasAttribute("inert")).toBe(false);
    expect(bodyEl.hasAttribute("inert")).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(headerMenuBtn));
    homeView.unmount();

    const chartView = render(
      <MemoryRouter initialEntries={["/?screen=chart&code=005930"]}>
        <PhoneShell page="workspace" registry={registry} />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByTestId("full-chart-menu-trigger")).toBeTruthy());
    const chartMenuBtn = screen.getByTestId("full-chart-menu-trigger");
    const chartBodyEl = chartView.container.querySelector<HTMLElement>(".phone-shell-body")!;

    chartMenuBtn.focus();
    fireEvent.click(chartMenuBtn);
    expect(chartBodyEl.hasAttribute("inert")).toBe(true);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(chartBodyEl.hasAttribute("inert")).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(chartMenuBtn));
  });
});
