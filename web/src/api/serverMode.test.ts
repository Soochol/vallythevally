import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { useServerClock } from "./serverClock";
import { extractServerCalendar, isPublicMode, parseServerMode, parseServerModePayload, useServerCalendarStore, useServerModeStore } from "./serverMode";
import { loadServerMode, msUntilNextKstMidnight, refreshServerMode, startServerModeMidnightRefresh } from "../session/serverModeLoad";

beforeEach(() => {
  useServerModeStore.setState({ kind: "local", marketClosedToday: null });
  useServerCalendarStore.setState({ closedDays: [], openOverrides: [], tradingHours: {} });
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
    expect(parseServerModePayload({ mode: "public", marketClosedToday: true })).toEqual({ kind: "public", marketClosedToday: true, visitorAccess: "closed" });
    expect(parseServerModePayload({ mode: "public", marketClosedToday: false })).toEqual({ kind: "public", marketClosedToday: false, visitorAccess: "closed" });
    expect(parseServerModePayload({ mode: "public" })).toEqual({ kind: "public", marketClosedToday: null, visitorAccess: "closed" });
    expect(parseServerModePayload({ mode: "local", marketClosedToday: true })).toEqual({ kind: "local", marketClosedToday: true, visitorAccess: "closed" });
    expect(parseServerModePayload({ mode: "local", marketClosedToday: "true" })).toEqual({ kind: "local", marketClosedToday: null, visitorAccess: "closed" });
    expect(parseServerModePayload(null)).toEqual({ kind: "local", marketClosedToday: null, visitorAccess: "closed" });
  });
});

describe("방문자 등급", () => {
  test.each([
    ["charts", "charts"],
    ["realtime", "realtime"],
    ["closed", "closed"],
    ["full", "closed"],
    [true, "closed"],
    [undefined, "closed"],
  ])("visitorAccess %s는 %s로 읽는다", (sent, read) => {
    expect(parseServerModePayload({ mode: "public", visitorAccess: sent }).visitorAccess).toBe(read);
  });

  test("다시 읽은 응답에서 등급이 빠지면 닫힌다", async () => {
    await refreshServerMode(async () => ({ mode: "public", visitorAccess: "realtime" }));
    expect(useServerModeStore.getState().visitorAccess).toBe("realtime");
    await refreshServerMode(async () => ({ mode: "public" }));
    expect(useServerModeStore.getState().visitorAccess).toBe("closed");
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

  test("F26: 재조회 시 비정상 200 응답은 공개 모드를 local로 강등하지 않고 실패(false)를 반환한다", async () => {
    for (const badBody of ["<html>502</html>", null, {}, { mode: "other" }, { mode: "public", marketClosedToday: "true" }]) {
      useServerModeStore.setState({ kind: "public", marketClosedToday: true });
      expect(await refreshServerMode(async () => badBody)).toBe(false);
      expect(isPublicMode()).toBe(true);
      expect(useServerModeStore.getState().marketClosedToday).toBeNull();
    }
  });

  test("F25: inFlight 중 서버 시계 KST 날짜가 바뀌면 완료 직후 새 날짜로 다시 조회해 전일 값 고착을 막는다", async () => {
    vi.useFakeTimers();
    const sun235950 = Date.parse("2026-11-08T23:59:50+09:00");
    vi.setSystemTime(sun235950);
    useServerModeStore.setState({ kind: "public", marketClosedToday: false });

    let resolveFirst!: (value: unknown) => void;
    let calls = 0;
    const stop = startServerModeMidnightRefresh(async () => {
      calls += 1;
      if (calls === 1) {
        return await new Promise((resolve) => {
          resolveFirst = resolve;
        });
      }
      return { mode: "public", marketClosedToday: true };
    });
    try {
      const sun235959 = Date.parse("2026-11-08T23:59:59+09:00");
      useServerClock.getState().observe(new Date(sun235959 + 1_500).toUTCString(), performance.now());
      expect(calls).toBe(1);

      const tue000001 = Date.parse("2026-11-10T00:00:01+09:00");
      useServerClock.getState().observe(new Date(tue000001).toUTCString(), performance.now());
      expect(calls).toBe(1);

      resolveFirst({ mode: "public", marketClosedToday: false });
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toBe(2);
      expect(useServerModeStore.getState()).toEqual({ kind: "public", marketClosedToday: true, visitorAccess: "closed" });
    } finally {
      stop();
    }
  });

  test("F25: 재조회 실패 뒤 60초 백오프 중 useServerClock.observe가 와도 백오프를 우회하지 않는다", async () => {
    vi.useFakeTimers();
    const sun235950 = Date.parse("2026-11-08T23:59:50+09:00");
    vi.setSystemTime(sun235950);
    useServerModeStore.setState({ kind: "public", marketClosedToday: false });

    let calls = 0;
    const stop = startServerModeMidnightRefresh(async () => {
      calls += 1;
      if (calls === 1) throw new Error("temporary failure");
      return { mode: "public", marketClosedToday: true };
    });
    try {
      await vi.advanceTimersByTimeAsync(11_000);
      expect(calls).toBe(1);
      expect(useServerModeStore.getState()).toEqual({ kind: "public", marketClosedToday: null, visitorAccess: "closed" });

      const mon000005 = Date.parse("2026-11-09T00:00:05+09:00");
      useServerClock.getState().observe(new Date(mon000005).toUTCString(), performance.now());
      useServerClock.getState().observe(new Date(mon000005 + 5_000).toUTCString(), performance.now());
      await vi.advanceTimersByTimeAsync(59_000);
      expect(calls).toBe(1);

      await vi.advanceTimersByTimeAsync(2_000);
      expect(calls).toBe(2);
      expect(useServerModeStore.getState()).toEqual({ kind: "public", marketClosedToday: true, visitorAccess: "closed" });
    } finally {
      stop();
    }
  });

  test("F1: 1초 클라이언트 시계 오차+일시 실패 뒤 서버 시계가 전날로 보정돼도 60초 재시도를 취소하지 않고 실제 자정에 복구한다", async () => {
    vi.useFakeTimers();
    const clientStart = Date.parse("2026-11-08T23:59:55+09:00");
    vi.setSystemTime(clientStart);
    useServerModeStore.setState({ kind: "public", marketClosedToday: true });

    let calls = 0;
    const stop = startServerModeMidnightRefresh(async () => {
      calls += 1;
      if (calls === 1) throw new Error("temporary");
      return { mode: "public", marketClosedToday: false };
    });
    try {
      await vi.advanceTimersByTimeAsync(5_600);
      expect(calls).toBe(1);
      expect(useServerModeStore.getState().marketClosedToday).toBeNull();

      const serverStillPrevDay = Date.parse("2026-11-08T23:59:59+09:00");
      useServerClock.getState().observe(new Date(serverStillPrevDay).toUTCString(), performance.now());

      await vi.advanceTimersByTimeAsync(59_000);
      expect(calls).toBe(1);

      await vi.advanceTimersByTimeAsync(2_000);
      expect(calls).toBe(2);
      expect(useServerModeStore.getState()).toEqual({ kind: "public", marketClosedToday: false, visitorAccess: "closed" });
    } finally {
      stop();
    }
  });

  test("F1: 1초 빠른 클라이언트 시계로 자정 요청이 성공하는 중 서버 시계가 전날로 보정돼도 다음 날을 선확정하지 않아 실제 자정에 다시 조회한다", async () => {
    vi.useFakeTimers();
    const clientStart = Date.parse("2026-11-08T23:59:55+09:00");
    vi.setSystemTime(clientStart);
    useServerModeStore.setState({ kind: "public", marketClosedToday: true });

    let resolveFirst!: (value: unknown) => void;
    let calls = 0;
    const stop = startServerModeMidnightRefresh(async () => {
      calls += 1;
      if (calls === 1) {
        return await new Promise((resolve) => {
          resolveFirst = resolve;
        });
      }
      if (calls === 2) return { mode: "public", marketClosedToday: true };
      return { mode: "public", marketClosedToday: false };
    });
    try {
      await vi.advanceTimersByTimeAsync(5_600);
      expect(calls).toBe(1);

      const serverStillPrevDay = Date.parse("2026-11-08T23:59:59+09:00");
      useServerClock.getState().observe(new Date(serverStillPrevDay).toUTCString(), performance.now());

      resolveFirst({ mode: "public", marketClosedToday: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toBe(2);
      expect(useServerModeStore.getState().marketClosedToday).toBe(true);

      await vi.advanceTimersByTimeAsync(2_000);
      expect(calls).toBe(3);
      expect(useServerModeStore.getState()).toEqual({ kind: "public", marketClosedToday: false, visitorAccess: "closed" });
    } finally {
      stop();
    }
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
      expect(useServerModeStore.getState()).toEqual({ kind: "public", marketClosedToday: true, visitorAccess: "closed" });

      await vi.advanceTimersByTimeAsync(86_399_000);
      expect(calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(calls).toHaveLength(2);
    } finally {
      stop();
    }
  });

  test("B1: 공개 배포 메타 태그가 있으면 첫 /api/server-mode 실패 시 로컬로 가두지 않고 public으로 잡는다", async () => {
    const meta = { name: "tikk-direct", content: "on" };
    const origDoc = globalThis.document;
    vi.stubGlobal("document", {
      querySelector: (selector: string) =>
        selector === `meta[name="${meta.name}"]` ? { content: meta.content } : null,
    });
    try {
      expect(await loadServerMode(async () => null)).toBe("public");
      expect(isPublicMode()).toBe(true);
      expect(await loadServerMode(async () => { throw new Error("timeout"); })).toBe("public");
      expect(isPublicMode()).toBe(true);
    } finally {
      vi.stubGlobal("document", origDoc);
    }
  });

  test("B1: 첫 조회가 실패하면 자정까지 기다리지 않고 다시 조회해 모드가 확정되면 콜백을 부른다", async () => {
    vi.useFakeTimers();
    const morning = Date.parse("2026-11-09T10:00:00+09:00");
    vi.setSystemTime(morning);

    expect(await loadServerMode(async () => null)).toBe("local");
    let calls = 0;
    const changes: string[] = [];
    const stop = startServerModeMidnightRefresh(
      async () => {
        calls += 1;
        if (calls === 1) throw new Error("still down");
        return { mode: "public", marketClosedToday: false };
      },
      { onModeChange: (kind) => changes.push(kind) },
    );
    try {
      await vi.advanceTimersByTimeAsync(10_000);
      expect(calls).toBe(1);
      expect(isPublicMode()).toBe(false);

      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls).toBe(2);
      expect(isPublicMode()).toBe(true);
      expect(changes).toEqual(["public"]);
    } finally {
      stop();
    }
  });

  test("L1: 비행 중 자정을 넘겨 재시도가 곧장 이어져도 방금 바뀐 onModeChange 통지를 놓치지 않는다", async () => {
    vi.useFakeTimers();
    const beforeMidnight = Date.parse("2026-11-09T23:59:58+09:00");
    vi.setSystemTime(beforeMidnight);

    expect(await loadServerMode(async () => null)).toBe("local");
    let calls = 0;
    const changes: string[] = [];
    const stop = startServerModeMidnightRefresh(
      async () => {
        calls += 1;
        if (calls === 1) {
          vi.setSystemTime(Date.parse("2026-11-10T00:00:01+09:00"));
          return { mode: "public", marketClosedToday: false };
        }
        return { mode: "public", marketClosedToday: false };
      },
      { onModeChange: (kind) => changes.push(kind) },
    );
    try {
      await vi.advanceTimersByTimeAsync(5_000);
      expect(isPublicMode()).toBe(true);
      expect(changes).toEqual(["public"]);
    } finally {
      stop();
    }
  });
});

describe("서버 달력과 거래시간 해석", () => {
  test("extractServerCalendar는 tradingHours만 있어도 달력을 추출하고 잘못된 항목은 버린다", () => {
    expect(
      extractServerCalendar({
        mode: "public",
        tradingHours: [
          { date: "20261119", openMinute: 600, closeMinute: 990 },
          { date: "20260102", openMinute: 600, closeMinute: 930 },
          { date: "2026-11-19", openMinute: 600, closeMinute: 990 },
          { date: "20261120", openMinute: 29, closeMinute: 930 },
          { date: "20261121", openMinute: 600, closeMinute: 1410 },
          { date: "20261122", openMinute: 930, closeMinute: 930 },
          { date: "20261123", openMinute: 960, closeMinute: 930 },
          { date: "20261124", openMinute: 600.5, closeMinute: 990 },
          null,
          "bad",
        ],
      }),
    ).toEqual({
      closedDays: [],
      openOverrides: [],
      tradingHours: {
        "20261119": { openMinute: 600, closeMinute: 990 },
        "20260102": { openMinute: 600, closeMinute: 930 },
      },
    });
    expect(extractServerCalendar({ mode: "public" })).toBeNull();
    expect(extractServerCalendar({ mode: "public", tradingHours: "bad" })).toBeNull();
  });

  test("loadServerMode와 refreshServerMode는 tradingHours를 달력 저장소에 반영한다", async () => {
    await loadServerMode(async () => ({
      mode: "public",
      marketClosedToday: false,
      tradingHours: [{ date: "20261119", openMinute: 600, closeMinute: 990 }],
    }));
    expect(useServerCalendarStore.getState()).toEqual({
      closedDays: [],
      openOverrides: [],
      tradingHours: { "20261119": { openMinute: 600, closeMinute: 990 } },
    });

    await refreshServerMode(async () => ({
      mode: "public",
      marketClosedToday: false,
      closedDays: ["20261225"],
      tradingHours: [{ date: "20270104", openMinute: 600, closeMinute: 930 }],
    }));
    expect(useServerCalendarStore.getState()).toEqual({
      closedDays: ["20261225"],
      openOverrides: [],
      tradingHours: { "20270104": { openMinute: 600, closeMinute: 930 } },
    });
  });
});
