// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { OVERLAY_GAP } from "./position";
import { mountLayer } from "./topLayer";

interface ResizeController {
  notify(): void;
  restore(): void;
}

function installMockResizeObserver(): ResizeController {
  const callbacks = new Set<() => void>();
  const original = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class implements ResizeObserver {
    private readonly callback: ResizeObserverCallback;
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
    }
    observe() {
      callbacks.add(() => this.callback([], this));
    }
    unobserve() {}
    disconnect() {
      callbacks.clear();
    }
  };
  return {
    notify() {
      for (const callback of [...callbacks]) callback();
    },
    restore() {
      globalThis.ResizeObserver = original;
    },
  };
}

function setupPanel(getNaturalHeight: () => number): HTMLDivElement {
  const panel = document.createElement("div");
  panel.showPopover = vi.fn();
  panel.hidePopover = vi.fn();
  vi.spyOn(panel, "matches").mockReturnValue(false);
  panel.getBoundingClientRect = () => {
    const cap = panel.style.maxHeight ? parseFloat(panel.style.maxHeight) : Number.POSITIVE_INFINITY;
    const height = Math.min(getNaturalHeight(), cap);
    return { left: 0, top: 0, right: 320, bottom: height, width: 320, height, x: 0, y: 0, toJSON() {} } as DOMRect;
  };
  document.body.appendChild(panel);
  return panel;
}

describe("mountLayer maxHeight 안정성", () => {
  const cleanups: (() => void)[] = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
    vi.restoreAllMocks();
  });

  it("minTop 팝오버가 side=bottom에서 화면을 넘겨도 ResizeObserver 진동 없이 1회 클램프 후 고정된다", () => {
    const ro = installMockResizeObserver();
    cleanups.push(() => ro.restore());
    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 460 });

    const panel = setupPanel(() => 420);
    cleanups.push(() => panel.remove());

    const unmount = mountLayer(panel, {
      anchor: () => ({ left: 200, right: 240, top: 180, bottom: 200 }),
      minTop: () => 62,
      onClose: () => {},
    });
    cleanups.push(unmount);

    const expectedMaxHeight = `${460 - 62 - OVERLAY_GAP}px`;
    expect(panel.dataset.side).toBe("bottom");
    expect(panel.style.top).toBe("62px");
    expect(panel.style.maxHeight).toBe(expectedMaxHeight);

    let lastHeight = panel.getBoundingClientRect().height;
    let resizeTriggers = 0;
    ro.notify();
    for (let step = 0; step < 10; step += 1) {
      const next = rafQueue.shift();
      if (!next) break;
      next(step * 16);
      const currentHeight = panel.getBoundingClientRect().height;
      if (currentHeight !== lastHeight) {
        lastHeight = currentHeight;
        resizeTriggers += 1;
        ro.notify();
      }
    }

    expect(resizeTriggers).toBe(0);
    expect(panel.style.top).toBe("62px");
    expect(panel.style.maxHeight).toBe(expectedMaxHeight);
  });

  it("side=top에서 밀도 축소로 자연 높이가 가용 높이 아래로 줄면 인라인 maxHeight가 해제된다", () => {
    const ro = installMockResizeObserver();
    cleanups.push(() => ro.restore());
    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 460 });

    let naturalHeight = 420;
    const panel = setupPanel(() => naturalHeight);
    cleanups.push(() => panel.remove());

    const unmount = mountLayer(panel, {
      anchor: () => ({ left: 200, right: 240, top: 340, bottom: 370 }),
      minTop: () => 62,
      onClose: () => {},
    });
    cleanups.push(unmount);

    expect(panel.dataset.side).toBe("top");
    expect(panel.style.top).toBe("62px");
    expect(panel.style.maxHeight).toBe(`${460 - 62 - OVERLAY_GAP}px`);

    naturalHeight = 302;
    ro.notify();
    while (rafQueue.length > 0) rafQueue.shift()!(16);

    expect(panel.style.maxHeight).toBe("");
    expect(panel.style.top).toBe("62px");
  });

  it("클램프된 팝오버 내부 스크롤을 무시하고 외부 재배치 후에도 scrollTop과 무진동을 유지한다", () => {
    const ro = installMockResizeObserver();
    cleanups.push(() => ro.restore());
    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 460 });

    const panel = setupPanel(() => 480);
    const child = document.createElement("div");
    panel.appendChild(child);
    Object.defineProperty(panel, "scrollHeight", { configurable: true, get: () => 480 });
    Object.defineProperty(panel, "clientHeight", {
      configurable: true,
      get: () => (panel.style.maxHeight ? parseFloat(panel.style.maxHeight) : 480),
    });
    const baseRect = panel.getBoundingClientRect;
    panel.getBoundingClientRect = () => {
      if (!panel.style.maxHeight) panel.scrollTop = 0;
      return baseRect();
    };
    cleanups.push(() => panel.remove());

    const unmount = mountLayer(panel, {
      anchor: () => ({ left: 200, right: 240, top: 180, bottom: 200 }),
      minTop: () => 62,
      onClose: () => {},
    });
    cleanups.push(unmount);

    const initialMaxHeight = `${460 - 62 - OVERLAY_GAP}px`;
    expect(panel.style.maxHeight).toBe(initialMaxHeight);

    panel.scrollTop = 48;
    panel.dispatchEvent(new Event("scroll"));
    child.dispatchEvent(new Event("scroll"));
    expect(rafQueue).toHaveLength(0);
    expect(panel.scrollTop).toBe(48);

    document.body.dispatchEvent(new Event("scroll"));
    while (rafQueue.length > 0) rafQueue.shift()!(16);
    expect(panel.style.maxHeight).toBe(initialMaxHeight);
    expect(panel.scrollTop).toBe(48);

    Object.defineProperty(window, "innerHeight", { configurable: true, value: 440 });
    window.dispatchEvent(new Event("resize"));
    let resizeTriggers = 0;
    let lastHeight = panel.getBoundingClientRect().height;
    for (let step = 0; step < 10; step += 1) {
      const next = rafQueue.shift();
      if (!next) break;
      next(step * 16);
      const currentHeight = panel.getBoundingClientRect().height;
      if (currentHeight !== lastHeight) {
        lastHeight = currentHeight;
        resizeTriggers += 1;
        ro.notify();
      }
    }

    expect(panel.style.maxHeight).toBe(`${440 - 62 - OVERLAY_GAP}px`);
    expect(panel.scrollTop).toBe(48);
    expect(resizeTriggers).toBe(1);
  });
});
