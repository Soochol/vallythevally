// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerResult } from "../../api/generated/ScreenerResult";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import type { Screens } from "../../api/generated/Screens";
import { marketSocket, useRealtimeStore } from "../../stores/realtime";
import { useScreenerStore } from "../../stores/screener";
import { useServerClock } from "../../stores/serverClock";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { usePhoneShellStore } from "../phone-shell/phoneState";
import type { PhoneScreenProps } from "../phone-shell/registry";
import { ENTRY_ALERT_STORAGE_KEY } from "../screener/entryAlert";
import {
  ALERT_HISTORY_STORAGE_KEY,
  ALERT_SETTINGS_STORAGE_KEY,
  type AlertRecord,
  DEFAULT_QUIET_HOURS,
  PhoneAlertsScreen,
  usePhoneAlertsStore,
} from "./index";

const SCREEN_A: Screen = {
  id: "scr-alpha",
  name: "거래량 돌파",
  markets: [],
  exclude: [],
  conditions: [{ kind: "new_high", period: "D", recentBars: 5, field: "high", n: 20 }],
};

const SCREEN_B: Screen = {
  id: "scr-beta",
  name: "눌림목 반등",
  markets: ["kospi"],
  exclude: [],
  conditions: [
    { kind: "new_high", period: "D", recentBars: 5, field: "high", n: 20 },
    { kind: "new_high", period: "D", recentBars: 3, field: "high", n: 10 },
  ],
};

function makeRow(symbol: string, name: string, changeRate: number | null = 4.2): ScreenerRow {
  return {
    symbol,
    name,
    close: 51_000,
    changeRate,
    matchedDate: "2026-11-09",
    latestBarDate: "2026-11-09",
    provisional: false,
  };
}

function makeResult(rows: ScreenerRow[]): ScreenerResult {
  return {
    asOf: "2026-11-09",
    collectionStartedAt: 1_794_186_000,
    collectionCompletedAt: 1_794_186_010,
    missingSummary: 0,
    universe: 2_000,
    excluded: { listedTooShort: 0, historyShort: 0, unconfirmed: 0 },
    rows,
  };
}

function renderAlertsScreen(options: {
  readonly section?: string | null;
  readonly screens?: Screens;
  readonly onOpenStock?: PhoneScreenProps["onOpenStock"];
  readonly onSetSection?: PhoneScreenProps["onSetSection"];
} = {}) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  queryClient.setQueryData<Screens>(["screens"], options.screens ?? { screens: [SCREEN_A, SCREEN_B], revision: 1 });

  const onOpenStock = options.onOpenStock ?? vi.fn();
  const onSetSectionSpy = options.onSetSection ?? vi.fn();
  const onOpenTab = vi.fn();
  const onOpenFlow = vi.fn();
  const onBack = vi.fn();
  const onOpenSearch = vi.fn();
  const scrollRef = createRef<HTMLDivElement | null>();

  function Harness() {
    const [section, setSection] = useState<string | null>(options.section ?? null);
    return (
      <PhoneAlertsScreen
        active
        liveActive
        scrollRef={scrollRef}
        symbol="005930"
        section={section}
        stockContext={null}
        onOpenStock={onOpenStock}
        onOpenTab={onOpenTab}
        onOpenFlow={onOpenFlow}
        onSetSection={(next) => {
          setSection(next);
          onSetSectionSpy(next);
        }}
        onBack={onBack}
        onOpenSearch={onOpenSearch}
      />
    );
  }

  const rendered = render(
    <QueryClientProvider client={queryClient}>
      <Harness />
    </QueryClientProvider>,
  );

  return { ...rendered, queryClient, onOpenStock, onSetSection: onSetSectionSpy, onOpenSearch };
}

beforeEach(() => {
  installDomShims();
  window.localStorage.clear();
  usePhoneAlertsStore.setState({
    records: [],
    quietHours: DEFAULT_QUIET_HOURS,
    disabledScreenIds: [],
  });
  usePhoneShellStore.setState({ unreadAlerts: 0, symbol: "005930" });
  useScreenerStore.setState({ runs: {} });
  useServerClock.setState({ serverTimeOrigin: null });
  useRealtimeStore.setState({
    connection: { socket: "open", status: { realtime: "live", since: 1, backfilling: false } },
  });
});

resetDomAfterEach();

afterEach(() => {
  vi.useRealTimers();
});

describe("PhoneAlertsScreen DOM 동작", () => {
  it("빈 수신함은 EmptyState(none)를 보이고 실시간이 아닐 때만 중립 문구 '실시간 아님'을 보인다", () => {
    useRealtimeStore.setState({ connection: { socket: "closed" } });
    const { container } = renderAlertsScreen();

    const empty = container.querySelector(".ui-state[data-kind='none']");
    expect(empty).not.toBeNull();
    expect(screen.getByText("받은 알림이 없습니다")).toBeTruthy();
    expect(screen.getByText("실시간 아님")).toBeTruthy();
    expect(container.textContent).not.toMatch(/키움|한투|한국투자증권|kiwoom|kis|점검|장애/i);

    act(() => {
      useRealtimeStore.setState({
        connection: { socket: "open", status: { realtime: "live", since: 1, backfilling: false } },
      });
    });
    expect(screen.queryByText("실시간 아님")).toBeNull();
  });

  it("스크리너 진입 차분을 감지해 카드를 추가하고 읽지 않은 점 동기화 후 종목 열기 시 읽음 처리한다", async () => {
    const onOpenStock = vi.fn();
    renderAlertsScreen({ onOpenStock });

    act(() => {
      useScreenerStore.getState().beginLivePoll(SCREEN_A);
      useScreenerStore.getState().recordLiveResult(SCREEN_A, makeResult([makeRow("110030", "가상분할")]));
    });
    expect(usePhoneAlertsStore.getState().records).toHaveLength(0);
    expect(usePhoneShellStore.getState().unreadAlerts).toBe(0);

    act(() => {
      useScreenerStore.getState().beginLivePoll(SCREEN_A);
      useScreenerStore
        .getState()
        .recordLiveResult(
          SCREEN_A,
          makeResult([makeRow("110030", "가상분할"), makeRow("110050", "가상관리", 5.4)]),
        );
    });

    await waitFor(() => {
      expect(screen.getByText("가상관리")).toBeTruthy();
    });
    expect(screen.getByText("거래량 돌파")).toBeTruthy();
    expect(screen.getByText("▲ 5.40%")).toBeTruthy();
    expect(usePhoneShellStore.getState().unreadAlerts).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: "종목 열기" }));
    expect(onOpenStock).toHaveBeenCalledWith("110050", {
      context: {
        previewName: "가상관리",
        previewPrice: 51_000,
        previewChangeRate: 5.4,
      },
    });
    expect(usePhoneShellStore.getState().unreadAlerts).toBe(0);
  });

  it("A2 근거 세 줄과 속이기 비용 등급, 모의·조용한 시간 배지를 카드로 렌더링한다", () => {
    const record: AlertRecord = {
      id: "composite:r1:005930:1",
      symbol: "005930",
      symbolName: "삼성전자",
      changeRate: -1.25,
      close: 73_200,
      triggeredAtMs: Date.now(),
      read: false,
      quiet: true,
      source: { kind: "composite_rule", ruleId: "r1", ruleName: "수급 교차", paper: true },
      evidence: [
        { id: "e1", text: "고래 순매수 50억 돌파", met: true, cost: "high" },
        { id: "e2", text: "프로그램 연속 유입", met: true, cost: "medium" },
        { id: "e3", text: "호가 잔량비 개선", met: false, cost: "low" },
      ],
    };
    usePhoneAlertsStore.setState({ records: [record] });

    renderAlertsScreen();
    expect(screen.getByText("삼성전자")).toBeTruthy();
    expect(screen.getByText("▼ 1.25%")).toBeTruthy();
    expect(screen.getByText("조용한 시간")).toBeTruthy();
    expect(screen.getByText("모의")).toBeTruthy();
    expect(screen.getByText("고래 순매수 50억 돌파")).toBeTruthy();
    expect(screen.getByText("높음")).toBeTruthy();
    expect(screen.getByText("중간")).toBeTruthy();
    expect(screen.getByText("낮음")).toBeTruthy();
  });

  it("조용한 시간과 조건식별 알림 끄기가 localStorage에 저장되고 진입 기록에 반영된다", () => {
    renderAlertsScreen({ section: "rules" });

    const screenSwitch = screen.getByRole("switch", { name: "거래량 돌파 알림" });
    expect(screenSwitch.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screenSwitch);
    expect(screenSwitch.getAttribute("aria-checked")).toBe("false");

    const quietSwitch = screen.getByRole("switch", { name: "조용한 시간" });
    fireEvent.click(quietSwitch);
    expect(quietSwitch.getAttribute("aria-checked")).toBe("true");

    const startInput = screen.getByLabelText("조용한 시간 시작");
    fireEvent.change(startInput, { target: { value: "09:00" } });
    const endInput = screen.getByLabelText("조용한 시간 끝");
    fireEvent.change(endInput, { target: { value: "18:00" } });

    const savedSettings = window.localStorage.getItem(ALERT_SETTINGS_STORAGE_KEY);
    expect(savedSettings).not.toBeNull();
    expect(savedSettings).toContain("scr-alpha");
    expect(savedSettings).toContain('"enabled":true');

    const blocked = usePhoneAlertsStore.getState().recordScreenerEntries({
      screenId: SCREEN_A.id,
      screenName: SCREEN_A.name,
      enteredRows: [makeRow("005930", "삼성전자")],
      nowMs: Date.parse("2026-11-09T10:00:00+09:00"),
    });
    expect(blocked).toHaveLength(0);

    const quietRecord = usePhoneAlertsStore.getState().recordScreenerEntries({
      screenId: SCREEN_B.id,
      screenName: SCREEN_B.name,
      enteredRows: [makeRow("000660", "SK하이닉스")],
      nowMs: Date.parse("2026-11-09T10:00:00+09:00"),
    });
    expect(quietRecord).toHaveLength(1);
    expect(quietRecord[0]?.quiet).toBe(true);
    expect(window.localStorage.getItem(ALERT_HISTORY_STORAGE_KEY)).toContain("000660");
  });

  it("브라우저 알림 권한은 탭 방문만으로 묻지 않고 사용자가 스위치를 누를 때만 요청한다", async () => {
    let permission: NotificationPermission = "default";
    const requestPermission = vi.fn(async (): Promise<NotificationPermission> => {
      permission = "granted";
      return "granted";
    });
    class FakeNotification {
      static get permission(): NotificationPermission {
        return permission;
      }
      static requestPermission = requestPermission;
    }
    vi.stubGlobal("Notification", FakeNotification);

    renderAlertsScreen({ section: "inbox" });
    expect(requestPermission).toHaveBeenCalledTimes(0);

    fireEvent.click(screen.getByRole("tab", { name: /내 규칙/ }));
    expect(requestPermission).toHaveBeenCalledTimes(0);

    const browserSwitch = screen.getByRole("switch", { name: "브라우저 알림" });
    expect(browserSwitch.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(browserSwitch);

    await waitFor(() => {
      expect(requestPermission).toHaveBeenCalledTimes(1);
      expect(browserSwitch.getAttribute("aria-checked")).toBe("true");
    });
    expect(window.localStorage.getItem(ENTRY_ALERT_STORAGE_KEY)).toContain('"browser":true');
  });

  it("100건 이력에서도 VirtualList가 30줄 이하만 그리고 marketSocket 구독은 0이다", () => {
    const subSpy = vi.spyOn(marketSocket, "subscribe");
    const feedSpy = vi.spyOn(marketSocket, "subscribeFeed");
    const watchSpy = vi.spyOn(marketSocket, "setWatch");
    const now = Date.now();
    const many: AlertRecord[] = Array.from({ length: 100 }, (_, index) => ({
      id: `seed-${index}`,
      symbol: `10${String(index).padStart(4, "0")}`,
      symbolName: `가상종목${index}`,
      changeRate: index % 2 === 0 ? 1.5 : -0.8,
      close: 10_000 + index * 100,
      triggeredAtMs: now - index * 1_000,
      read: false,
      quiet: false,
      source: { kind: "screener_entry", screenId: "scr-alpha", screenName: "거래량 돌파" },
      evidence: [],
    }));
    usePhoneAlertsStore.setState({ records: many });

    const { container } = renderAlertsScreen();
    expect(subSpy).toHaveBeenCalledTimes(0);
    expect(feedSpy).toHaveBeenCalledTimes(0);
    expect(watchSpy).toHaveBeenCalledTimes(0);
    subSpy.mockRestore();
    feedSpy.mockRestore();
    watchSpy.mockRestore();

    const vlist = container.querySelector("[data-rendered-rows]");
    expect(vlist).not.toBeNull();
    const renderedRows = Number(vlist?.getAttribute("data-rendered-rows") ?? "0");
    expect(renderedRows).toBeGreaterThan(0);
    expect(renderedRows).toBeLessThanOrEqual(30);
  });
});
