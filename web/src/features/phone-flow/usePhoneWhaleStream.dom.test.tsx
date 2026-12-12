// @vitest-environment happy-dom
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { WhaleEvent } from "../../api/generated/WhaleEvent";
import type { WhaleSocketEvent } from "../../feed/marketSocket";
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
      <span data-testid="availability">{stream.snapshot.availability}</span>
      <span data-testid="initialized">{String(stream.snapshot.initialized)}</span>
      <button type="button" onPointerDown={stream.onPressStart}>
        누르기
      </button>
      <button type="button" onClick={stream.toggleManualPause}>
        수동 멈춤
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

test("F12: 커밋 전 빠른 탭(pointerdown 직후 동기 pointerup)에서도 누름이 해제되어 스트림이 동결되지 않는다", () => {
  let emitWhale: ((event: WhaleSocketEvent) => void) | null = null;
  vi.spyOn(marketSocket, "subscribeWhales").mockImplementation((handler) => {
    emitWhale = handler;
    return () => {
      if (emitWhale === handler) emitWhale = null;
    };
  });

  renderWithProviders(<StreamHarness live />);
  act(() => {
    emitWhale?.({
      type: "whale_snapshot",
      events: [makeEvent(10, 1_700_000_010)],
      summaries: [],
      watchedCount: 1,
    });
  });

  const button = screen.getByRole("button", { name: "누르기" });
  act(() => {
    button.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    window.dispatchEvent(new Event("pointerup"));
  });

  act(() => {
    emitWhale?.({
      type: "whale_snapshot",
      events: [makeEvent(11, 1_700_000_011), makeEvent(10, 1_700_000_010)],
      summaries: [],
      watchedCount: 1,
    });
  });
  expect(screen.getByTestId("top-id").textContent).toBe("11");
  expect(screen.getByTestId("held-count").textContent).toBe("0");

  fireEvent.click(screen.getByRole("button", { name: "수동 멈춤" }));
  expect(screen.getByTestId("top-id").textContent).toBe("11");
  expect(screen.getByTestId("held-count").textContent).toBe("0");
});

test("F27: 호출 시점 동기 스냅샷 캡처·!live 수동 멈춤 가드·epoch 및 whale_unavailable 동결 무효화를 보장한다", () => {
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
      events: [makeEvent(20, 1_700_000_020)],
      summaries: [],
      watchedCount: 1,
    });
  });
  expect(screen.getByTestId("top-id").textContent).toBe("20");

  const pressBtn = screen.getByRole("button", { name: "누르기" });
  act(() => {
    pressBtn.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    emitWhale?.({
      type: "whale_snapshot",
      events: [makeEvent(21, 1_700_000_021), makeEvent(20, 1_700_000_020)],
      summaries: [],
      watchedCount: 1,
    });
  });
  expect(screen.getByTestId("top-id").textContent).toBe("20");
  expect(screen.getByTestId("held-count").textContent).toBe("1");

  act(() => {
    window.dispatchEvent(new Event("pointerup"));
  });
  expect(screen.getByTestId("top-id").textContent).toBe("21");

  const manualBtn = screen.getByRole("button", { name: "수동 멈춤" });
  act(() => {
    manualBtn.click();
    emitWhale?.({
      type: "whale_snapshot",
      events: [makeEvent(22, 1_700_000_022), makeEvent(21, 1_700_000_021), makeEvent(20, 1_700_000_020)],
      summaries: [],
      watchedCount: 1,
    });
  });
  expect(screen.getByTestId("top-id").textContent).toBe("21");
  expect(screen.getByTestId("held-count").textContent).toBe("1");

  act(() => {
    emitWhale?.({ type: "whale_unavailable", reason: "interrupted" });
  });
  expect(screen.getByTestId("top-id").textContent).toBe("22");
  expect(screen.getByTestId("held-count").textContent).toBe("0");

  act(() => {
    emitWhale?.({ type: "whale_restored" });
  });
  fireEvent.click(manualBtn);
  act(() => {
    emitWhale?.({
      type: "whale_snapshot",
      events: [makeEvent(1, 1_700_000_100)],
      summaries: [],
      watchedCount: 1,
    });
  });
  expect(screen.getByTestId("top-id").textContent).toBe("1");
  expect(screen.getByTestId("held-count").textContent).toBe("0");

  view.rerender(<StreamHarness live={false} />);
  fireEvent.click(manualBtn);
  view.rerender(<StreamHarness live />);
  act(() => {
    emitWhale?.({
      type: "whale_snapshot",
      events: [makeEvent(2, 1_700_000_101), makeEvent(1, 1_700_000_100)],
      summaries: [],
      watchedCount: 1,
    });
  });
  expect(screen.getByTestId("top-id").textContent).toBe("2");
  expect(screen.getByTestId("held-count").textContent).toBe("0");
});

test("F3: interrupted 중 또는 초기 snapshot 전 toggleManualPause 후에도 whale_restored·whale_snapshot 도착 시 정상 상태로 복구된다", () => {
  let emitWhale: ((event: WhaleSocketEvent) => void) | null = null;
  vi.spyOn(marketSocket, "subscribeWhales").mockImplementation((handler) => {
    emitWhale = handler;
    return () => {
      if (emitWhale === handler) emitWhale = null;
    };
  });

  renderWithProviders(<StreamHarness live />);
  const manualBtn = screen.getByRole("button", { name: "수동 멈춤" });

  expect(screen.getByTestId("initialized").textContent).toBe("false");
  fireEvent.click(manualBtn);
  act(() => {
    emitWhale?.({
      type: "whale_snapshot",
      events: [makeEvent(30, 1_700_000_030)],
      summaries: [],
      watchedCount: 1,
    });
  });
  expect(screen.getByTestId("initialized").textContent).toBe("true");
  expect(screen.getByTestId("top-id").textContent).toBe("30");

  act(() => {
    emitWhale?.({ type: "whale_unavailable", reason: "interrupted" });
  });
  expect(screen.getByTestId("availability").textContent).toBe("interrupted");

  fireEvent.click(manualBtn);
  act(() => {
    emitWhale?.({ type: "whale_restored" });
    emitWhale?.({
      type: "whale_snapshot",
      events: [makeEvent(31, 1_700_000_031), makeEvent(30, 1_700_000_030)],
      summaries: [],
      watchedCount: 1,
    });
  });
  expect(screen.getByTestId("availability").textContent).toBe("ready");
  expect(screen.getByTestId("top-id").textContent).toBe("31");
});
