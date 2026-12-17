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
    applyDensity("spacious");
    expect(readDensityCssPx("--win-chip-h", 16)).toBe(24);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("data-density가 같아도 폰 미디어 경계가 바뀌면 캐시를 갱신한다", () => {
    let phone = false;
    const listeners = new Set<() => void>();
    vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({
      media: query,
      get matches() { return phone; },
      onchange: null,
      addEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
        if (typeof listener === "function") listeners.add(listener as () => void);
      },
      removeEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
        if (typeof listener === "function") listeners.delete(listener as () => void);
      },
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => true,
    }) as MediaQueryList);

    applyDensity("spacious");
    document.documentElement.style.setProperty("--win-chip-h", "24px");
    const spy = vi.spyOn(window, "getComputedStyle");

    expect(readDensityCssPx("--win-chip-h", 16)).toBe(24);
    expect(readDensityCssPx("--win-chip-h", 16)).toBe(24);
    expect(spy).toHaveBeenCalledTimes(1);

    phone = true;
    document.documentElement.style.setProperty("--win-chip-h", "16px");
    expect(readDensityCssPx("--win-chip-h", 16)).toBe(16);
    expect(spy).toHaveBeenCalledTimes(2);

    phone = false;
    document.documentElement.style.setProperty("--win-chip-h", "24px");
    for (const listener of listeners) listener();
    expect(readDensityCssPx("--win-chip-h", 16)).toBe(24);
    expect(spy).toHaveBeenCalledTimes(3);
  });
});
