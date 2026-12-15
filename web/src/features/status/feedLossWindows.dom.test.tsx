// @vitest-environment happy-dom
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { createConnectedFeedHarness } from "../../feed/feedTestHarness";
import { hubFeedRoute } from "../../feed/hubRoutes";
import { type FeedEvent, MarketSocket } from "../../feed/marketSocket";
import { RECONNECT_DELAYS_MS, type StreamRef } from "../../feed/protocol";
import { windowId } from "../../layout/kinds";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { marketSocket } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { jsonResponse, renderWithProviders, stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { ProgramWindow } from "../program/ProgramWindow";
import { TradesWindow } from "../trades/TradesWindow";
import { useTradeTape } from "../trades/useTradeTape";

const CODE: SymbolCode = "005930";
const kst = (clock: string) => Date.parse(`2026-11-09T${clock}+09:00`);
const flushFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

resetDomAfterEach();
beforeEach(() => vi.useFakeTimers({ toFake: ["Date"] }));
afterEach(() => {
  marketSocket.routeFeeds(null);
  vi.useRealTimers();
});

function mountTape() {
  installDomShims();
  stubFetch(() => jsonResponse({ symbol: CODE, venue: "combined", trades: [], skippedRows: 0 }));
  let emit!: (event: FeedEvent) => void;
  const socket = new MarketSocket({ url: () => "ws://test/api/ws" });
  socket.serveWithoutSocket(1);
  socket.routeFeeds({ handles: () => true, subscribe: (_request, _sub, handler) => ((emit = handler), () => {}) });
  let tape!: ReturnType<typeof useTradeTape>;
  function Probe() {
    tape = useTradeTape(socket, CODE, "combined");
    return null;
  }
  const view = render(<Probe />);
  const reconnect = async (clock: string) => {
    vi.setSystemTime(kst(clock));
    const at = kst(clock) / 1000;
    await act(async () => {
      emit({ type: "feed_subscribed", sub: "s1", kind: "trades" });
      emit({ type: "resync" });
      emit({ type: "feed_link", sub: "s1", live: false, at });
      await flushFrame();
    });
  };
  const gaps = () => [...tape.state.pending, ...tape.state.head].filter((entry) => entry.kind === "gap");
  const send = async (clock: string, ...events: FeedEvent[]) => {
    vi.setSystemTime(kst(clock));
    await act(async () => {
      for (const event of events) emit(event);
      await flushFrame();
    });
  };
  return { reconnect, send, gaps, tape: () => tape, unmount: view.unmount };
}

const second = (clock: string) => clock.split(":").reduce((total, part) => total * 60 + Number(part), 0);
const lost = (clock: string): FeedEvent => ({ type: "feed_link", sub: "s1", live: false, at: kst(clock) / 1000 });
const restored = (clock: string): FeedEvent => ({ type: "feed_link", sub: "s1", live: true, at: kst(clock) / 1000 });

describe("개장에 걸친 끊김", () => {
  test.each([
    ["끊김 복구 알림", [restored("08:02:00")]],
    ["재구독과 resync", [{ type: "feed_subscribed", sub: "s1", kind: "trades" }, { type: "resync" }]],
    ["체결 수신", [{ type: "feed_trades", sub: "s1", seq: 1, trades: [{ t: kst("08:02:00") / 1000, price: 70_000, qty: 1, venue: null, strength: null }] }]],
  ] satisfies [string, FeedEvent[]][])("개장 전에 끊기고 개장 뒤 %s으로 이어지면 개장 시각부터의 끊김 줄이 남는다", async (_way, recovery) => {
    vi.setSystemTime(kst("07:59:59"));
    const r = mountTape();
    await r.send("07:59:59", lost("07:59:59"));
    expect(r.gaps()).toEqual([]);
    await r.send("08:02:00", ...recovery);
    expect(r.gaps()).toMatchObject([{ fromSecond: second("08:00:00"), toSecond: second("08:02:00") }]);
    r.unmount();
  });

  test("개장 전에 끊겼다 개장 전에 이어지면 끊김 줄이 없다", async () => {
    vi.setSystemTime(kst("07:50:00"));
    const r = mountTape();
    await r.send("07:50:00", lost("07:50:00"));
    await r.send("07:55:00", { type: "feed_subscribed", sub: "s1", kind: "trades" }, { type: "resync" });
    await r.send("08:02:00", restored("08:02:00"));
    expect(r.gaps()).toEqual([]);
    r.unmount();
  });
});

describe("장 밖 주기적 재접속", () => {
  test("체결 기록에 끊김 줄을 쌓지 않고 끊김을 보이지 않는다", async () => {
    vi.setSystemTime(kst("21:15:03"));
    const r = mountTape();
    for (const clock of ["21:15:03", "21:17:12", "21:19:50", "21:21:57"]) await r.reconnect(clock);
    expect(r.gaps()).toEqual([]);
    expect(r.tape().connected).toBe(true);
    expect(r.tape().downSince).toBeNull();
    r.unmount();
  });

  test("장중의 같은 순서는 끊김 줄과 끊김 상태를 남긴다", async () => {
    vi.setSystemTime(kst("10:15:03"));
    const r = mountTape();
    for (const clock of ["10:15:03", "10:17:12"]) await r.reconnect(clock);
    expect(r.gaps()).toHaveLength(3);
    expect(r.gaps()[0]).toMatchObject({ toSecond: null });
    expect(r.tape().connected).toBe(false);
    r.unmount();
  });
});

const TRADE_REF: StreamRef = { channel: "trades", venue: "combined", symbol: CODE };
const PROGRAM_REF: StreamRef = { channel: "program", venue: "combined", symbol: CODE };

const tradePrint = (atMs: number, price: number) => ({
  atMs,
  price,
  quantity: 5,
  side: "buy" as const,
  venue: "krx" as const,
});

const programRow = (atMs: number, netQty: number, netQtyChange: number) => ({
  atMs,
  price: 70_000,
  sellQty: 10,
  sellAmountMw: 1,
  buyQty: 10 + netQty,
  buyAmountMw: 2,
  netQty,
  netQtyChange,
  netAmountMw: 1,
  netAmountChangeMw: 1,
});

async function mountHubGapWindows(startClock: string) {
  let currentMs = kst(startClock);
  vi.setSystemTime(currentMs);
  stubFetch((call) => {
    if (call.pathname === `/api/symbols/${CODE}/program-trades`) {
      return { body: { symbol: CODE, date: "2026-11-09", skippedRows: 0, points: [] } };
    }
    if (call.pathname === `/api/symbols/${CODE}/trades`) {
      return { body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 } };
    }
    if (call.pathname === `/api/symbols/${CODE}`) {
      return { body: { code: CODE, name: "삼성전자", market: "kospi", listed: true, kind: "stock", nxtEnabled: true } };
    }
    if (call.pathname === "/api/quotes") {
      return { body: [] };
    }
    return { body: {} };
  });

  const harness = createConnectedFeedHarness({ now: currentMs });
  marketSocket.routeFeeds(hubFeedRoute(harness.feed));
  const cell = windowId("cell-0");
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useLayoutStore.getState().setSymbol(cell, { code: CODE });
  const programId = useLayoutStore.getState().openWindow("program", undefined, { link: null })!;
  const tradesId = useLayoutStore.getState().openWindow("trades", undefined, { link: null })!;
  useSelectionStore.setState({ activeCell: cell });

  const view = renderWithProviders(
    <>
      <ProgramWindow id={programId} />
      <TradesWindow id={tradesId} />
    </>,
  );

  await act(async () => {
    await harness.flush();
    harness.open();
    harness.reply({ type: "subscribed", ...TRADE_REF, symbolId: 1, epoch: 11 });
    harness.reply({ type: "subscribed", ...PROGRAM_REF, symbolId: 2, epoch: 11 });
    await flushFrame();
  });

  const setClock = (clock: string) => {
    const targetMs = kst(clock);
    const delta = targetMs - currentMs;
    currentMs = targetMs;
    vi.setSystemTime(currentMs);
    if (delta > 0) harness.advance(delta);
  };

  const step = async (clock: string, run: () => void | Promise<void>) => {
    await act(async () => {
      setClock(clock);
      await run();
      await flushFrame();
    });
  };

  const causesOf = (testId: "program-gap" | "trade-gap") =>
    screen.queryAllByTestId(testId).map((el) => el.getAttribute("data-cause"));

  return {
    harness,
    step,
    causesOf,
    cleanup: () => {
      view.client.clear();
      view.unmount();
    },
  };
}

describe("허브에서 DOM 끊김 줄까지 data-cause 전파", () => {
  test("source_interrupted, snapshot_resync, socket_close 세 원인이 프로그램과 체결 창의 data-cause로 정확히 남는다", async () => {
    const rig = await mountHubGapWindows("10:00:00");
    try {
      await rig.step("10:00:05", () => {
        rig.harness.push({ kind: "snapshot", venue: "combined", symbol: 1, sequence: 1, body: { channel: "trades", data: [tradePrint(kst("10:00:04"), 70_000)] } });
        rig.harness.push({ kind: "delta", venue: "combined", symbol: 1, sequence: 2, body: { channel: "trades", data: [tradePrint(kst("10:00:05"), 70_100)] } });
        rig.harness.push({ kind: "snapshot", venue: "combined", symbol: 2, sequence: 1, body: { channel: "program", data: [programRow(kst("10:00:04"), 10, 10)] } });
        rig.harness.push({ kind: "delta", venue: "combined", symbol: 2, sequence: 2, body: { channel: "program", data: [programRow(kst("10:00:05"), 20, 10)] } });
      });
      expect(rig.causesOf("program-gap")).toEqual([]);
      expect(rig.causesOf("trade-gap")).toEqual([]);

      await rig.step("10:01:00", () => {
        rig.harness.reply({ type: "source", channel: "trades", venue: "combined", symbolId: 1, state: "interrupted" });
        rig.harness.reply({ type: "source", channel: "program", venue: "combined", symbolId: 2, state: "interrupted" });
      });
      expect(rig.causesOf("program-gap")).toEqual(["source_interrupted"]);
      expect(rig.causesOf("trade-gap")).toEqual(["source_interrupted"]);

      await rig.step("10:01:10", () => {
        rig.harness.reply({ type: "source", channel: "trades", venue: "combined", symbolId: 1, state: "restored" });
        rig.harness.reply({ type: "source", channel: "program", venue: "combined", symbolId: 2, state: "restored" });
      });
      await rig.step("10:01:15", () => {
        rig.harness.push({ kind: "delta", venue: "combined", symbol: 1, sequence: 3, body: { channel: "trades", data: [tradePrint(kst("10:01:15"), 70_200)] } });
        rig.harness.push({ kind: "delta", venue: "combined", symbol: 2, sequence: 3, body: { channel: "program", data: [programRow(kst("10:01:15"), 35, 15)] } });
      });

      await rig.step("10:02:00", () => {
        rig.harness.push({ kind: "snapshot", venue: "combined", symbol: 1, sequence: 4, body: { channel: "trades", data: [tradePrint(kst("10:02:00"), 70_300)] } });
        rig.harness.push({ kind: "snapshot", venue: "combined", symbol: 2, sequence: 4, body: { channel: "program", data: [programRow(kst("10:02:00"), 50, 15)] } });
      });
      expect(rig.causesOf("program-gap")).toEqual(["snapshot_resync", "source_interrupted"]);
      expect(rig.causesOf("trade-gap")).toEqual(["snapshot_resync", "source_interrupted"]);

      await rig.step("10:02:15", () => {
        rig.harness.push({ kind: "delta", venue: "combined", symbol: 1, sequence: 5, body: { channel: "trades", data: [tradePrint(kst("10:02:15"), 70_400)] } });
        rig.harness.push({ kind: "delta", venue: "combined", symbol: 2, sequence: 5, body: { channel: "program", data: [programRow(kst("10:02:15"), 70, 20)] } });
      });

      await rig.step("10:03:00", () => {
        rig.harness.close(1006, "");
      });
      expect(rig.causesOf("program-gap")).toEqual(["socket_close", "snapshot_resync", "source_interrupted"]);
      expect(rig.causesOf("trade-gap")).toEqual(["socket_close", "snapshot_resync", "source_interrupted"]);

      await act(async () => {
        vi.setSystemTime(kst("10:03:00") + RECONNECT_DELAYS_MS[0]);
        rig.harness.advance(RECONNECT_DELAYS_MS[0]);
        await rig.harness.flush();
        rig.harness.open();
        rig.harness.reply({ type: "subscribed", ...TRADE_REF, symbolId: 3, epoch: 11 });
        rig.harness.reply({ type: "subscribed", ...PROGRAM_REF, symbolId: 4, epoch: 11 });
        rig.harness.push({ kind: "snapshot", venue: "combined", symbol: 3, sequence: 6, body: { channel: "trades", data: [tradePrint(kst("10:03:01"), 70_500)] } });
        rig.harness.push({ kind: "snapshot", venue: "combined", symbol: 4, sequence: 6, body: { channel: "program", data: [programRow(kst("10:03:01"), 90, 20)] } });
        await flushFrame();
      });
      expect(rig.causesOf("program-gap")).toEqual(["socket_close", "snapshot_resync", "source_interrupted"]);
      expect(rig.causesOf("trade-gap")).toEqual(["socket_close", "snapshot_resync", "source_interrupted"]);
    } finally {
      rig.cleanup();
    }
  });

  test.each(["socket_close", "source_interrupted"] as const)("개장 전 %s 끊김이 개장 뒤 이어지면 두 창 모두 원래 원인을 data-cause로 유지한다", async (cause) => {
    const rig = await mountHubGapWindows("07:59:00");
    try {
      await rig.step("07:59:10", () => {
        rig.harness.push({ kind: "snapshot", venue: "combined", symbol: 1, sequence: 1, body: { channel: "trades", data: [tradePrint(kst("07:59:05"), 70_000)] } });
        rig.harness.push({ kind: "delta", venue: "combined", symbol: 1, sequence: 2, body: { channel: "trades", data: [tradePrint(kst("07:59:10"), 70_100)] } });
        rig.harness.push({ kind: "snapshot", venue: "combined", symbol: 2, sequence: 1, body: { channel: "program", data: [programRow(kst("07:59:05"), 10, 10)] } });
        rig.harness.push({ kind: "delta", venue: "combined", symbol: 2, sequence: 2, body: { channel: "program", data: [programRow(kst("07:59:10"), 20, 10)] } });
      });

      await rig.step("07:59:50", () => {
        if (cause === "socket_close") {
          rig.harness.close(1006, "");
        } else {
          rig.harness.reply({ type: "source", channel: "trades", venue: "combined", symbolId: 1, state: "interrupted" });
          rig.harness.reply({ type: "source", channel: "program", venue: "combined", symbolId: 2, state: "interrupted" });
        }
      });
      expect(rig.causesOf("program-gap")).toEqual([]);
      expect(rig.causesOf("trade-gap")).toEqual([]);

      await rig.step("08:02:00", async () => {
        if (cause === "socket_close") {
          await rig.harness.flush();
          rig.harness.open();
          rig.harness.reply({ type: "subscribed", ...TRADE_REF, symbolId: 3, epoch: 11 });
          rig.harness.reply({ type: "subscribed", ...PROGRAM_REF, symbolId: 4, epoch: 11 });
        } else {
          rig.harness.reply({ type: "source", channel: "trades", venue: "combined", symbolId: 1, state: "restored" });
          rig.harness.reply({ type: "source", channel: "program", venue: "combined", symbolId: 2, state: "restored" });
        }
      });

      await waitFor(() => {
        expect(rig.causesOf("program-gap")).toEqual([cause]);
        expect(rig.causesOf("trade-gap")).toEqual([cause]);
      });
    } finally {
      rig.cleanup();
    }
  });
});
