// @vitest-environment happy-dom
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { WhaleEvent } from "../../api/generated/WhaleEvent";
import type { WhaleSocketEvent } from "../../api/socket";
import { marketSocket, whaleBook } from "../../stores/realtime";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { usePhoneWhaleStream } from "./usePhoneWhaleStream";

resetDomAfterEach();

afterEach(() => {
  vi.restoreAllMocks();
  whaleBook.clear();
});

function makeEvent(id: number, at: number): WhaleEvent {
  return {
    id,
    at,
    symbol: "005930",
    side: "buy",
    price: 70_000,
    quantity: 200,
    amountWon: 14_000_000,
  };
}

function StreamHarness({ live }: { readonly live: boolean }) {
  const stream = usePhoneWhaleStream(live);
  return (
    <div>
      <span data-testid="top-id">{stream.snapshot.events[0]?.id ?? "none"}</span>
      <span data-testid="held-count">{stream.heldCount}</span>
      <button type="button" onPointerDown={stream.onPressStart}>
        누르기
      </button>
    </div>
  );
}

test("F22: 누름 도중 live가 끊겼다가 복귀하면 이전 스냅샷이 남아 되감기지 않는다", () => {
  let emitWhale: ((event: WhaleSocketEvent) => void) | null = null;
  vi.spyOn(marketSocket, "subscribeWhales").mockImplementation((handler) => {
    emitWhale = handler;
    return () => {
      if (emitWhale === handler) emitWhale = null;
    };
  });

  const view = renderWithProviders(<StreamHarness live />);
  act(() => {
    emitWhale?.({
      type: "whale_snapshot",
      events: [makeEvent(1, 1_700_000_001)],
      summaries: [],
      watchedCount: 1,
    });
  });
  expect(screen.getByTestId("top-id").textContent).toBe("1");

  fireEvent.pointerDown(screen.getByRole("button", { name: "누르기" }));
  act(() => {
    emitWhale?.({
      type: "whale_snapshot",
      events: [makeEvent(2, 1_700_000_002), makeEvent(1, 1_700_000_001)],
      summaries: [],
      watchedCount: 1,
    });
  });
  expect(screen.getByTestId("top-id").textContent).toBe("1");
  expect(screen.getByTestId("held-count").textContent).toBe("1");

  view.rerender(<StreamHarness live={false} />);

  view.rerender(<StreamHarness live />);
  act(() => {
    emitWhale?.({
      type: "whale_snapshot",
      events: [makeEvent(3, 1_700_000_003), makeEvent(2, 1_700_000_002), makeEvent(1, 1_700_000_001)],
      summaries: [],
      watchedCount: 1,
    });
  });
  expect(screen.getByTestId("top-id").textContent).toBe("3");
  expect(screen.getByTestId("held-count").textContent).toBe("0");

  fireEvent.pointerDown(screen.getByRole("button", { name: "누르기" }));
  expect(screen.getByTestId("top-id").textContent).toBe("3");
  expect(screen.getByTestId("held-count").textContent).toBe("0");
});
