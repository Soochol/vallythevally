// @vitest-environment happy-dom
import { act, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { marketSocket } from "../../stores/realtime";
import { useServerClock } from "../../stores/serverClock";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { BASE, CODE, setupOrderEnv } from "../order/orderTestHarness";
import { resolveLadderMarket } from "./ladderMarket";
import { useInfoPager, useLadderMarket } from "./useLadderMarket";

vi.mock("./ladderMarket", async (importOriginal) => {
  const original = await importOriginal<typeof import("./ladderMarket")>();
  return { ...original, resolveLadderMarket: vi.fn(original.resolveLadderMarket) };
});

afterEach(() => {
  vi.useRealTimers();
  useServerClock.setState({ serverTimeOrigin: null });
  marketSocket.stop();
});

resetDomAfterEach();

async function mountAt(clock: string) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const nowMs = Date.parse(`2026-11-18T${clock}+09:00`);
  vi.setSystemTime(nowMs);
  useServerClock.setState({ serverTimeOrigin: nowMs - performance.now() });
  const env = setupOrderEnv();
  const renders = { count: 0 };
  function Probe() {
    const pager = useInfoPager();
    useLadderMarket(CODE, pager, false);
    renders.count += 1;
    return createElement("div", { "data-testid": "probe" });
  }
  const view = renderWithProviders(createElement(Probe));
  await screen.findByTestId("probe");
  await waitFor(() => expect(env.socket.subsOf("book", CODE).length).toBeGreaterThan(0));
  const serverSec = Math.floor(nowMs / 1000);
  const asks = Array.from({ length: 10 }, (_, i) => ({ price: BASE + 100 * (i + 1), qty: 50 + i }));
  const bids = Array.from({ length: 10 }, (_, i) => ({ price: BASE - 100 * i, qty: 80 + i }));
  await act(async () => {
    for (const sub of env.socket.subsOf("book", CODE)) {
      env.socket.emit({ type: "feed_book", sub, book: { t: serverSec, asks, bids, totalAskQty: 545, totalBidQty: 845, expected: null } });
    }
  });
  return { view, renders };
}

const resolveCalls = (): number => vi.mocked(resolveLadderMarket).mock.calls.length;

test("정규장 중 1분 동안 호가창은 사다리를 다시 계산하지도 다시 그리지도 않는다", async () => {
  const { view, renders } = await mountAt("10:00:00");
  const resolvedBefore = resolveCalls();
  const rendersBefore = renders.count;
  await act(async () => {
    vi.advanceTimersByTime(60_000);
  });
  expect(resolveCalls()).toBe(resolvedBefore);
  expect(renders.count).toBe(rendersBefore);
  view.client.clear();
  view.unmount();
});

test("동시호가 경계를 지날 때는 한 번 다시 계산한다", async () => {
  const { view, renders } = await mountAt("08:49:57");
  const resolvedBefore = resolveCalls();
  const rendersBefore = renders.count;
  await act(async () => {
    vi.advanceTimersByTime(2_000);
  });
  expect(resolveCalls()).toBe(resolvedBefore);
  await act(async () => {
    vi.advanceTimersByTime(2_000);
  });
  expect(resolveCalls()).toBe(resolvedBefore + 1);
  expect(renders.count).toBeGreaterThan(rendersBefore);
  view.client.clear();
  view.unmount();
});
