// @vitest-environment happy-dom
import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { createConnectedFeedHarness } from "../../feed/feedTestHarness";
import { hubFeedRoute } from "../../feed/hubRoutes";
import { RECONNECT_DELAYS_MS, type StreamRef } from "../../feed/protocol";
import { windowId } from "../../layout/kinds";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { marketSocket } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { ProgramWindow } from "../program/ProgramWindow";
import { TradesWindow } from "../trades/TradesWindow";

const CODE: SymbolCode = "005930";
const kst = (clock: string) => Date.parse(`2026-11-09T${clock}+09:00`);
const flushFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

resetDomAfterEach();
beforeEach(() => vi.useFakeTimers({ toFake: ["Date"] }));
afterEach(() => {
  marketSocket.routeFeeds(null);
  vi.useRealTimers();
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

async function mountHubWindows(startClock: string) {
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

  const expectOnlyRows = (count: number) => {
    expect(screen.queryAllByTestId("trade-row")).toHaveLength(count);
    expect(screen.queryAllByTestId("program-row")).toHaveLength(count);
    expect(screen.queryByTestId("trade-gap")).toBeNull();
    expect(screen.queryByTestId("program-gap")).toBeNull();
    expect(screen.queryByText(/끊김/)).toBeNull();
  };

  return {
    harness,
    step,
    expectOnlyRows,
    cleanup: () => {
      view.client.clear();
      view.unmount();
    },
  };
}

test("장중에 원천이 멈추거나 스냅샷이 이어지지 않거나 소켓이 끊겨도 체결과 프로그램 창은 체결 줄만 보인다", async () => {
  const rig = await mountHubWindows("10:00:00");
  const push = (kind: "snapshot" | "delta", sequence: number, clock: string, netQty: number, symbols: readonly [number, number] = [1, 2]) => {
    rig.harness.push({ kind, venue: "combined", symbol: symbols[0], sequence, body: { channel: "trades", data: [tradePrint(kst(clock), 70_000 + netQty)] } });
    rig.harness.push({ kind, venue: "combined", symbol: symbols[1], sequence, body: { channel: "program", data: [programRow(kst(clock), netQty, 10)] } });
  };
  const source = (state: "interrupted" | "restored") => {
    rig.harness.reply({ type: "source", channel: "trades", venue: "combined", symbolId: 1, state });
    rig.harness.reply({ type: "source", channel: "program", venue: "combined", symbolId: 2, state });
  };
  try {
    await rig.step("10:00:05", () => {
      push("snapshot", 1, "10:00:04", 10);
      push("delta", 2, "10:00:05", 20);
    });
    rig.expectOnlyRows(1);

    await rig.step("10:01:00", () => source("interrupted"));
    rig.expectOnlyRows(1);
    await rig.step("10:01:10", () => source("restored"));
    await rig.step("10:01:15", () => push("delta", 3, "10:01:15", 30));
    rig.expectOnlyRows(2);

    await rig.step("10:02:00", () => push("snapshot", 4, "10:02:00", 40));
    await rig.step("10:02:15", () => push("delta", 5, "10:02:15", 50));
    rig.expectOnlyRows(3);

    await rig.step("10:03:00", () => rig.harness.close(1006, ""));
    rig.expectOnlyRows(3);
    await act(async () => {
      vi.setSystemTime(kst("10:03:00") + RECONNECT_DELAYS_MS[0]);
      rig.harness.advance(RECONNECT_DELAYS_MS[0]);
      await rig.harness.flush();
      rig.harness.open();
      rig.harness.reply({ type: "subscribed", ...TRADE_REF, symbolId: 3, epoch: 11 });
      rig.harness.reply({ type: "subscribed", ...PROGRAM_REF, symbolId: 4, epoch: 11 });
      push("snapshot", 6, "10:03:01", 60, [3, 4]);
      push("delta", 7, "10:03:02", 70, [3, 4]);
      await flushFrame();
    });
    rig.expectOnlyRows(4);
  } finally {
    rig.cleanup();
  }
});
