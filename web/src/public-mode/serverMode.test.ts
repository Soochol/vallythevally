import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { useServerClock } from "../stores/serverClock";
import { isPublicMode, parseServerMode, parseServerModePayload, useServerModeStore } from "./serverMode";
import { loadServerMode, msUntilNextKstMidnight, refreshServerMode, startServerModeMidnightRefresh } from "./serverModeLoad";

beforeEach(() => {
  useServerModeStore.setState({ kind: "local", marketClosedToday: null });
  useServerClock.setState({ serverTimeOrigin: null });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("서버 모드 해석", () => {
  test("public만 공개 모드이고 나머지는 모두 로컬이다", () => {
    expect(parseServerMode({ mode: "public" })).toBe("public");
    expect(parseServerMode({ mode: "local" })).toBe("local");
    expect(parseServerMode({ mode: "other" })).toBe("local");
    expect(parseServerMode({})).toBe("local");
    expect(parseServerMode(null)).toBe("local");
    expect(parseServerMode("public")).toBe("local");
  });

  test("marketClosedToday는 boolean일 때 그대로 유지하고 생략·비불리언은 null로 해석한다", () => {
    expect(parseServerModePayload({ mode: "public", marketClosedToday: true })).toEqual({ kind: "public", marketClosedToday: true });
    expect(parseServerModePayload({ mode: "public", marketClosedToday: false })).toEqual({ kind: "public", marketClosedToday: false });
    expect(parseServerModePayload({ mode: "public" })).toEqual({ kind: "public", marketClosedToday: null });
    expect(parseServerModePayload({ mode: "local", marketClosedToday: true })).toEqual({ kind: "local", marketClosedToday: true });
    expect(parseServerModePayload({ mode: "local", marketClosedToday: "true" })).toEqual({ kind: "local", marketClosedToday: null });
    expect(parseServerModePayload(null)).toEqual({ kind: "local", marketClosedToday: null });
  });
});

describe("서버 모드 읽기", () => {
  test("공개 응답이면 공개 모드와 휴장 여부를 저장한다", async () => {
    expect(await loadServerMode(async () => ({ mode: "public", marketClosedToday: true }))).toBe("public");
    expect(isPublicMode()).toBe(true);
    expect(useServerModeStore.getState().marketClosedToday).toBe(true);
  });

  test("읽지 못하면 로컬과 미정(null)으로 되돌린다", async () => {
    useServerModeStore.setState({ kind: "public", marketClosedToday: true });
    expect(await loadServerMode(async () => { throw new Error("network"); })).toBe("local");
    expect(isPublicMode()).toBe(false);
    expect(useServerModeStore.getState().marketClosedToday).toBeNull();
  });

  test("본문이 올바르지 않아도 로컬과 미정(null)으로 간다", async () => {
    expect(await loadServerMode(async () => "<html>")).toBe("local");
    expect(isPublicMode()).toBe(false);
    expect(useServerModeStore.getState().marketClosedToday).toBeNull();
  });

  test("시간 제한 신호를 읽기 함수에 넘긴다", async () => {
    let received: AbortSignal | null = null;
    await loadServerMode(async (signal) => { received = signal; return { mode: "local", marketClosedToday: false }; });
    expect(received).toBeInstanceOf(AbortSignal);
    expect(useServerModeStore.getState().marketClosedToday).toBe(false);
  });

  test("재조회 실패 시 공개 모드는 유지하고 marketClosedToday만 null로 비운다", async () => {
    useServerModeStore.setState({ kind: "public", marketClosedToday: true });
    expect(await refreshServerMode(async () => { throw new Error("offline"); })).toBe(false);
    expect(isPublicMode()).toBe(true);
    expect(useServerModeStore.getState().marketClosedToday).toBeNull();
  });

  test("F14: KST 자정 경계에서 /api/server-mode를 다시 조회해 공휴일 휴장 상태를 갱신한다", async () => {
    vi.useFakeTimers();
    const sun235950 = Date.parse("2026-11-08T23:59:50+09:00");
    vi.setSystemTime(sun235950);
    expect(msUntilNextKstMidnight(sun235950)).toBe(10_000);
    useServerModeStore.setState({ kind: "public", marketClosedToday: false });

    const calls: number[] = [];
    const stop = startServerModeMidnightRefresh(async () => {
      calls.push(Date.now());
      return { mode: "public", marketClosedToday: true };
    });
    try {
      await vi.advanceTimersByTimeAsync(9_999);
      expect(calls).toHaveLength(0);

      await vi.advanceTimersByTimeAsync(600);
      expect(calls).toHaveLength(1);
      expect(useServerModeStore.getState()).toEqual({ kind: "public", marketClosedToday: true });

      await vi.advanceTimersByTimeAsync(86_399_000);
      expect(calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(calls).toHaveLength(2);
    } finally {
      stop();
    }
  });
});
