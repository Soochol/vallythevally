// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useServerClock } from "../../api/serverClock";
import { installDomShims } from "../../test/domSetup";
import { TopbarClock } from "./TopbarClock";

const START = Date.parse("2026-11-09T10:00:00.400+09:00");

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
}

function renderClock() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TopbarClock />
    </QueryClientProvider>,
  );
}

const timeText = () => screen.getByTestId("topbar-clock").querySelector(".topbar-clock-time")?.textContent;

describe("TopbarClock 초 표시", () => {
  beforeEach(() => {
    installDomShims();
    vi.useFakeTimers();
    useServerClock.setState({ serverTimeOrigin: null });
    vi.setSystemTime(START);
  });
  afterEach(() => {
    setVisibility("visible");
    cleanup();
    vi.useRealTimers();
  });

  it("HH:MM:SS를 보이고 초 경계마다만 바뀐다", () => {
    renderClock();
    expect(timeText()).toBe("10:00:00");
    act(() => void vi.advanceTimersByTime(500));
    expect(timeText()).toBe("10:00:00");
    act(() => void vi.advanceTimersByTime(200));
    expect(timeText()).toBe("10:00:01");
    act(() => void vi.advanceTimersByTime(59_000));
    expect(timeText()).toBe("10:01:00");
  });

  it("날짜를 늘 보이고 자정에 다음 날로 바뀌며 누를 수 있는 단추가 없다", () => {
    vi.setSystemTime(Date.parse("2026-11-09T23:59:59.400+09:00"));
    renderClock();
    const dateText = () => screen.getByTestId("topbar-clock").querySelector(".topbar-clock-date")?.textContent;
    expect(dateText()).toBe("11월 9일 (월)");
    expect(screen.queryByRole("button")).toBeNull();
    act(() => void vi.advanceTimersByTime(700));
    expect(dateText()).toBe("11월 10일 (화)");
  });

  it("숨은 탭에서는 멈추고 다시 보이면 현재 시각으로 따라잡는다", () => {
    renderClock();
    act(() => setVisibility("hidden"));
    act(() => void vi.advanceTimersByTime(30_000));
    expect(timeText()).toBe("10:00:00");
    act(() => setVisibility("visible"));
    expect(timeText()).toBe("10:00:30");
  });
});
