// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { FeedClientMessage } from "../../api/generated/contract/FeedClientMessage";
import type { FeedFrame } from "../../api/generated/contract/FeedFrame";
import type { ProgramRow } from "../../api/generated/contract/ProgramRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useServerClock } from "../../api/serverClock";
import { HubFeed } from "../../feed/client";
import { encodeFeedFrame } from "../../feed/frame";
import { FeedHub, type HubSocketEvents, type TabPort } from "../../feed/hub";
import { hubFeedRoute } from "../../feed/hubRoutes";
import { RECENT_PROGRAM_ROWS, TAB_HEARTBEAT_MS, type WorkerMessage } from "../../feed/protocol";
import { marketSocket } from "../../stores/realtime";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { createScreenRegistry, PhoneShell, usePhoneShellStore } from "../phone-shell";
import PhoneFlowScreen from "./screen";

const START = Date.parse("2026-12-15T13:06:00+09:00");
const SYMBOL = "005930" as SymbolCode;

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
  vi.useFakeTimers();
  vi.setSystemTime(START);
  setDocumentVisibility("visible");
  useServerClock.setState({ serverTimeOrigin: null });
  usePhoneShellStore.setState({ symbol: SYMBOL });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/program-trades")) {
        return new Response(JSON.stringify({ symbol: SYMBOL, date: "20261215", points: [], truncated: false }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.includes("/market-overview/flow/intraday")) {
        return new Response(JSON.stringify({ market: "kospi", points: [] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.includes("/market-overview/flow")) {
        return new Response(
          JSON.stringify({
            context: { market: "kospi", phase: "regular", receivedAt: Math.floor(START / 1000), source: "kiwoom" },
            period: "5",
            investors: { status: "ok", value: [] },
            program: { status: "ok", value: [] },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({}), { status: 404, headers: { "content-type": "application/json" } });
    }),
  );
});

resetDomAfterEach();

afterEach(() => {
  marketSocket.routeFeeds(null);
  if (originalVisibilityState) {
    Object.defineProperty(document, "visibilityState", originalVisibilityState);
  } else {
    delete (document as { visibilityState?: unknown }).visibilityState;
  }
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("휴대폰 프로그램 화면 가린 탭 검증", () => {
  test("탭을 50초 가렸다가 돌아와도 끊김 표시 없이 마지막 프로그램 값이 최신이다", async () => {
    let now = START;
    let on: HubSocketEvents | null = null;
    let seq = 0;
    let epoch = 11;
    let subscribed = false;
    let idleSince: number | null = null;
    let history: ProgramRow[] = [];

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
      connect: (_url, events) => {
        on = events;
        queueMicrotask(() => events.open());
        return {
          send: (text) => {
            const m = JSON.parse(text) as FeedClientMessage;
            evictIfIdle();
            if (m.type === "unsubscribe") {
              subscribed = false;
              idleSince = now;
              return;
            }
            subscribed = true;
            idleSince = null;
            on!.text(JSON.stringify({ type: "subscribed", channel: m.channel, venue: m.venue, symbol: m.symbol, symbolId: 4, epoch }));
            if (history.length > 0) {
              sendBinary({ kind: "snapshot", venue: "combined", symbol: 4, sequence: seq, body: { channel: "program", data: history.slice(-RECENT_PROGRAM_ROWS) } });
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

    let toTab: (m: WorkerMessage) => void = () => {};
    const port: TabPort = { post: (m) => toTab(m) };
    const visListeners: (() => void)[] = [];
    let heartbeat = () => {};
    const hubFeed = new HubFeed(
      { post: (m) => hub.receive(port, m), listen: (h) => void (toTab = h) },
      async () => ({ url: "ws://hub.test", ticket: "t" }),
      {
        visible: () => document.visibilityState === "visible",
        onChange: (h) => {
          visListeners.push(h);
          document.addEventListener("visibilitychange", h);
        },
        onLeave: () => {},
        every: (run) => {
          heartbeat = run;
        },
      },
    );
    marketSocket.routeFeeds(hubFeedRoute(hubFeed));

    const emitProgram = (netQty: number, netAmountMw: number) => {
      evictIfIdle();
      seq++;
      const row: ProgramRow = {
        atMs: now,
        price: 70_000,
        sellQty: 0,
        sellAmountMw: 0,
        buyQty: netQty,
        buyAmountMw: netAmountMw,
        netQty,
        netQtyChange: 100,
        netAmountMw,
        netAmountChangeMw: 10,
      };
      history.push(row);
      if (subscribed) {
        sendBinary({ kind: "delta", venue: "combined", symbol: 4, sequence: seq, body: { channel: "program", data: [row] } });
      }
    };

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const registry = createScreenRegistry({
      "../phone-flow/screen.tsx": async () => ({ default: PhoneFlowScreen }),
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/?screen=flow&section=program"]}>
          <PhoneShell page="workspace" registry={registry} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(screen.getByTestId("flow-program-section")).toBeTruthy();

    await act(async () => {
      emitProgram(1_000, 1_000);
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(screen.getByTestId("flow-program-active-symbol").textContent).toContain("+1,000주");
    expect(screen.getByTestId("flow-program-active-symbol").textContent).toContain("+10.00억원");

    await act(async () => {
      setDocumentVisibility("hidden");
      for (let s = 1; s <= 50; s++) {
        now += 1000;
        await vi.advanceTimersByTimeAsync(1000);
        if (s % 5 === 0) emitProgram(1_000 + s * 100, 1_000 + s * 100);
        if (s % (TAB_HEARTBEAT_MS / 1000) === 0) {
          heartbeat();
          hub.sweep();
        }
      }
      setDocumentVisibility("visible");
      await vi.advanceTimersByTimeAsync(100);
    });

    const banner = screen.getByTestId("flow-program-active-symbol").textContent ?? "";
    expect(banner).toContain("+6,000주");
    expect(banner).toContain("+60.00억원");
    expect(document.body.textContent ?? "").not.toContain("끊김");
    for (const h of visListeners) document.removeEventListener("visibilitychange", h);
  });
});
