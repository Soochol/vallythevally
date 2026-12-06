// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { observeDensityAttr, readDensityCssPx, resetDensityCssCache } from "./cssDensity";

describe("cssDensity cache", () => {
  afterEach(() => {
    resetDensityCssCache();
    delete document.documentElement.dataset.density;
    document.documentElement.style.removeProperty("--win-chip-h");
    vi.restoreAllMocks();
  });

  it("같은 밀도 단계에서는 getComputedStyle을 한 번만 읽고 캐시한다", () => {
    document.documentElement.dataset.density = "compact";
    document.documentElement.style.setProperty("--win-chip-h", "16px");
    const spy = vi.spyOn(window, "getComputedStyle");

    expect(readDensityCssPx("--win-chip-h", 16)).toBe(16);
    expect(readDensityCssPx("--win-chip-h", 16)).toBe(16);
    expect(readDensityCssPx("--win-chip-h", 16)).toBe(16);
    expect(spy).toHaveBeenCalledTimes(1);

    document.documentElement.dataset.density = "max";
    document.documentElement.style.setProperty("--win-chip-h", "24px");
    expect(readDensityCssPx("--win-chip-h", 16)).toBe(24);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("data-density 속성이 바뀔 때만 구독자에게 알리고 캐시를 비운다", async () => {
    document.documentElement.dataset.density = "compact";
    document.documentElement.style.setProperty("--win-chip-h", "16px");
    expect(readDensityCssPx("--win-chip-h", 16)).toBe(16);

    const calls: number[] = [];
    const unsubscribe = observeDensityAttr(() => {
      calls.push(readDensityCssPx("--win-chip-h", 16));
    });
    try {
      document.documentElement.style.setProperty("--win-chip-h", "24px");
      document.documentElement.dataset.density = "max";
      await Promise.resolve();
      expect(calls).toEqual([24]);
    } finally {
      unsubscribe();
    }
  });

  it("폰 미디어 쿼리 분기가 바뀌면 data-density가 같아도 캐시를 무효화한다", () => {
    let matches = false;
    const changeHandlers = new Set<() => void>();
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query) =>
        ({
          media: query,
          get matches() {
            return matches;
          },
          addEventListener: (_type: string, handler: () => void) => changeHandlers.add(handler),
          removeEventListener: (_type: string, handler: () => void) => changeHandlers.delete(handler),
        }) as unknown as MediaQueryList,
    );

    document.documentElement.dataset.density = "max";
    document.documentElement.style.setProperty("--win-chip-h", "24px");
    expect(readDensityCssPx("--win-chip-h", 16)).toBe(24);

    const calls: number[] = [];
    const unsubscribe = observeDensityAttr(() => {
      calls.push(readDensityCssPx("--win-chip-h", 16));
    });
    try {
      matches = true;
      document.documentElement.style.setProperty("--win-chip-h", "16px");
      changeHandlers.forEach((handler) => handler());
      expect(calls).toEqual([16]);
      expect(readDensityCssPx("--win-chip-h", 16)).toBe(16);
    } finally {
      unsubscribe();
    }
  });
});
