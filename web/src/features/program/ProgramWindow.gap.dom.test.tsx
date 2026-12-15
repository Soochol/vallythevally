// @vitest-environment happy-dom
import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { FeedEvent } from "../../feed/marketSocket";
import { windowId } from "../../layout/kinds";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { marketSocket } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { ProgramWindow } from "./ProgramWindow";

resetDomAfterEach();

afterEach(() => {
  vi.useRealTimers();
  marketSocket.routeFeeds(null);
});

const kst = (clock: string) => Date.parse(`2026-11-09T${clock}+09:00`);
const flushFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

test("개장 전에 끊기고 개장 뒤에 이어지면 개장 시각의 끊김 줄이 남는다", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(kst("07:59:00"));
  stubFetch((call) => {
    if (call.pathname === "/api/symbols/005930/program-trades") return { body: { symbol: "005930", skippedRows: 0, points: [] } };
    if (call.pathname === "/api/symbols/005930") return { body: { code: "005930", name: "삼성전자", market: "kospi", listed: true, kind: "stock", nxtEnabled: true } };
    return { body: {} };
  });
  let emit: ((event: FeedEvent) => void) | null = null;
  marketSocket.routeFeeds({
    handles: () => true,
    subscribe: (_request, _sub, handler) => ((emit = handler), () => {}),
  });
  const cell = windowId("cell-0");
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useLayoutStore.getState().setSymbol(cell, { code: "005930" });
  const programId = useLayoutStore.getState().openWindow("program", undefined, { link: null })!;
  useSelectionStore.setState({ activeCell: cell });
  const { client, unmount } = renderWithProviders(<ProgramWindow id={programId} />);
  await waitFor(() => expect(emit).not.toBeNull());
  const send = async (clock: string, event: FeedEvent) => {
    vi.setSystemTime(kst(clock));
    await act(async () => {
      emit!(event);
      await flushFrame();
    });
  };
  const row = { t: kst("07:59:00") / 1000, price: 70_000, sellQty: 1, sellAmount: 0, buyQty: 2, buyAmount: 0, netQty: 1, netQtyChange: 1, netAmount: 1, netAmountChange: 0 };
  await send("07:59:00", { type: "feed_program", sub: "s1", row });
  await send("07:59:59", { type: "feed_link", sub: "s1", live: false, at: kst("07:59:59") / 1000, cause: "socket_close" });
  expect(screen.queryByTestId("program-gap")).toBeNull();
  await send("08:02:00", { type: "feed_link", sub: "s1", live: true, at: kst("08:02:00") / 1000 });
  await waitFor(() => {
    const gap = screen.getByTestId("program-gap");
    expect(gap.textContent).toContain("08:00:00 끊김");
    expect(gap.getAttribute("data-cause")).toBe("socket_close");
  });
  client.clear();
  unmount();
});
