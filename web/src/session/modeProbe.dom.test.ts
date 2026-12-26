// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import "../api/retry";
import "./serverModeLoad";

const NOW_MS = 1_800_000_000_000;

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: NOW_MS });
  vi.spyOn(Math, "random").mockReturnValue(0);
  delete window.__serverModeProbe;
  document.head.innerHTML = "";
});

afterEach(async () => {
  const { useServerModeStore } = await import("../api/serverMode");
  const { useServerClock } = await import("../api/serverClock");
  useServerModeStore.setState({ kind: "local", marketClosedToday: null });
  useServerClock.setState({ serverTimeOrigin: null });
  delete window.__serverModeProbe;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("modeProbe는 early 429 retryAt 응답을 소비한 뒤 getJson으로 재시도해 성공한다", async () => {
  window.__serverModeProbe = Promise.resolve(
    Response.json(
      { code: "rate_limited", message: "잠시 뒤", retryAt: NOW_MS / 1000 + 1 },
      { status: 429, headers: { Date: new Date(NOW_MS).toUTCString() } },
    ),
  );
  const fetcher = vi.fn(async () => Response.json({ mode: "public", marketClosedToday: false }));
  vi.stubGlobal("fetch", fetcher);

  const { serverModeProbe } = await import("./modeProbe");
  await vi.advanceTimersByTimeAsync(1_000);
  await expect(serverModeProbe).resolves.toBe("public");
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test("modeProbe는 early가 null이면 네트워크 오류로 보고 재시도한다", async () => {
  window.__serverModeProbe = Promise.resolve(null);
  const fetcher = vi.fn(async () => Response.json({ mode: "public", marketClosedToday: false }));
  vi.stubGlobal("fetch", fetcher);

  const { serverModeProbe } = await import("./modeProbe");
  await vi.advanceTimersByTimeAsync(1_000);
  await expect(serverModeProbe).resolves.toBe("public");
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test("modeProbe는 early가 없으면 getJson 429를 재시도하고 3번 연속이면 기본 모드로 떨어진다", async () => {
  let calls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return Response.json(
          { code: "rate_limited", retryAt: Math.floor(Date.now() / 1000) + 1 },
          { status: 429, headers: { Date: new Date(Date.now()).toUTCString() } },
        );
      }
      return Response.json({ mode: "public", marketClosedToday: false });
    }),
  );

  const first = await import("./modeProbe");
  await vi.advanceTimersByTimeAsync(1_000);
  await expect(first.serverModeProbe).resolves.toBe("public");
  expect(calls).toBe(2);

  vi.resetModules();
  vi.spyOn(Math, "random").mockReturnValue(0);
  let failCalls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      failCalls += 1;
      return Response.json(
        { code: "rate_limited", retryAt: Math.floor(Date.now() / 1000) + 1 },
        { status: 429, headers: { Date: new Date(Date.now()).toUTCString() } },
      );
    }),
  );
  const second = await import("./modeProbe");
  await vi.advanceTimersByTimeAsync(3_500);
  await expect(second.serverModeProbe).resolves.toBe("local");
  expect(failCalls).toBe(3);
});
