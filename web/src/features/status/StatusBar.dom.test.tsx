// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, expect, test, vi } from "vitest";
import { financialsQuery } from "../../api/financials";
import { useServerModeStore } from "../../api/serverMode";
import { defaultSlotColor } from "../../chart/indicators/kinds";
import { addIndicator, SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
import { windowId } from "../../layout/kinds";
import { hydrateCommPanelFromStorage, useCommPanelStore } from "../../stores/commPanel";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { useKiwoomStore } from "../../stores/kiwoom";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { usePersistStore } from "../../stores/persist";
import { NO_STOPS, useRealtimeStopsStore } from "../../stores/realtimeStops";
import { useSelectionStore } from "../../stores/selection";
import { createTestQueryClient, renderWithProviders, stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { useConnectionViewStore } from "./connectionViewStore";
import { useShellAlerts } from "./shellAlerts";
import { StatusBar } from "./StatusBar";

const directEnabled = vi.hoisted(() => ({ value: false }));
const keylessRelay = vi.hoisted(() => ({ value: false }));
vi.mock("../../feed/direct/config", () => ({ readDirectEnabled: () => directEnabled.value }));
vi.mock("../relay-limits/useKeylessRelay", () => ({ useKeylessRelay: () => keylessRelay.value }));

resetDomAfterEach();

const KEY_A = "A".repeat(43);
const KEY_T = "T".repeat(43);

function StatusBarWithAlerts() {
  const alerts = useShellAlerts();
  return (
    <>
      <output data-testid="active-alert-ids">{alerts.map((alert) => alert.id).join(",")}</output>
      <output data-testid="active-alert-texts">{alerts.map((alert) => `${alert.id}:${alert.label}:${alert.text}`).join("|")}</output>
      <StatusBar />
    </>
  );
}

function resetStores() {
  directEnabled.value = false;
  keylessRelay.value = false;
  useServerModeStore.setState({ kind: "local", marketClosedToday: null });
  useKiwoomStore.setState({ stopped: null, notice: null });
  useConnectionViewStore.setState({ view: { tone: "mint", pulse: null, recovered: false, text: "연결됨", action: null } });
  usePersistStore.setState({
    phase: { kind: "ready" },
    saves: { layout: { kind: "idle" }, ui: { kind: "idle" }, watchlist: { kind: "idle" } },
  });
  useRealtimeStopsStore.setState({ confirmed: NO_STOPS, blockedBooks: new Map() });
  useKeyPresenceStore.getState().setEngine("off");
  useLayoutStore.setState({ layout: structuredClone(DEFAULT_LAYOUT) });
  useSelectionStore.setState({ activeCell: windowId("cell-0") });
  localStorage.clear();
  hydrateCommPanelFromStorage();
}

beforeEach(() => {
  stubFetch(({ pathname }) => {
    if (pathname === "/api/market-overview/global-indices") return { body: { updatedAt: null, items: [] } };
    if (pathname === "/api/market-overview/us-index-futures") return { body: { updatedAt: null, items: [] } };
    if (pathname === "/api/quotes") return { body: [] };
    return { body: {} };
  });
  resetStores();
});

test("모든 문제 상태는 위 경고로 가고 아래 상태 줄에는 표시되지 않는다", () => {
  renderWithProviders(<StatusBarWithAlerts />);
  const footer = () => screen.getByRole("contentinfo");
  const alertIds = () => screen.getByTestId("active-alert-ids").textContent;

  act(() => useKiwoomStore.setState({ stopped: "키가 막혔습니다" }));
  expect(alertIds()).toContain("stopped");
  expect(footer().textContent).not.toContain("시세 조회 멈춤");
  expect(footer().textContent).not.toContain("연결됨");

  act(() => {
    useKiwoomStore.setState({ stopped: null });
    useConnectionViewStore.setState({ view: { tone: "red", pulse: null, recovered: false, text: "키움 연결 끊김: 다시 연결하세요", action: null } });
  });
  expect(alertIds()).toContain("connection");
  expect(footer().textContent).not.toContain("키움 연결 끊김");

  act(() => {
    useConnectionViewStore.setState({ view: { tone: "mint", pulse: null, recovered: false, text: "연결됨", action: null } });
    useKiwoomStore.setState({ notice: "응답이 늦습니다" });
  });
  expect(alertIds()).toContain("slow");
  expect(footer().textContent).not.toContain("시세 응답이 늦습니다");

  act(() => {
    useKiwoomStore.setState({ notice: null });
    usePersistStore.setState({ phase: { kind: "offline", message: "연결 끊김" } });
  });
  expect(alertIds()).toContain("offline");
  expect(footer().textContent).not.toContain("저장 안 됨");

  act(() => {
    usePersistStore.setState({
      phase: { kind: "ready" },
      saves: { layout: { kind: "failed", reason: "error", message: "실패" }, ui: { kind: "idle" }, watchlist: { kind: "idle" } },
    });
  });
  expect(alertIds()).toContain("save");
  expect(footer().textContent).not.toContain("저장 실패");

  act(() => {
    usePersistStore.setState({
      phase: { kind: "ready" },
      saves: { layout: { kind: "idle" }, ui: { kind: "idle" }, watchlist: { kind: "idle" } },
    });
    useRealtimeStopsStore.setState({ confirmed: { ...NO_STOPS, symbols: ["005930"] }, blockedBooks: new Map() });
  });
  expect(alertIds()).toContain("realtime");
  expect(footer().textContent).not.toContain("실시간 멈춤");

  act(() => {
    directEnabled.value = true;
    useRealtimeStopsStore.setState({ confirmed: NO_STOPS, blockedBooks: new Map() });
    const presence = useKeyPresenceStore.getState();
    presence.setEngine("ready");
    presence.receiveKeys([{ id: KEY_A, broker: "kiwoom", alias: "주계좌" }]);
    presence.setOwner(KEY_A, "owned");
    presence.receiveEvent({ type: "key", key: KEY_A, view: { type: "ready" } });
    presence.receiveEvent({ type: "seats", subscribe: [], release: [], overflow: [], pool: { type: "ip_registration_needed", sinceMs: 1 } });
  });
  expect(alertIds()).toContain("ip");
  expect(within(footer()).queryByTestId("direct-ip-chip")).toBeNull();
  expect(within(footer()).queryByTestId("direct-seat-chip")).toBeNull();
});

test("토스 ip_blocked는 key가 아닌 ip 경고를 내고 키움이 살아 있으면 부분 문구를 쓰며 token_rejected는 key 경고를 낸다", () => {
  renderWithProviders(<StatusBarWithAlerts />);
  const alertIds = () => screen.getByTestId("active-alert-ids").textContent;
  const alertTexts = () => screen.getByTestId("active-alert-texts").textContent;

  act(() => {
    directEnabled.value = true;
    const presence = useKeyPresenceStore.getState();
    presence.setEngine("ready");
    presence.receiveKeys([{ id: KEY_T, broker: "toss", alias: "토스 계좌" }]);
    presence.setOwner(KEY_T, "owned");
    presence.receiveEvent({ type: "key", key: KEY_T, view: { type: "blocked", reason: "ip_blocked", sinceMs: 1 } });
  });
  expect(alertIds()).toBe("ip");
  expect(alertTexts()).toContain("ip:IP 등록 필요:실시간 시세가 멈췄고 주문도 할 수 없습니다.");

  act(() => {
    const presence = useKeyPresenceStore.getState();
    presence.receiveKeys([
      { id: KEY_A, broker: "kiwoom", alias: "주계좌" },
      { id: KEY_T, broker: "toss", alias: "토스 계좌" },
    ]);
    presence.setOwner(KEY_A, "owned");
    presence.receiveEvent({ type: "key", key: KEY_A, view: { type: "ready" } });
    presence.receiveEvent({ type: "seats", subscribe: [], release: [], overflow: [], pool: { type: "running" } });
  });
  expect(alertIds()).toBe("ip");
  expect(alertTexts()).toContain("ip:IP 등록 필요:허용 IP가 등록되지 않은 증권사 계좌는 연결할 수 없습니다.");

  act(() => {
    useRealtimeStopsStore.setState({ blockedBooks: new Map([[windowId("cell-0"), "005930"]]) });
  });
  expect(alertIds()).toBe("orders");

  act(() => {
    useRealtimeStopsStore.setState({ blockedBooks: new Map() });
    const presence = useKeyPresenceStore.getState();
    presence.receiveEvent({ type: "key", key: KEY_T, view: { type: "blocked", reason: "token_rejected", sinceMs: 2 } });
  });
  expect(alertIds()).toBe("key");
  expect(alertTexts()).toContain("key:키 확인 필요:");
});

test("정상 연결·재무 상태·중계 한도 칩은 상태 줄에 보이고 저장 진행·완료 글자와 직결 자리 칩은 없다", () => {
  const client = createTestQueryClient();
  client.setQueryData(financialsQuery({ symbol: "005930", period: "Y" }).queryKey, {
    symbol: "005930",
    period: "Y",
    status: "ready",
    reason: null,
    failure: null,
    corpCode: null,
    fiscalMonth: null,
    shareClass: null,
    shareClassReason: null,
    lastCheckedAt: null,
    lastAttemptAt: null,
    disclosureFailure: null,
    refreshVersion: 1,
    disclosureVersion: 1,
    latestCorrections: false,
    progress: { total: 4, completed: 4, failed: 0, pending: 0 },
    series: [],
  });
  const chartSettings = addIndicator(SAVED_CHART_BASE_SETTINGS, { kind: "revenue" }, { colors: [defaultSlotColor({ kind: "revenue" }, 0)], width: 1 }).settings;
  useLayoutStore.setState({
    layout: {
      ...structuredClone(DEFAULT_LAYOUT),
      windows: [
        {
          id: windowId("cell-0"),
          link: "a",
          kind: "chart",
          symbol: "005930",
          period: "Y",
          chartSettings,
        },
      ],
    },
  });

  const { unmount } = renderWithProviders(<StatusBar />, { client });
  const footer = () => screen.getByRole("contentinfo");

  for (const [tone, text] of [["mint", "연결됨"], ["amber", "다시 연결 중"], ["gray", "연결 전"]] as const) {
    act(() => useConnectionViewStore.setState({ view: { tone, pulse: null, recovered: false, text, action: null } }));
    expect(footer().textContent).toContain(text);
  }

  act(() =>
    usePersistStore.setState({
      phase: { kind: "ready" },
      saves: { layout: { kind: "saving" }, ui: { kind: "idle" }, watchlist: { kind: "idle" } },
    }),
  );
  expect(footer().textContent).not.toContain("저장 중");
  expect(footer().dataset.saveState).toBe("busy");

  act(() =>
    usePersistStore.setState({
      phase: { kind: "ready" },
      saves: { layout: { kind: "saved", at: Date.now() }, ui: { kind: "idle" }, watchlist: { kind: "idle" } },
    }),
  );
  expect(footer().textContent).not.toContain("저장됨");
  expect(footer().dataset.saveState).toBe("saved");
  expect(within(footer()).getByLabelText("재무 수집 상태")).toBeTruthy();

  unmount();
  keylessRelay.value = true;
  useServerModeStore.setState({ kind: "public", marketClosedToday: null });
  useKeyPresenceStore.getState().setEngine("ready");
  useKeyPresenceStore.getState().receiveKeys([]);
  renderWithProviders(<StatusBar />, { client });
  expect(within(footer()).getByTestId("relay-limit-chip").textContent).toBe("실시간 200종목까지");
  expect(within(footer()).queryByTestId("direct-seat-chip")).toBeNull();
  client.clear();
});

test("상태 줄은 데스크톱 레일 여백을 위해 항상 data-rail 속성을 설정한다", () => {
  renderWithProviders(<StatusBar />);
  expect(screen.getByRole("contentinfo").getAttribute("data-rail")).toBe("");
});

test("push 모드 사이드 시트 실제 폭을 --status-comm에 반영하고 overlay 모드에서는 0px로 둔다", () => {
  const originalInnerWidth = Object.getOwnPropertyDescriptor(window, "innerWidth");
  let pushMatches = true;
  const listeners = new Set<() => void>();
  installDomShims();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(width >= 1280px)" ? pushMatches : query.includes("min-width") || query.includes("width >="),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: (_event: string, listener: () => void) => {
      listeners.add(listener);
    },
    removeEventListener: (_event: string, listener: () => void) => {
      listeners.delete(listener);
    },
    dispatchEvent: () => false,
  }));

  const client = createTestQueryClient();
  try {
    Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true, writable: true });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <StatusBar />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const footer = () => screen.getByRole("contentinfo");
    const statusComm = () => footer().style.getPropertyValue("--status-comm");

    act(() => useCommPanelStore.getState().openTab("news"));
    expect(statusComm()).toBe("calc(360px + var(--island-gap))");

    act(() => useCommPanelStore.getState().openTab("board"));
    expect(statusComm()).toBe("calc(685px + var(--island-gap))");

    act(() => useCommPanelStore.getState().openTab("symbol"));
    expect(statusComm()).toBe("calc(685px + var(--island-gap))");

    act(() => useCommPanelStore.getState().setSheetWidth("symbol", "wide"));
    expect(statusComm()).toBe("calc(913px + var(--island-gap))");

    act(() => useCommPanelStore.getState().setSheetDragWidth(520));
    expect(statusComm()).toBe("calc(520px + var(--island-gap))");

    act(() => {
      pushMatches = false;
      for (const listener of [...listeners]) listener();
    });
    expect(statusComm()).toBe("0px");

    act(() => useCommPanelStore.getState().setSheetDragWidth(600));
    expect(statusComm()).toBe("0px");

    act(() => {
      pushMatches = true;
      for (const listener of [...listeners]) listener();
    });
    expect(statusComm()).toBe("calc(600px + var(--island-gap))");

    act(() => useCommPanelStore.getState().setSheetDragWidth(null));
    expect(statusComm()).toBe("calc(913px + var(--island-gap))");

    act(() => useCommPanelStore.getState().close());
    expect(statusComm()).toBe("0px");
  } finally {
    client.clear();
    if (originalInnerWidth) {
      Object.defineProperty(window, "innerWidth", originalInnerWidth);
    }
  }
});

test("sheetContainerRef 크기 변경과 sheetVisible=false 상태를 --status-comm에 반영한다", () => {
  let observedCallback: (() => void) | null = null;
  let containerWidth = 1208;
  installDomShims();
  vi.stubGlobal(
    "ResizeObserver",
    class ResizeObserver {
      private readonly cb: () => void;
      constructor(cb: () => void) {
        this.cb = cb;
      }
      observe() {
        observedCallback = this.cb;
      }
      unobserve() {}
      disconnect() {
        if (observedCallback === this.cb) observedCallback = null;
      }
    },
  );

  const container = document.createElement("div");
  Object.defineProperty(container, "clientWidth", {
    configurable: true,
    get: () => containerWidth,
  });
  const containerRef = { current: container };
  const client = createTestQueryClient();
  try {
    const view = render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <StatusBar sheetVisible sheetContainerRef={containerRef} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const statusComm = () => screen.getByRole("contentinfo").style.getPropertyValue("--status-comm");

    act(() => useCommPanelStore.getState().openTab("board"));
    expect(statusComm()).toBe("calc(600px + var(--island-gap))");

    act(() => {
      containerWidth = 1408;
      observedCallback?.();
    });
    expect(statusComm()).toBe("calc(700px + var(--island-gap))");

    view.rerender(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <StatusBar sheetVisible={false} sheetContainerRef={containerRef} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(statusComm()).toBe("0px");
  } finally {
    client.clear();
  }
});
