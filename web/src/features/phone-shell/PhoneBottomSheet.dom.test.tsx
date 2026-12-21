// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useServerModeStore } from "../../api/serverMode";
import { useSessionCapabilitiesStore } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import { useSelectionStore } from "../../stores/selection";
import { stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { mountLayer } from "../../ui/topLayer";
import {
  createScreenRegistry,
  PhoneBottomSheet,
  PhoneShell,
  PhoneShellHeader,
  usePhoneShellChrome,
  usePhoneShellStore,
} from "./index";

vi.mock("../page-rail/PageStage", () => ({
  PageStage: ({ page }: { readonly page: string }) => {
    const chrome = usePhoneShellChrome();
    return (
      <main className="page-stage" data-testid="mock-page-stage" data-stage-page={page}>
        <span data-testid="chrome-present">{chrome ? "yes" : "no"}</span>
        <span data-testid="chrome-menu-open">{chrome?.menuOpen ? "true" : "false"}</span>
        {chrome && (
          <>
            <button
              ref={chrome.menuButtonRef}
              type="button"
              data-testid="chrome-open-menu"
              onClick={chrome.onOpenMenu}
            >
              메뉴 열기
            </button>
            <button type="button" data-testid="chrome-open-search" onClick={chrome.onOpenSearch}>
              검색 열기
            </button>
            <button type="button" data-testid="chrome-open-home" onClick={chrome.onOpenHome}>
              홈 열기
            </button>
          </>
        )}
      </main>
    );
  },
}));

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
  installDomShims();
  stubFetch(() => ({ body: {} }));
  useServerModeStore.setState({ kind: "local", marketClosedToday: null });
  useAccountStore.setState({ status: null, pushes: 0, loginFailure: null });
  useSessionCapabilitiesStore.setState({ catalogEditor: false, roles: [], accountId: null });
  useSelectionStore.setState({ dialog: null });
  usePhoneShellStore.setState({
    symbol: "005930",
    stockSection: "chart",
    lastStockQuote: null,
    lastScreen: "home",
    screenerOpen: false,
  });
});

resetDomAfterEach();

afterEach(() => {
  vi.unstubAllGlobals();
});

function SheetHarness({
  initialOpen = false,
  title,
  dropTriggerOnOpen = false,
}: {
  readonly initialOpen?: boolean;
  readonly title?: string;
  readonly dropTriggerOnOpen?: boolean;
}) {
  const [open, setOpen] = useState(initialOpen);
  return (
    <div>
      {!(dropTriggerOnOpen && open) && (
        <button type="button" data-testid="sheet-trigger" onClick={() => setOpen(true)}>
          시트 열기
        </button>
      )}
      <PhoneBottomSheet
        open={open}
        ariaLabel="필터 설정"
        title={title}
        testId="filter-sheet"
        className="custom-sheet"
        onClose={() => setOpen(false)}
      >
        <p>시트 본문</p>
      </PhoneBottomSheet>
    </div>
  );
}

describe("PhoneBottomSheet", () => {
  it("닫혀 있을 때 렌더링하지 않고 열면 초점을 옮긴 뒤 Escape·스크림·닫기 버튼으로 닫고 초점을 복원한다", () => {
    const bubbleEscape = vi.fn();
    window.addEventListener("keydown", bubbleEscape);

    try {
      const { container } = render(<SheetHarness title="필터" />);
      expect(screen.queryByTestId("filter-sheet")).toBeNull();

      const trigger = screen.getByTestId("sheet-trigger");
      trigger.focus();
      fireEvent.click(trigger);

      const dialog = screen.getByTestId("filter-sheet");
      expect(dialog.getAttribute("role")).toBe("dialog");
      expect(dialog.getAttribute("aria-modal")).toBe("true");
      expect(dialog.getAttribute("aria-label")).toBe("필터 설정");
      expect(dialog.getAttribute("tabindex")).toBe("-1");
      expect(dialog.className).toBe("phone-menu-sheet custom-sheet");
      expect(screen.getByRole("heading", { level: 2, name: "필터" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "필터 설정 닫기" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "닫기" })).toBeTruthy();
      expect(document.activeElement).toBe(dialog);

      fireEvent.keyDown(window, { key: "Escape" });
      expect(screen.queryByTestId("filter-sheet")).toBeNull();
      expect(document.activeElement).toBe(trigger);
      expect(bubbleEscape).not.toHaveBeenCalled();

      fireEvent.click(trigger);
      expect(screen.getByTestId("filter-sheet")).toBeTruthy();
      const scrim = container.querySelector<HTMLElement>(".phone-menu-scrim");
      expect(scrim).not.toBeNull();
      fireEvent.click(scrim!);
      expect(screen.queryByTestId("filter-sheet")).toBeNull();
      expect(document.activeElement).toBe(trigger);

      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole("button", { name: "닫기" }));
      expect(screen.queryByTestId("filter-sheet")).toBeNull();
      expect(document.activeElement).toBe(trigger);

      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole("button", { name: "필터 설정 닫기" }));
      expect(screen.queryByTestId("filter-sheet")).toBeNull();
      expect(document.activeElement).toBe(trigger);
    } finally {
      window.removeEventListener("keydown", bubbleEscape);
    }
  });

  it("title이 없으면 상단 제목 줄을 생략하고 이전 초점 요소가 분리돼도 안전하게 닫힌다", () => {
    render(<SheetHarness dropTriggerOnOpen />);

    const trigger = screen.getByTestId("sheet-trigger");
    trigger.focus();
    fireEvent.click(trigger);

    expect(screen.getByTestId("filter-sheet")).toBeTruthy();
    expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
    expect(screen.queryByRole("button", { name: "닫기" })).toBeNull();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("filter-sheet")).toBeNull();
  });

  it("Tab과 Shift+Tab 초점을 시트 안에 가두고 중첩 레이어와 LIFO 순서로 Escape를 처리한다", () => {
    function NestedHarness() {
      const [open, setOpen] = useState(true);
      return (
        <div>
          <button type="button" data-testid="outside-btn">
            바깥 버튼
          </button>
          <PhoneBottomSheet
            open={open}
            ariaLabel="필터 설정"
            title="필터"
            testId="filter-sheet"
            onClose={() => setOpen(false)}
          >
            <button type="button" data-testid="inner-first">
              첫 번째
            </button>
            <button type="button" data-testid="inner-last">
              마지막
            </button>
          </PhoneBottomSheet>
        </div>
      );
    }

    render(<NestedHarness />);
    const dialog = screen.getByTestId("filter-sheet");
    const handleBtn = screen.getByRole("button", { name: "필터 설정 닫기" });
    const innerLast = screen.getByTestId("inner-last");

    expect(document.activeElement).toBe(dialog);
    fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(innerLast);

    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(document.activeElement).toBe(handleBtn);

    fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(innerLast);

    const nestedPanel = document.createElement("div");
    document.body.append(nestedPanel);
    let nestedClosed = false;
    const unmountNested = mountLayer(nestedPanel, {
      focus: false,
      restoreFocus: false,
      onClose: () => {
        nestedClosed = true;
        unmountNested();
      },
    });

    try {
      fireEvent.keyDown(window, { key: "Escape" });
      expect(nestedClosed).toBe(true);
      expect(screen.getByTestId("filter-sheet")).toBeTruthy();

      fireEvent.keyDown(window, { key: "Escape" });
      expect(screen.queryByTestId("filter-sheet")).toBeNull();
    } finally {
      nestedPanel.remove();
    }
  });
});

describe("PhoneShellHeader hideSearch", () => {
  it("hideSearch가 true이면 검색 버튼만 숨기고 메뉴·제목·actions는 유지한다", () => {
    const onOpenMenu = vi.fn();
    const onOpenSearch = vi.fn();

    const { rerender } = renderWithQuery(
      ["/"],
      <PhoneShellHeader
        menuOpen={false}
        title="매매 복기"
        actions={<button type="button">필터</button>}
        onOpenMenu={onOpenMenu}
        onOpenSearch={onOpenSearch}
      />,
    );

    expect(screen.getByTestId("phone-menu-button")).toBeTruthy();
    expect(screen.getByTestId("phone-header-title").textContent).toBe("매매 복기");
    expect(screen.getByRole("button", { name: "필터" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "종목 검색" })).toBeTruthy();

    rerender(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={["/"]}>
          <PhoneShellHeader
            menuOpen={false}
            title="매매 복기"
            actions={<button type="button">필터</button>}
            hideSearch
            onOpenMenu={onOpenMenu}
            onOpenSearch={onOpenSearch}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByTestId("phone-menu-button")).toBeTruthy();
    expect(screen.getByTestId("phone-header-title").textContent).toBe("매매 복기");
    expect(screen.getByRole("button", { name: "필터" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "종목 검색" })).toBeNull();
  });
});

describe("PhoneShell self-chrome 페이지와 PhoneShellChromeContext", () => {
  it("Provider 밖에서는 usePhoneShellChrome이 null을 반환한다", () => {
    const Probe = () => {
      const chrome = usePhoneShellChrome();
      return <span data-testid="outside-chrome">{chrome === null ? "null" : "set"}</span>;
    };

    render(<Probe />);
    expect(screen.getByTestId("outside-chrome").textContent).toBe("null");
  });

  it.each(["journal", "backtest", "board", "market", "heatmap", "etf"] as const)(
    "%s 페이지에서는 상단 사이트 헤더를 숨기고 data-phone-chrome=self와 chrome 컨텍스트를 제공한다",
    async (pageId) => {
      const registry = createScreenRegistry({});
      const LocationProbe = () => {
        const loc = useLocation();
        return <span data-testid="probe-url">{`${loc.pathname}${loc.search}`}</span>;
      };

      const { container } = renderWithQuery(
        [`/${pageId}`],
        <>
          <PhoneShell page={pageId} registry={registry} />
          <LocationProbe />
        </>,
      );

      expect(screen.queryByTestId("phone-site-header")).toBeNull();
      const pane = container.querySelector<HTMLElement>(`[data-phone-pane="page-${pageId}"]`);
      expect(pane?.getAttribute("data-phone-chrome")).toBe("self");
      expect(screen.getByTestId("chrome-present").textContent).toBe("yes");
      expect(screen.getByTestId("chrome-menu-open").textContent).toBe("false");

      fireEvent.click(screen.getByTestId("chrome-open-menu"));
      expect(screen.getByTestId("chrome-menu-open").textContent).toBe("true");
      expect(screen.getByTestId("phone-menu-sheet")).toBeTruthy();

      fireEvent.keyDown(window, { key: "Escape" });
      await waitFor(() => expect(screen.queryByTestId("phone-menu-sheet")).toBeNull());
      expect(screen.getByTestId("chrome-menu-open").textContent).toBe("false");

      fireEvent.click(screen.getByTestId("chrome-open-search"));
      expect(useSelectionStore.getState().dialog).toEqual({ kind: "search", purpose: "page" });

      fireEvent.click(screen.getByTestId("chrome-open-home"));
      expect(screen.getByTestId("probe-url").textContent).toBe("/?screen=home");
    },
  );

  it("ops 페이지에서는 상단 사이트 헤더를 유지하고 data-phone-chrome을 붙이지 않는다", () => {
    const registry = createScreenRegistry({});
    const { container } = renderWithQuery(
      ["/ops"],
      <PhoneShell page="ops" registry={registry} />,
    );

    expect(screen.getByTestId("phone-site-header")).toBeTruthy();
    const pane = container.querySelector<HTMLElement>('[data-phone-pane="page-ops"]');
    expect(pane?.getAttribute("data-phone-chrome")).toBeNull();
    expect(screen.getByTestId("chrome-present").textContent).toBe("yes");
  });
});
