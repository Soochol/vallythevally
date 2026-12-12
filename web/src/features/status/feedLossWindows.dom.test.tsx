// @vitest-environment happy-dom
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { type FeedEvent, MarketSocket } from "../../feed/marketSocket";
import { jsonResponse, stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { useTradeTape } from "../trades/useTradeTape";

const CODE: SymbolCode = "005930";
const kst = (clock: string) => Date.parse(`2026-11-09T${clock}+09:00`);
const flushFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

resetDomAfterEach();
beforeEach(() => vi.useFakeTimers({ toFake: ["Date"] }));
afterEach(() => vi.useRealTimers());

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
