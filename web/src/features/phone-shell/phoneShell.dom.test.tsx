// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useCallback } from "react";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useScreenerStore } from "../../stores/screener";
import { useSelectionStore } from "../../stores/selection";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { usePhoneAlertsStore } from "../phone-alerts/alertStore";
import {
  createScreenRegistry,
  PHONE_VISIBILITY_GRACE_MS,
  type PhoneScreenProps,
  PhoneShell,
  PhoneShellHeader,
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
  useSelectionStore.setState({ dialog: null });
  usePhoneShellStore.setState({ unreadAlerts: 0, symbol: "005930", lastTab: "home" });
  usePhoneAlertsStore.setState({ records: [], disabledScreenIds: [] });
  useScreenerStore.setState({ runs: {} });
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

describe("PhoneShell DOM 동작과 구독 수 상한", () => {
  it("탭 전환 시 숨긴 화면은 DOM에 남기되 구독 수를 0으로 끊고, 파일 없는 탭은 준비 중입니다를 보인다", async () => {
    const activeSubs = { home: 0, watch: 0 };
    const subEvents: string[] = [];

    const HomeScreen = ({ scrollRef, onOpenSearch }: PhoneScreenProps) => {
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
          <PhoneShellHeader title="홈" onOpenSearch={onOpenSearch} />
          <div ref={scrollRef} data-testid="home-scroll">홈 본문</div>
        </div>
      );
    };

    const WatchScreen = ({ scrollRef, onOpenSearch }: PhoneScreenProps) => {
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
          <PhoneShellHeader title="관심" onOpenSearch={onOpenSearch} />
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
    expect(activeSubs).toEqual({ home: 1, watch: 0 });

    const nav = screen.getByRole("navigation", { name: "휴대폰 탭" });
    expect(nav.querySelectorAll("button")).toHaveLength(5);

    fireEvent.click(nav.querySelector("[data-phone-tab='watch']")!);
    await waitFor(() => expect(screen.getByText("관심 본문")).toBeTruthy());
    expect(activeSubs).toEqual({ home: 0, watch: 1 });
    expect(container.querySelector("[data-phone-pane='home']")?.hasAttribute("hidden")).toBe(true);

    fireEvent.click(nav.querySelector("[data-phone-tab='alerts']")!);
    await waitFor(() => expect(screen.getByText("준비 중입니다")).toBeTruthy());
    expect(activeSubs).toEqual({ home: 0, watch: 0 });

    expect(subEvents).toEqual(["sub:home", "unsub:home", "sub:watch", "unsub:watch"]);
  });

  it("화면이 숨겨진 뒤 5초가 지나면 구독이 0이 되고 복귀 시 다시 잇는다", async () => {
    let activeCount = 0;
    let seenResumeCount = 0;

    const HomeScreen = ({ scrollRef, onOpenSearch }: PhoneScreenProps) => {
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
          <PhoneShellHeader title="홈" onOpenSearch={onOpenSearch} />
          <div ref={scrollRef}>홈 가시성</div>
        </div>
      );
    };

    const registry = createScreenRegistry({
      "../phone-home/screen.tsx": async () => ({ default: HomeScreen }),
    });

    render(
      <MemoryRouter initialEntries={["/?tab=home"]}>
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

  it("탐색 탭을 다시 누르면 검색이 열리고, 활성 탭을 다시 누르면 맨 위로 이동하며, 알림 점이 표시된다", async () => {
    const scrollTo = vi.fn();
    const HomeScreen = ({ scrollRef, onOpenSearch }: PhoneScreenProps) => (
      <div className="phone-shell-screen">
        <PhoneShellHeader title="홈" onOpenSearch={onOpenSearch} />
        <div
          ref={(node) => {
            scrollRef.current = node;
            if (node) node.scrollTo = scrollTo;
          }}
        >
          홈 스크롤
        </div>
      </div>
    );

    usePhoneShellStore.setState({ unreadAlerts: 2 });
    const registry = createScreenRegistry({
      "../phone-home/screen.tsx": async () => ({ default: HomeScreen }),
    });

    const { container } = render(
      <MemoryRouter initialEntries={["/?tab=home"]}>
        <PhoneShell page="workspace" registry={registry} />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByText("홈 스크롤")).toBeTruthy());
    expect(container.querySelector("[data-unread-dot='true']")).toBeTruthy();

    const nav = screen.getByRole("navigation", { name: "휴대폰 탭" });
    fireEvent.click(nav.querySelector("[data-phone-tab='home']")!);
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });

    fireEvent.click(nav.querySelector("[data-phone-tab='explore']")!);
    expect(useSelectionStore.getState().dialog).toBeNull();
    fireEvent.click(nav.querySelector("[data-phone-tab='explore']")!);
    expect(useSelectionStore.getState().dialog).toEqual({ kind: "search", purpose: "open" });
  });

  it("랜딩 페이지(page=home)에서는 하단 탭 줄을 보이지 않는다", () => {
    const registry = createScreenRegistry({});
    render(
      <MemoryRouter initialEntries={["/home"]}>
        <PhoneShell page="home" registry={registry} />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("navigation", { name: "휴대폰 탭" })).toBeNull();
  });

  it("알림 탭을 열기 전에 발생한 스크리너 진입도 기록되고 읽지 않은 점에 반영된다", () => {
    const screenDef = {
      id: "scr-pre-open",
      name: "사전 진입 감시",
      markets: [],
      exclude: [],
      conditions: [{ kind: "new_high" as const, period: "D" as const, recentBars: 5, field: "high" as const, n: 20 }],
    };
    const makeRow = (symbol: string, name: string) => ({
      symbol,
      name,
      close: 50_000,
      changeRate: 3.1,
      matchedDate: "2026-11-09",
      latestBarDate: "2026-11-09",
      provisional: false,
    });
    const makeResult = (rows: ReturnType<typeof makeRow>[]) => ({
      asOf: "2026-11-09",
      collectionStartedAt: 1_794_186_000,
      collectionCompletedAt: 1_794_186_010,
      missingSummary: 0,
      universe: 2_000,
      excluded: { listedTooShort: 0, historyShort: 0, unconfirmed: 0 },
      rows,
    });

    const registry = createScreenRegistry({});
    const { container } = render(
      <MemoryRouter initialEntries={["/?tab=home"]}>
        <PhoneShell page="workspace" registry={registry} />
      </MemoryRouter>,
    );

    expect(container.querySelector("[data-unread-dot='false']")).toBeTruthy();

    act(() => {
      useScreenerStore.getState().beginLivePoll(screenDef);
      useScreenerStore.getState().recordLiveResult(screenDef, makeResult([makeRow("005930", "삼성전자")]));
      useScreenerStore.getState().beginLivePoll(screenDef);
      useScreenerStore
        .getState()
        .recordLiveResult(screenDef, makeResult([makeRow("005930", "삼성전자"), makeRow("000660", "SK하이닉스")]));
    });

    expect(usePhoneAlertsStore.getState().records).toHaveLength(1);
    expect(usePhoneAlertsStore.getState().records[0]?.symbol).toBe("000660");
    expect(container.querySelector("[data-unread-dot='true']")).toBeTruthy();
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
});
