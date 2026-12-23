// @vitest-environment happy-dom
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { HubEvent, StreamRef } from "../../feed/protocol";
import { windowId } from "../../layout/kinds";
import { liveExpected } from "../../stores/liveExpected";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { MarketHead } from "./MarketHead";

const at = (clock: string): number => Date.parse(`2026-11-27T${clock}+09:00`);

const open = new Map<(event: HubEvent) => void, StreamRef>();

const send = (channel: StreamRef["channel"], data: unknown) => act(async () => {
  for (const [handler, stream] of [...open]) {
    if (stream.channel === channel) handler({ type: "frame", stream, frame: { kind: "delta", venue: "combined", symbol: 0, sequence: 1, body: { channel, data } } } as HubEvent);
  }
  await vi.advanceTimersByTimeAsync(0);
});

beforeEach(() => {
  vi.useFakeTimers({ now: at("08:55:00") });
  stubFetch((call) => {
    if (call.pathname.endsWith("/day-summary")) {
      return { body: { symbol: call.pathname.split("/")[3], venue: "combined", price: 35_400, previousClose: 35_000, open: null, high: null, low: null, volume: 10, tradeValueWon: null, t: Date.parse("2026-11-26T15:30:00+09:00") / 1000 } };
    }
    return { body: { code: call.pathname.split("/")[3], name: "삼성전자", kind: "stock", market: "kospi", nxtEnabled: true } };
  });
  liveExpected.route({
    subscribe: (ref, handler) => {
      open.set(handler, ref);
      return () => void open.delete(handler);
    },
  });
});

afterEach(() => {
  cleanup();
  liveExpected.route(null);
  open.clear();
  vi.useRealTimers();
});

const price = () => screen.getByTestId("market-symbol-price");
const rate = () => document.querySelector(".mw-head-rate");

test.each([
  ["가격을 감추지 않는 머리", "005930", false, "35,400", "+1.14%"],
  ["가격을 감춘 머리", "000660", true, "-", null],
] as const)("%s는 동시호가에 예상체결가와 *를 보이고 첫 체결에 원래대로 돌아간다", async (_name, code, priceWithheld, before, beforeRate) => {
  renderWithProviders(<MarketHead windowId={windowId("book")} code={code} venue="combined" priceWithheld={priceWithheld} />, { withToast: false });
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(price().textContent).toBe(before);
  expect(rate()?.textContent ?? null).toBe(beforeRate);

  await send("expected", { atMs: at("08:55:01"), price: 35_700, previousClose: 0 });
  expect(price().textContent).toBe("35,700*");
  expect(price().getAttribute("data-tone")).toBe("up");
  expect(screen.getByTitle("예상체결가").getAttribute("aria-hidden")).toBe("true");
  expect(screen.getByText("예상체결")).toBeTruthy();
  expect(rate()?.textContent).toBe("+0.85%");

  vi.setSystemTime(at("09:00:20"));
  await send("quote", { atMs: at("09:00:20"), price: 35_650, previousClose: 35_000, open: 35_650, high: 35_650, low: 35_650, volume: 20, tradedWon: 0 });
  expect(price().textContent).toBe(before);
  expect(screen.queryByText("예상체결")).toBeNull();
});
