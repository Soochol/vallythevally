// @vitest-environment happy-dom
import { act, screen, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { financialsQuery } from "../../api/financials";
import { useServerModeStore } from "../../api/serverMode";
import { defaultSlotColor } from "../../chart/indicators/kinds";
import { addIndicator, SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
import { windowId } from "../../layout/kinds";
import { hydrateCommPanelFromStorage } from "../../stores/commPanel";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { useKiwoomStore } from "../../stores/kiwoom";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { usePersistStore } from "../../stores/persist";
import { NO_STOPS, useRealtimeStopsStore } from "../../stores/realtimeStops";
import { useSelectionStore } from "../../stores/selection";
import { createTestQueryClient, renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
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
  useConnectionViewStore.setState({ view: { tone: "mint", pulse: null, recovered: false, text: "연결됨", brief: "연결됨", action: null } });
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
    useConnectionViewStore.setState({ view: { tone: "red", pulse: null, recovered: false, text: "키움 연결 끊김: 다시 연결하세요", brief: "키움 연결 끊김: 다시 연결하세요", action: null } });
  });
  expect(alertIds()).toContain("connection");
  expect(footer().textContent).not.toContain("키움 연결 끊김");

  act(() => {
    useConnectionViewStore.setState({ view: { tone: "mint", pulse: null, recovered: false, text: "연결됨", brief: "연결됨", action: null } });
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
    act(() => useConnectionViewStore.setState({ view: { tone, pulse: null, recovered: false, text, brief: text, action: null } }));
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
  expect(within(footer()).getByLabelText("재무자료 상태")).toBeTruthy();

  unmount();
  keylessRelay.value = true;
  useServerModeStore.setState({ kind: "public", marketClosedToday: null });
  useKeyPresenceStore.getState().setEngine("ready");
  useKeyPresenceStore.getState().receiveKeys([]);
  renderWithProviders(<StatusBar />, { client });
  expect(within(footer()).getByTestId("relay-limit-chip").textContent).toBe("실시간 100종목까지");
  expect(within(footer()).queryByTestId("direct-seat-chip")).toBeNull();
  client.clear();
});

test("상태 줄은 데스크톱 레일 여백을 위해 항상 data-rail 속성을 설정한다", () => {
  renderWithProviders(<StatusBar />);
  expect(screen.getByRole("contentinfo").getAttribute("data-rail")).toBe("");
});

test("상태 줄은 작업 화면에서 넣어 둔 창이 있을 때만 좁아지는 순서를 바꾼다", () => {
  const footer = () => screen.getByRole("contentinfo");
  const { unmount } = renderWithProviders(<StatusBar workspaceShown />);
  expect(footer().dataset.tucked).toBeUndefined();
  act(() => useLayoutStore.setState(({ layout }) => ({ layout: { ...layout, placement: { ...layout.placement, tucked: [{ window: layout.windows[0]!.id, filled: [] }] } } })));
  expect(footer().dataset.tucked).toBe("");
  unmount();
  renderWithProviders(<StatusBar />);
  expect(footer().dataset.tucked).toBeUndefined();
});
