// @vitest-environment happy-dom
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { FeedEvent, FeedRequest } from "../../api/socket";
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
  const socket = { subscribeFeed: (_request: FeedRequest, handler: (event: FeedEvent) => void) => ((emit = handler), () => {}) };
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
  return { reconnect, gaps, tape: () => tape, unmount: view.unmount };
}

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
