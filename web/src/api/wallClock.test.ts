import { afterEach, describe, expect, test, vi } from "vitest";
import { useServerClock, wallNow } from "./serverClock";

describe("wallNow", () => {
  afterEach(() => {
    vi.useRealTimers();
    useServerClock.setState({ serverTimeOrigin: null, wallSkewMs: 0 });
  });

  test("서버 시각과의 차이를 지키며 performance 시계가 멈춰 있어도 벽시계를 따라 흐른다", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse("2026-11-06T09:00:00Z"));
    const stopped = performance.now();
    vi.spyOn(performance, "now").mockReturnValue(stopped);
    useServerClock.getState().observe(new Date(Date.now() + 5_000).toUTCString(), stopped);
    expect(wallNow() - Date.now()).toBe(5_000);
    vi.setSystemTime(Date.parse("2026-11-06T11:00:00Z"));
    expect(wallNow()).toBe(Date.parse("2026-11-06T11:00:05Z"));
    vi.restoreAllMocks();
  });
});
