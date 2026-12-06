// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyDensity } from "../persist/density";
import { readDensityCssPx, resetDensityCssCache } from "./cssDensity";

describe("cssDensity cache", () => {
  afterEach(() => {
    resetDensityCssCache();
    delete document.documentElement.dataset.density;
    document.documentElement.style.removeProperty("--win-chip-h");
    vi.restoreAllMocks();
  });

  it("같은 밀도 단계에서는 getComputedStyle을 한 번만 읽고 캐시한다", () => {
    applyDensity("compact");
    document.documentElement.style.setProperty("--win-chip-h", "16px");
    const spy = vi.spyOn(window, "getComputedStyle");

    expect(readDensityCssPx("--win-chip-h", 16)).toBe(16);
    expect(readDensityCssPx("--win-chip-h", 16)).toBe(16);
    expect(readDensityCssPx("--win-chip-h", 16)).toBe(16);
    expect(spy).toHaveBeenCalledTimes(1);

    document.documentElement.style.setProperty("--win-chip-h", "24px");
    applyDensity("max");
    expect(readDensityCssPx("--win-chip-h", 16)).toBe(24);
    expect(spy).toHaveBeenCalledTimes(2);
  });
});
