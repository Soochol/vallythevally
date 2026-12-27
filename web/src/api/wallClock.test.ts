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

  test.each([
    ["빠르던", 3_600_000],
    ["느리던", -3_600_000],
  ])("화면을 연 뒤 OS가 %s PC 시계를 고치면 다음 응답에서 차이를 다시 구한다", (_name, wrongByMs) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const server = Date.parse("2026-11-06T09:00:00Z");
    let monotonic = 1_000;
    vi.spyOn(performance, "now").mockImplementation(() => monotonic);
    const respond = () => useServerClock.getState().observe(new Date(server + monotonic - 1_000).toUTCString(), monotonic);
    vi.setSystemTime(server + wrongByMs);
    respond();
    expect(wallNow()).toBe(server);
    monotonic = 11_000;
    vi.setSystemTime(server + 10_000);
    respond();
    expect(wallNow()).toBe(server + 10_000);
    vi.restoreAllMocks();
  });

  test("잠에서 깨어 performance 시계만 뒤처져도 벽시계를 따르고, 차이가 거의 같으면 상태를 바꾸지 않는다", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const server = Date.parse("2026-11-06T09:00:00Z");
    let monotonic = 1_000;
    vi.spyOn(performance, "now").mockImplementation(() => monotonic);
    vi.setSystemTime(server);
    useServerClock.getState().observe(new Date(server).toUTCString(), monotonic);
    vi.setSystemTime(server + 3_600_000);
    monotonic = 2_000;
    expect(wallNow()).toBe(server + 3_600_000);
    useServerClock.getState().observe(new Date(server + 3_600_000).toUTCString(), monotonic);
    expect(wallNow()).toBe(server + 3_600_000);
    const held = useServerClock.getState();
    vi.setSystemTime(server + 3_601_100);
    monotonic = 3_000;
    useServerClock.getState().observe(new Date(server + 3_601_000).toUTCString(), monotonic);
    expect(useServerClock.getState()).toBe(held);
    vi.restoreAllMocks();
  });
});
