// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { BrokerDay } from "../../api/generated/BrokerDay";
import type { FeedBrokers } from "../../api/generated/FeedBrokers";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { BrokersState } from "../../api/generated/contract/BrokersState";
import type { FeedClientMessage } from "../../api/generated/contract/FeedClientMessage";
import type { FeedFrame } from "../../api/generated/contract/FeedFrame";
import { useServerClock } from "../../api/serverClock";
import { HubFeed } from "../../feed/client";
import { encodeFeedFrame } from "../../feed/frame";
import { FeedHub, type HubSocketEvents, type TabPort } from "../../feed/hub";
import { hubFeedRoute } from "../../feed/hubRoutes";
import { TAB_HEARTBEAT_MS, type WorkerMessage } from "../../feed/protocol";
import { marketSocket } from "../../stores/realtime";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { createScreenRegistry, PhoneShell, usePhoneShellStore } from "../phone-shell";
import PhoneFlowScreen from "./screen";

const START = Date.parse("2026-12-15T13:06:00+09:00");
const SYMBOL = "005930" as SymbolCode;

let originalVisibilityState: PropertyDescriptor | undefined;
const cleanups: (() => void)[] = [];

function setDocumentVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: state,
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function setupBrokersHub() {
  let now = START;
  let on: HubSocketEvents | null = null;
  let seq = 0;
  let epoch = 7;
  let subscribed = false;
  let idleSince: number | null = null;
  let unsubscribeCount = 0;
  let latestState: BrokersState | null = null;

  const sendBinary = (frame: FeedFrame) => {
    const bytes = encodeFeedFrame(frame);
    on!.binary(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  };

  const evictIfIdle = () => {
    if (!subscribed && idleSince !== null && now - idleSince > 30_000) {
      epoch++;
      idleSince = null;
      seq = 0;
      latestState = null;
    }
  };

  const hub = new FeedHub({
    connect: (_url, events) => {
      on = events;
      queueMicrotask(() => events.open());
      return {
        send: (text) => {
          const message = JSON.parse(text) as FeedClientMessage;
          evictIfIdle();
          if (message.type === "unsubscribe") {
            subscribed = false;
            idleSince = now;
            unsubscribeCount++;
            return;
          }
          subscribed = true;
          idleSince = null;
          on!.text(
            JSON.stringify({
              type: "subscribed",
              channel: message.channel,
              venue: message.venue,
              symbol: message.symbol,
              symbolId: 5,
              epoch,
            }),
          );
          if (latestState !== null) {
            sendBinary({
              kind: "snapshot",
              venue: "combined",
              symbol: 5,
              sequence: seq,
              body: { channel: "brokers", data: latestState },
            });
          }
        },
        close: () => {},
      };
    },
    now: () => now,
    later: (run, ms) => {
      const id = setTimeout(run, ms);
      return () => clearTimeout(id);
    },
  });

  let toTab: (message: WorkerMessage) => void = () => {};
  const port: TabPort = { post: (message) => toTab(message) };
  const visListeners: (() => void)[] = [];
  let heartbeat = () => {};

  const hubFeed = new HubFeed(
    { post: (message) => hub.receive(port, message), listen: (handler) => void (toTab = handler) },
    async () => ({ url: "ws://hub.test", ticket: "t" }),
    {
      visible: () => document.visibilityState === "visible",
      onChange: (handler) => {
        visListeners.push(handler);
        document.addEventListener("visibilitychange", handler);
      },
      onLeave: () => {},
      every: (run) => {
        heartbeat = run;
      },
    },
  );
  marketSocket.routeFeeds(hubFeedRoute(hubFeed));

  const emitBrokers = (state: Omit<BrokersState, "atMs">) => {
    evictIfIdle();
    seq++;
    const full: BrokersState = { atMs: now, ...state };
    latestState = full;
    if (subscribed) {
      sendBinary({
        kind: "delta",
        venue: "combined",
        symbol: 5,
        sequence: seq,
        body: { channel: "brokers", data: full },
      });
    }
  };

  const advance = async (seconds: number, onTick?: (second: number) => void) => {
    for (let s = 1; s <= seconds; s++) {
      now += 1000;
      await vi.advanceTimersByTimeAsync(1000);
      onTick?.(s);
      if (s % (TAB_HEARTBEAT_MS / 1000) === 0) {
        heartbeat();
        hub.sweep();
      }
    }
  };

  cleanups.push(() => {
    for (const handler of visListeners) document.removeEventListener("visibilitychange", handler);
  });

  return {
    hub,
    emitBrokers,
    advance,
    getUnsubscribeCount: () => unsubscribeCount,
  };
}

function renderFlowBrokers() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const registry = createScreenRegistry({
    "../phone-flow/screen.tsx": async () => ({ default: PhoneFlowScreen }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/?screen=flow&section=brokers"]}>
        <PhoneShell page="workspace" registry={registry} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  originalVisibilityState = Object.getOwnPropertyDescriptor(document, "visibilityState");
  installDomShims();
  vi.useFakeTimers();
  vi.setSystemTime(START);
  setDocumentVisibility("visible");
  useServerClock.setState({ serverTimeOrigin: null });
  usePhoneShellStore.setState({ symbol: SYMBOL });
});

resetDomAfterEach();

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
  marketSocket.routeFeeds(null);
  if (originalVisibilityState) {
    Object.defineProperty(document, "visibilityState", originalVisibilityState);
  } else {
    delete (document as { visibilityState?: unknown }).visibilityState;
  }
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("휴대폰 거래원 화면 가린 탭 검증", () => {
  test("실시간 폴백 모드에서 탭을 50초 가려도 구독이 유지되고 복귀 시 로딩 초기화 없이 최신 외국계 순매수와 상위 창구를 표시한다", async () => {
    const emptyBrokerDay: BrokerDay = {
      symbol: SYMBOL,
      date: "20261215",
      source: "none",
      snapshots: [],
      gaps: [],
      live: false,
      cursor: "",
      reset: false,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("/brokers")) return jsonResponse(emptyBrokerDay);
        if (url.includes("/bars")) {
          return jsonResponse({ symbol: SYMBOL, venue: "combined", period: "1m", bars: [], current: null, nextBefore: null, seq: null });
        }
        return jsonResponse({}, 404);
      }),
    );

    const harness = setupBrokersHub();
    renderFlowBrokers();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(screen.getByTestId("flow-brokers-section")).toBeTruthy();

    await act(async () => {
      harness.emitBrokers({
        sells: [{ code: "030", name: "키움증권", cumulativeQty: 1_000, changeQty: 1_000 }],
        buys: [{ code: "036", name: "JP모간", cumulativeQty: 2_000, changeQty: 2_000 }],
        foreignNet: 2_000,
        foreignChange: 2_000,
      });
      await vi.advanceTimersByTimeAsync(50);
    });

    const foreignKpi = () => screen.getByTestId("flow-brokers-kpis").querySelector('[data-kpi="foreignNet"]')?.textContent ?? "";
    expect(foreignKpi()).toContain("▲ +2.0천");
    expect(screen.getByTestId("flow-brokers-mirror").textContent).toContain("JP모간");

    await act(async () => {
      setDocumentVisibility("hidden");
      await harness.advance(50, (second) => {
        if (second % 5 === 0) {
          const buyQty = 2_000 + second * 100;
          harness.emitBrokers({
            sells: [{ code: "030", name: "키움증권", cumulativeQty: 1_000 + second * 50, changeQty: 250 }],
            buys: [
              { code: "036", name: "JP모간", cumulativeQty: buyQty, changeQty: 500 },
              { code: "042", name: "골드만", cumulativeQty: 3_000, changeQty: 500 },
            ],
            foreignNet: buyQty + 3_000,
            foreignChange: 500,
          });
        }
      });
      setDocumentVisibility("visible");
      await vi.advanceTimersByTimeAsync(100);
    });

    expect(harness.getUnsubscribeCount()).toBe(0);
    expect(screen.queryByRole("status", { name: "거래원 자료를 불러오는 중입니다" })).toBeNull();
    expect(foreignKpi()).toContain("▲ +10.0천");
    const mirrorText = screen.getByTestId("flow-brokers-mirror").textContent ?? "";
    expect(mirrorText).toContain("JP모간");
    expect(mirrorText).toContain("골드만");
    expect(mirrorText).toContain("키움증권");
  });

  test("수집 모드에서 탭을 5초 넘게 가리면 REST 폴링이 멈추고 기존 창구를 유지하며 복귀 시 커서 증분 폴링을 재개한다", async () => {
    const brokerRequests: string[] = [];
    const initialSnapshot: FeedBrokers = {
      t: Math.floor(START / 1000),
      sells: [{ code: "030", name: "키움증권", qty: 1_000, qtyChange: 1_000 }],
      buys: [{ code: "036", name: "JP모간", qty: 1_500, qtyChange: 1_500 }],
      foreignEstNetQty: 1_500,
      foreignEstNetChange: 1_500,
    };
    const updatedSnapshot: FeedBrokers = {
      t: Math.floor(START / 1000) + 15,
      sells: [{ code: "030", name: "키움증권", qty: 2_000, qtyChange: 1_000 }],
      buys: [{ code: "036", name: "JP모간", qty: 4_500, qtyChange: 3_000 }],
      foreignEstNetQty: 4_500,
      foreignEstNetChange: 3_000,
    };
    let resumedAfterHidden = false;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("/brokers")) {
          brokerRequests.push(url);
          const parsed = new URL(url, "http://localhost");
          const after = parsed.searchParams.get("after");
          if (after === "c1" && resumedAfterHidden) {
            const reply: BrokerDay = {
              symbol: SYMBOL,
              date: "20261215",
              source: "flow",
              snapshots: [updatedSnapshot],
              gaps: [],
              live: true,
              cursor: "c2",
              reset: false,
            };
            return jsonResponse(reply);
          }
          const reply: BrokerDay = {
            symbol: SYMBOL,
            date: "20261215",
            source: "flow",
            snapshots: after ? [] : [initialSnapshot],
            gaps: [],
            live: true,
            cursor: after === "c2" ? "c2" : "c1",
            reset: false,
          };
          return jsonResponse(reply);
        }
        if (url.includes("/bars")) {
          return jsonResponse({ symbol: SYMBOL, venue: "combined", period: "1m", bars: [], current: null, nextBefore: null, seq: null });
        }
        return jsonResponse({}, 404);
      }),
    );

    renderFlowBrokers();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    const foreignKpi = () => screen.getByTestId("flow-brokers-kpis").querySelector('[data-kpi="foreignNet"]')?.textContent ?? "";
    expect(foreignKpi()).toContain("▲ +1.5천");
    expect(screen.getByTestId("flow-brokers-mirror").textContent).toContain("JP모간");

    const countBeforeHide = brokerRequests.length;
    await act(async () => {
      setDocumentVisibility("hidden");
      await vi.advanceTimersByTimeAsync(12_000);
    });

    expect(brokerRequests.length).toBe(countBeforeHide);
    expect(screen.getByTestId("flow-brokers-mirror").textContent).toContain("JP모간");
    expect(screen.queryByRole("status", { name: "거래원 자료를 불러오는 중입니다" })).toBeNull();

    resumedAfterHidden = true;
    await act(async () => {
      setDocumentVisibility("visible");
      await vi.advanceTimersByTimeAsync(100);
    });

    const resumedCalls = brokerRequests.slice(countBeforeHide);
    expect(resumedCalls.some((url) => url.includes("after=c1"))).toBe(true);
    expect(foreignKpi()).toContain("▲ +4.5천");
  });

  test("거래원 구획에서 투자자 구획으로 이동하면 실시간 거래원 구독을 즉시 해제한다", async () => {
    const emptyBrokerDay: BrokerDay = {
      symbol: SYMBOL,
      date: "20261215",
      source: "none",
      snapshots: [],
      gaps: [],
      live: false,
      cursor: "",
      reset: false,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("/brokers")) return jsonResponse(emptyBrokerDay);
        if (url.includes("/bars")) {
          return jsonResponse({ symbol: SYMBOL, venue: "combined", period: "1m", bars: [], current: null, nextBefore: null, seq: null });
        }
        return jsonResponse({}, 404);
      }),
    );

    const harness = setupBrokersHub();
    renderFlowBrokers();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(harness.hub.upstreamCount()).toBe(1);

    await act(async () => {
      fireEvent.click(screen.getByRole("tab", { name: "투자자" }));
      await vi.advanceTimersByTimeAsync(50);
    });

    expect(harness.hub.upstreamCount()).toBe(0);
  });
});
