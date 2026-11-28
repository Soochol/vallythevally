import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { indicatorsPinnedOpen, onIndicatorsPinnedChange, resetIndicatorsPinnedCache, setIndicatorsPinnedOpen } from "./legendFold";

const LEGACY_KEY = "vally.chart.legend.indicators-open";
const MAP_KEY = "vally.chart.legend.indicators-open-by-cell";

function installMemoryStorage(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
  });
  return store;
}

beforeEach(() => {
  installMemoryStorage();
  resetIndicatorsPinnedCache();
});

afterEach(() => {
  resetIndicatorsPinnedCache();
  vi.unstubAllGlobals();
});

describe("차트 칸별 지표 접기 상태", () => {
  test("저장값이 없으면 어느 칸이든 기본 펼침이다", () => {
    expect(indicatorsPinnedOpen("cell-0")).toBe(true);
    expect(indicatorsPinnedOpen("cell-1")).toBe(true);
  });

  test("한 칸의 상태를 바꿔도 다른 칸의 상태와 구독자에게 영향을 주지 않고 새로고침 뒤에도 칸별로 복원된다", () => {
    const listenerA = vi.fn();
    const listenerB = vi.fn();
    const stopA = onIndicatorsPinnedChange("cell-0", listenerA);
    const stopB = onIndicatorsPinnedChange("cell-1", listenerB);

    setIndicatorsPinnedOpen("cell-0", false);
    expect(indicatorsPinnedOpen("cell-0")).toBe(false);
    expect(indicatorsPinnedOpen("cell-1")).toBe(true);
    expect(listenerA).toHaveBeenCalledTimes(1);
    expect(listenerB).toHaveBeenCalledTimes(0);

    resetIndicatorsPinnedCache();
    expect(indicatorsPinnedOpen("cell-0")).toBe(false);
    expect(indicatorsPinnedOpen("cell-1")).toBe(true);

    setIndicatorsPinnedOpen("cell-1", false);
    expect(listenerA).toHaveBeenCalledTimes(1);
    expect(listenerB).toHaveBeenCalledTimes(1);

    stopA();
    stopB();
  });

  test("기존 전역 키가 0이면 아직 저장하지 않은 칸은 접힘을 따르고, 바꾼 칸만 독립적으로 덮어쓴다", () => {
    installMemoryStorage({ [LEGACY_KEY]: "0" });
    resetIndicatorsPinnedCache();

    expect(indicatorsPinnedOpen("cell-0")).toBe(false);
    expect(indicatorsPinnedOpen("cell-1")).toBe(false);

    setIndicatorsPinnedOpen("cell-0", true);
    resetIndicatorsPinnedCache();

    expect(indicatorsPinnedOpen("cell-0")).toBe(true);
    expect(indicatorsPinnedOpen("cell-1")).toBe(false);
  });

  test("손상된 JSON이 저장돼 있어도 예외 없이 기본값으로 동작하고 새 저장을 이어간다", () => {
    installMemoryStorage({ [MAP_KEY]: "{broken" });
    resetIndicatorsPinnedCache();

    expect(indicatorsPinnedOpen("cell-0")).toBe(true);
    setIndicatorsPinnedOpen("cell-0", false);
    resetIndicatorsPinnedCache();
    expect(indicatorsPinnedOpen("cell-0")).toBe(false);
  });
});
