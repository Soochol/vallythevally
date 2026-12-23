// @vitest-environment happy-dom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, test, vi } from "vitest";
import heatmapPageCss from "./heatmapPage.css?raw";
import tokensCss from "../../styles/tokens.css?raw";
import type { HeatmapSection } from "./HeatmapPage";
import { HeatmapPage } from "./HeatmapPage";
import { HeatmapList } from "./HeatmapList";
import { ThemeBrowser } from "./ThemeBrowser";
import { PhoneHeatmapView } from "./PhoneHeatmapView";
import { DEFAULT_SETTINGS, type HeatmapSettings } from "./settings";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { stubFetch } from "../../test/domHarness";
import { DESKTOP_QUERY, PHONE_QUERY, TOUCH_QUERY } from "../../lib/media";
import { PhoneShellChromeProvider } from "../phone-shell/phoneChromeContext";
import { usePhoneShellStore } from "../phone-shell/phoneState";
import { useServerClock } from "../../api/serverClock";
import { useServerModeStore } from "../../api/serverMode";
import type { AutoUpdateController } from "./useHeatmapAutoUpdate";
import type { InlineEditActions } from "./useHeatmapInlineEdit";

function stubMedia(matches: (query: string) => boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: matches(query),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
}

const SECTIONS: readonly HeatmapSection[] = [
  {
    key: "semi",
    title: "반도체",
    symbols: ["005930"],
    theme: {
      id: "semi",
      name: "반도체",
      members: [{ symbol: "005930", name: "삼성전자", price: 70000, changeRate: 1.5, tradedMillionWon: 50000 }],
      missing: [],
      summary: { weightedRate: 1.5, tradedMillionWon: 50000, rising: 1, falling: 0, flat: 0, leader: "005930" },
    },
  },
];

function makeEdit(overrides: Partial<InlineEditActions> = {}): InlineEditActions {
  return {
    saveState: "idle",
    justCreatedId: null,
    clearJustCreated: () => {},
    create: () => ({ ok: true, id: "new" }),
    rename: () => ({ ok: true }),
    removeTheme: () => {},
    reorderTheme: () => {},
    addSymbol: () => {},
    removeSymbol: () => {},
    reorderSymbol: () => {},
    transferStock: () => {},
    importFromWatchlist: () => [],
    importFromCatalog: () => ({ mode: "add-new", added: [], updated: [], skipped: [], overThemeLimit: [] }),
    ...overrides,
  };
}

const IDLE_AUTO_UPDATE: AutoUpdateController = {
  visible: true,
  enabled: false,
  busy: false,
  statusLabel: "최신",
  checkFailed: false,
  panel: { kind: "closed" },
  mobileToast: null,
  unresolvedCodes: [],
  onToggle: () => {},
  onOpenStatus: () => {},
  onClosePanel: () => {},
  onTakeAndEnable: () => {},
  onEnableLater: () => {},
  onUndo: () => {},
  onRedo: () => {},
  onRetry: () => {},
  onOpenMobileToast: () => {},
};

beforeEach(() => {
  installDomShims();
  usePhoneShellStore.setState({ heatmapTab: "board" });
});

resetDomAfterEach();

describe("ThemeBrowser F9 태블릿 터치 메뉴 & F14 스택 순서", () => {
  test("F9: 태블릿 터치 환경(desktop=true, hover:none/pointer:coarse)에서도 행 메뉴 버튼이 노출되고 종목 빼기가 동작한다", () => {
    stubMedia((q) => q === DESKTOP_QUERY || q === TOUCH_QUERY);
    const removeSymbol = vi.fn();
    const client = new QueryClient();
    render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <ThemeBrowser
            orderSettled
            onChange={() => {}}
            sections={SECTIONS}
            settings={DEFAULT_SETTINGS}
            names={new Map([["005930", "삼성전자"]])}
            themes={[{ id: "semi", name: "반도체", symbols: ["005930"] }]}
            query=""
            onZoom={() => {}}
            edit={makeEdit({ removeSymbol })}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    const moreBtn = screen.getByRole("button", { name: "삼성전자 메뉴" });
    fireEvent.click(moreBtn);
    const removeItem = screen.getByRole("menuitem", { name: /빼기/ });
    fireEvent.click(removeItem);
    expect(removeSymbol).toHaveBeenCalledWith("semi", "005930", "삼성전자");
    client.clear();
  });

  test("F14: heatmapPage.css에서 .hm-list-add-drop z-index는 .hm-sticky-head(--z-chrome=20)보다 낮다", () => {
    const chromeMatch = /--z-chrome:\s*(\d+)/.exec(tokensCss);
    const dropMatch = /\.hm-list-add-drop\s*\{[^}]*z-index:\s*var\(--([\w-]+)\)/.exec(heatmapPageCss);
    expect(chromeMatch).not.toBeNull();
    expect(dropMatch).not.toBeNull();
    const dropLevel = new RegExp(`--${dropMatch![1]}:\\s*(\\d+)`).exec(tokensCss);
    expect(dropLevel).not.toBeNull();
    expect(Number(dropLevel![1])).toBeLessThan(Number(chromeMatch![1]));
    expect(heatmapPageCss).toContain(".hm-sticky-head { position: sticky; top: 0; z-index: var(--z-chrome);");
  });
});

describe("휴대폰 히트맵 목록 & PhoneHeatmapView", () => {
  test("휴대폰 HeatmapList는 PhoneStockRow(.phone-stock-row)와 형제 메뉴 버튼을 중첩 없이 렌더링한다", () => {
    stubMedia((q) => q === PHONE_QUERY || q === TOUCH_QUERY);
    const removeSymbol = vi.fn();
    const client = new QueryClient();
    const { container } = render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <HeatmapList
            sections={SECTIONS}
            settings={DEFAULT_SETTINGS}
            names={new Map([["005930", "삼성전자"]])}
            themes={[{ id: "semi", name: "반도체", symbols: ["005930"] }]}
            query=""
            onZoom={() => {}}
            edit={makeEdit({ removeSymbol })}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    const stockRow = container.querySelector(".phone-stock-row");
    expect(stockRow).not.toBeNull();
    expect(stockRow?.textContent).toContain("삼성전자");
    expect(stockRow?.querySelector("button")).toBeNull();

    const moreBtn = screen.getByRole("button", { name: "삼성전자 메뉴" });
    expect(stockRow?.contains(moreBtn)).toBe(false);
    fireEvent.click(moreBtn);
    fireEvent.click(screen.getByRole("menuitem", { name: /빼기/ }));
    expect(removeSymbol).toHaveBeenCalledWith("semi", "005930", "삼성전자");

    expect(screen.getByRole("button", { name: "반도체 메뉴" })).toBeTruthy();
    client.clear();
  });

  test("PhoneHeatmapView는 하단 2탭(지도·목록), 상단 보기 세그먼트 없음, ⋯ 시트 설정을 제공한다", () => {
    stubMedia((q) => q === PHONE_QUERY || q === TOUCH_QUERY);
    const receivedAt = Date.UTC(2026, 10, 9, 1, 0, 0) / 1000;
    const nowMs = (receivedAt + 30 * 60) * 1000;
    vi.spyOn(Date, "now").mockReturnValue(nowMs);
    useServerClock.setState({ serverTimeOrigin: null });
    useServerModeStore.setState({ kind: "local", marketClosedToday: false });

    const onSelectView = vi.fn();
    const onChangeSettings = vi.fn();
    const onQueryChange = vi.fn();
    const scopeRef = { current: null };
    const menuButtonRef = { current: null };
    const settings: HeatmapSettings = { ...DEFAULT_SETTINGS, view: "board", map: "themes" };
    const client = new QueryClient();

    render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <PhoneShellChromeProvider
            value={{
              menuOpen: false,
              menuButtonRef,
              onOpenMenu: () => {},
              onOpenSearch: () => {},
              onOpenHome: () => {},
            }}
          >
            <PhoneHeatmapView
              scopeRef={scopeRef}
              activeView="board"
              onSelectView={onSelectView}
              settings={settings}
              onChangeSettings={onChangeSettings}
              settled
              failed={false}
              cause=""
              publicMode={false}
              onRetry={() => {}}
              sections={SECTIONS}
              zoomedSection={null}
              choices={[{ id: "semi", name: "반도체", symbols: ["005930"] }]}
              names={new Map([["005930", "삼성전자"]])}
              tradedState="known"
              query=""
              searchMatchCount={null}
              onQueryChange={onQueryChange}
              latest={receivedAt}
              edit={makeEdit()}
              onZoom={() => {}}
              onExitZoom={() => {}}
              onSelectZoomTheme={() => {}}
              catalogUpdated={false}
              catalogEditor={false}
              autoUpdate={IDLE_AUTO_UPDATE}
              onImportWatchlist={() => []}
            />
          </PhoneShellChromeProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    );

    expect(screen.getByTestId("phone-heatmap-screen").getAttribute("data-heatmap-view")).toBe("board");
    expect(screen.queryByRole("tablist", { name: "보기" })).toBeNull();
    expect(screen.queryByTestId("phone-heatmap-search-bar")).toBeNull();

    const bottomBar = screen.getByRole("tablist", { name: "히트맵 하단 메뉴" });
    const tabs = within(bottomBar).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["지도", "목록"]);
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
    fireEvent.click(tabs[1]!);
    expect(onSelectView).toHaveBeenCalledWith("list");

    const status = screen.getByTestId("phone-heatmap-status");
    expect(status.textContent).toBe("10:00 · 30분 전");

    fireEvent.click(screen.getByTestId("phone-heatmap-more"));
    const sheet = screen.getByTestId("phone-heatmap-settings-sheet");
    expect(within(sheet).getByRole("group", { name: "칸 크기" })).toBeTruthy();
    expect(within(sheet).getByRole("group", { name: "배치" })).toBeTruthy();
    expect(within(sheet).getByRole("group", { name: "색 범위" })).toBeTruthy();
    expect(within(sheet).getByRole("group", { name: "테마 순서" })).toBeTruthy();
    expect(within(sheet).getByRole("group", { name: "종목 정렬" })).toBeTruthy();
    expect(within(sheet).getByRole("switch", { name: "자동 업데이트" })).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "테마 추가" })).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "종목이나 테마 찾기" })).toBeTruthy();

    fireEvent.click(within(sheet).getByRole("button", { name: "같게" }));
    expect(onChangeSettings).toHaveBeenCalledWith({ size: "equal" });

    fireEvent.click(within(sheet).getByRole("button", { name: "종목이나 테마 찾기" }));
    expect(screen.getByTestId("phone-heatmap-search-bar")).toBeTruthy();

    vi.restoreAllMocks();
    client.clear();
  });

  test("휴대폰 HeatmapPage는 URL ?view=와 usePhoneShellStore.heatmapTab을 동기화하고 데스크톱 freshness는 중복·붙어쓰기 없이 렌더링한다", async () => {
    const receivedAt = Date.UTC(2026, 10, 9, 1, 0, 0) / 1000;
    vi.spyOn(Date, "now").mockReturnValue((receivedAt + 30 * 60) * 1000);
    useServerClock.setState({ serverTimeOrigin: null });
    useServerModeStore.setState({ kind: "local", marketClosedToday: false });

    stubFetch(({ pathname }) => {
      if (pathname === "/api/heatmap/board") {
        return {
          body: {
            revision: 1,
            order: "rate",
            asOf: receivedAt,
            source: "mine",
            catalog: null,
            themes: [SECTIONS[0]!.theme],
          },
        };
      }
      if (pathname === "/api/quotes") return { body: [] };
      return { body: {} };
    });

    stubMedia((q) => q === PHONE_QUERY || q === TOUCH_QUERY);
    usePhoneShellStore.setState({ heatmapTab: "list" });
    const phoneClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const phoneView = render(
      <MemoryRouter initialEntries={["/heatmap"]}>
        <QueryClientProvider client={phoneClient}>
          <HeatmapPage />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    const screenEl = await screen.findByTestId("phone-heatmap-screen");
    expect(screenEl.getAttribute("data-heatmap-view")).toBe("list");
    fireEvent.click(screen.getByRole("tab", { name: "지도" }));
    expect(usePhoneShellStore.getState().heatmapTab).toBe("board");
    expect(screenEl.getAttribute("data-heatmap-view")).toBe("board");
    phoneView.unmount();
    phoneClient.clear();

    stubMedia((q) => q === DESKTOP_QUERY);
    const desktopClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const desktopView = render(
      <MemoryRouter initialEntries={["/heatmap"]}>
        <QueryClientProvider client={desktopClient}>
          <HeatmapPage />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    await screen.findByText(/받지 못함 · 마지막 10:00:00/);
    const freshnessEl = screen.getByRole("status", { name: "자료 신선도" });
    const text = freshnessEl.textContent ?? "";
    expect(text.match(/받지 못함/g)?.length ?? 0).toBe(1);
    expect(text).not.toMatch(/10:00:00시세/);
    desktopView.unmount();
    desktopClient.clear();
    vi.restoreAllMocks();
  });
});

