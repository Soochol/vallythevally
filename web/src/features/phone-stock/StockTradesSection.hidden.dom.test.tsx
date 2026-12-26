// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { FeedClientMessage } from "../../api/generated/contract/FeedClientMessage";
import type { FeedFrame } from "../../api/generated/contract/FeedFrame";
import type { TradePrint } from "../../api/generated/contract/TradePrint";
import { useServerClock } from "../../api/serverClock";
import { HubFeed } from "../../feed/client";
import { encodeFeedFrame } from "../../feed/frame";
import { FeedHub, type HubSocketEvents, type TabPort } from "../../feed/hub";
import { hubFeedRoute } from "../../feed/hubRoutes";
import { RECENT_PRINTS, TAB_HEARTBEAT_MS, type WorkerMessage } from "../../feed/protocol";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { marketSocket } from "../../stores/realtime";
import { useUiStore } from "../../stores/ui";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { installPhoneSurfaceHooks, resetReplayStores, unpointAllForTest } from "../../test/replayFixtures";
import { createScreenRegistry, PhoneShell, usePhoneShellStore } from "../phone-shell";

vi.mock("./PhoneStockChart", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./PhoneStockChart")>();
  return { ...actual, PhoneStockChart: () => null };
});

import PhoneStockScreen from "./screen";

const START = Date.parse("2026-12-15T13:06:00+09:00");
const SYMBOL = "005930" as SymbolCode;

const CONNECTED_LINK: KiwoomLinkStatus = {
  environment: "real",
  state: "connected",
  atStart: "connects",
  keySource: "file",
  appKeyTail: "7Z2D",
  credentialId: null,
  tokenExpiresAt: null,
  message: "연결됨",
  problem: null,
  step: null,
  retryAt: null,
  needsAcknowledgement: false,
  registeredIp: null,
  realtimeRegistered: 1,
  symbolCount: 100,
};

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

function setupTradesHub() {
  let now = START;
  let on: HubSocketEvents | null = null;
  let seq = 0;
  let epoch = 9;
  let subscribed = false;
  let idleSince: number | null = null;
  let unsubscribeCount = 0;
  let history: TradePrint[] = [];

  const sendBinary = (frame: FeedFrame) => {
    const bytes = encodeFeedFrame(frame);
    on!.binary(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  };

  const evictIfIdle = () => {
    if (!subscribed && idleSince !== null && now - idleSince > 30_000) {
      epoch++;
      idleSince = null;
      seq = 0;
      history = [];
    }
  };

  const hub = new FeedHub({
    random: () => 0,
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
              symbolId: 6,
              epoch,
            }),
          );
          if (history.length > 0) {
            sendBinary({
              kind: "snapshot",
              venue: "combined",
              symbol: 6,
              sequence: seq,
              body: { channel: "trades", data: history.slice(-RECENT_PRINTS) },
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
    async () => ({ url: "ws://hub.test", ticket: "t", holder: "account" }),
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

  const emitTrade = (price: number, quantity: number, side: "buy" | "sell" = "buy") => {
    evictIfIdle();
    seq++;
    const print: TradePrint = {
      atMs: now,
      price,
      quantity,
      side,
      venue: "krx",
    };
    history.push(print);
    if (subscribed) {
      sendBinary({
        kind: "delta",
        venue: "combined",
        symbol: 6,
        sequence: seq,
        body: { channel: "trades", data: [print] },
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
    emitTrade,
    advance,
    getUnsubscribeCount: () => unsubscribeCount,
  };
}

function renderStockTrades() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const registry = createScreenRegistry({
    "../phone-stock/screen.tsx": async () => ({ default: PhoneStockScreen }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/?screen=stock&code=${SYMBOL}&section=trades`]}>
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
  useUiStore.setState({ prefs: DEFAULT_UI_PREFS });
  useKiwoomLinkStore.setState({ status: CONNECTED_LINK });
  usePhoneShellStore.setState({ symbol: SYMBOL });
  unpointAllForTest();
  resetReplayStores();
});

resetDomAfterEach();
installPhoneSurfaceHooks();

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
  marketSocket.routeFeeds(null);
  useKiwoomLinkStore.setState({ status: null });
  if (originalVisibilityState) {
    Object.defineProperty(document, "visibilityState", originalVisibilityState);
  } else {
    delete (document as { visibilityState?: unknown }).visibilityState;
  }
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("휴대폰 체결 구획 가린 탭 검증", () => {
  test("탭을 50초 가린 동안 들어온 체결이 모두 표시되고 복귀 시 추가 /trades 조회 없이 이어진다", async () => {
    let tradesFetches = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes(`/api/symbols/${SYMBOL}/trades`)) {
          tradesFetches++;
          return jsonResponse({
            symbol: SYMBOL,
            venue: "combined",
            trades: [{ time: "13:05:55", price: 70_000, quantity: 5, exchange: "krx" }],
            skippedRows: 0,
          });
        }
        return jsonResponse({}, 404);
      }),
    );

    const harness = setupTradesHub();
    renderStockTrades();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(screen.getByTestId("phone-book-trades").textContent).toContain("70,000");

    await act(async () => {
      harness.emitTrade(70_100, 10);
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(screen.getByTestId("phone-book-trades").textContent).toContain("70,100");

    const fetchesBeforeHide = tradesFetches;

    await act(async () => {
      setDocumentVisibility("hidden");
      await harness.advance(50, (second) => {
        if (second === 10) harness.emitTrade(70_200, 12);
        if (second === 25) harness.emitTrade(70_300, 15);
        if (second === 45) harness.emitTrade(70_400, 20);
      });
      setDocumentVisibility("visible");
      await vi.advanceTimersByTimeAsync(100);
    });

    const listText = screen.getByTestId("phone-book-trades").textContent ?? "";
    expect(listText).toContain("70,200");
    expect(listText).toContain("70,300");
    expect(listText).toContain("70,400");
    expect(tradesFetches).toBe(fetchesBeforeHide);
    expect(harness.getUnsubscribeCount()).toBe(0);
  });

  test("탭을 5초 넘게 가린 상태에서는 /trades/older 백필을 보내지 않고 복귀 후 백필을 실행한다", async () => {
    const olderCalls: string[] = [];
    const smallTrades = Array.from({ length: 500 }, (_, i) => ({
      time: `12:${String(Math.floor((500 - i) / 60)).padStart(2, "0")}:${String((500 - i) % 60).padStart(2, "0")}`,
      price: 70_000,
      quantity: 1,
      exchange: "krx" as const,
    }));

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("collectedOnly=1")) return jsonResponse({}, 404);
        if (url.includes(`/api/symbols/${SYMBOL}/trades/older`)) {
          olderCalls.push(url);
          return jsonResponse({
            symbol: SYMBOL,
            venue: "combined",
            coverage: "collected",
            trades: [{ time: "11:40:00", price: 70_900, quantity: 600, exchange: "krx" }],
            nextUntilSec: null,
            gaps: [],
          });
        }
        if (url.includes(`/api/symbols/${SYMBOL}/trades`)) {
          return jsonResponse({
            symbol: SYMBOL,
            venue: "combined",
            trades: smallTrades,
            skippedRows: 0,
          });
        }
        return jsonResponse({}, 404);
      }),
    );

    const harness = setupTradesHub();
    renderStockTrades();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(screen.getByTestId("phone-book-trades")).toBeTruthy();

    await act(async () => {
      setDocumentVisibility("hidden");
      await harness.advance(6);
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "3,000만 이상만" }));
      await harness.advance(2);
    });
    expect(olderCalls).toHaveLength(0);

    await act(async () => {
      setDocumentVisibility("visible");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });

    expect(olderCalls).toHaveLength(1);
    expect(olderCalls[0]).toContain("minWon=30000000");
    expect(screen.getByTestId("phone-book-trades").textContent).toContain("70,900");
  });

  test("체결 구획에서 정보 구획으로 전환하면 실시간 체결 구독을 즉시 해제한다", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes(`/api/symbols/${SYMBOL}/trades`)) {
          return jsonResponse({
            symbol: SYMBOL,
            venue: "combined",
            trades: [{ time: "13:05:55", price: 70_000, quantity: 5, exchange: "krx" }],
            skippedRows: 0,
          });
        }
        return jsonResponse({}, 404);
      }),
    );

    const harness = setupTradesHub();
    renderStockTrades();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(harness.hub.upstreamCount()).toBe(1);

    await act(async () => {
      fireEvent.click(screen.getByRole("tab", { name: "정보" }));
      await vi.advanceTimersByTimeAsync(50);
    });

    expect(harness.hub.upstreamCount()).toBe(0);
  });
});
