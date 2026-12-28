// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { OVERLAY_GAP } from "./position";
import { hasOpenLayerFrom, mountLayer, ownsChartKeyboard } from "./topLayer";

interface LayerTestEnv {
  readonly rafQueue: FrameRequestCallback[];
  notifyResize(): void;
  flushRaf(maxSteps?: number): void;
  setViewport(width: number, height: number): void;
  restore(): void;
}

interface InstrumentedPanel {
  readonly panel: HTMLDivElement;
  readonly stats: { rectReads: number; emptyMaxHeightDuringRead: number; zeroScrollResets: number };
  resetStats(): void;
}

function restoreProperty(target: object, key: PropertyKey, descriptor: PropertyDescriptor | undefined) {
  if (descriptor) Object.defineProperty(target, key, descriptor);
  else delete (target as Record<PropertyKey, unknown>)[key];
}

function installLayerTestEnv(width = 1280, height = 460): LayerTestEnv {
  const callbacks = new Set<() => void>();
  const originalResizeObserver = globalThis.ResizeObserver;
  const originalWidth = Object.getOwnPropertyDescriptor(window, "innerWidth");
  const originalHeight = Object.getOwnPropertyDescriptor(window, "innerHeight");
  const rafQueue: FrameRequestCallback[] = [];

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

  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    rafQueue.push(cb);
    return rafQueue.length;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

  const setViewport = (nextWidth: number, nextHeight: number) => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: nextWidth });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: nextHeight });
  };
  setViewport(width, height);

  return {
    rafQueue,
    notifyResize() {
      for (const callback of [...callbacks]) callback();
    },
    flushRaf(maxSteps = 20) {
      for (let step = 0; step < maxSteps; step += 1) {
        const next = rafQueue.shift();
        if (!next) break;
        next(step * 16);
      }
    },
    setViewport,
    restore() {
      globalThis.ResizeObserver = originalResizeObserver;
      restoreProperty(window, "innerWidth", originalWidth);
      restoreProperty(window, "innerHeight", originalHeight);
    },
  };
}

function setupPanel(getNaturalHeight: () => number, options: { readonly scrollMetrics?: boolean } = {}): InstrumentedPanel {
  const panel = document.createElement("div");
  panel.showPopover = vi.fn();
  panel.hidePopover = vi.fn();
  vi.spyOn(panel, "matches").mockReturnValue(false);

  const stats = { rectReads: 0, emptyMaxHeightDuringRead: 0, zeroScrollResets: 0 };
  let scrollTopValue = 0;

  Object.defineProperty(panel, "scrollTop", {
    configurable: true,
    get: () => scrollTopValue,
    set: (value: number) => {
      if (scrollTopValue > 0 && value === 0) stats.zeroScrollResets += 1;
      scrollTopValue = value;
    },
  });

  if (options.scrollMetrics) {
    Object.defineProperty(panel, "scrollHeight", {
      configurable: true,
      get: () => Math.round(getNaturalHeight()),
    });
    Object.defineProperty(panel, "clientHeight", {
      configurable: true,
      get: () => {
        const cap = panel.style.maxHeight ? parseFloat(panel.style.maxHeight) : Number.POSITIVE_INFINITY;
        return Math.round(Math.min(getNaturalHeight(), cap));
      },
    });
  }

  panel.getBoundingClientRect = () => {
    stats.rectReads += 1;
    if (!panel.style.maxHeight) {
      stats.emptyMaxHeightDuringRead += 1;
      if (scrollTopValue > 0) panel.scrollTop = 0;
    }
    const cap = panel.style.maxHeight ? parseFloat(panel.style.maxHeight) : Number.POSITIVE_INFINITY;
    const height = Math.min(getNaturalHeight(), cap);
    return { left: 0, top: 0, right: 320, bottom: height, width: 320, height, x: 0, y: 0, toJSON() {} } as DOMRect;
  };
  document.body.appendChild(panel);
  return {
    panel,
    stats,
    resetStats() {
      stats.rectReads = 0;
      stats.emptyMaxHeightDuringRead = 0;
      stats.zeroScrollResets = 0;
    },
  };
}

describe("mountLayer maxHeight 안정성", () => {
  const cleanups: (() => void)[] = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
    vi.restoreAllMocks();
  });

  it("minTop 팝오버가 side=bottom에서 화면을 넘겨도 ResizeObserver 진동 없이 1회 클램프 후 고정된다", () => {
    const env = installLayerTestEnv(1280, 460);
    cleanups.push(() => env.restore());
    const { panel } = setupPanel(() => 420, { scrollMetrics: true });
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
    env.notifyResize();
    for (let step = 0; step < 10; step += 1) {
      const next = env.rafQueue.shift();
      if (!next) break;
      next(step * 16);
      const currentHeight = panel.getBoundingClientRect().height;
      if (currentHeight !== lastHeight) {
        lastHeight = currentHeight;
        resizeTriggers += 1;
        env.notifyResize();
      }
    }

    expect(resizeTriggers).toBe(0);
    expect(panel.style.top).toBe("62px");
    expect(panel.style.maxHeight).toBe(expectedMaxHeight);
  });

  it("side=top에서 밀도 축소로 자연 높이가 가용 높이 아래로 줄면 인라인 maxHeight가 해제된다", () => {
    const env = installLayerTestEnv(1280, 460);
    cleanups.push(() => env.restore());
    let naturalHeight = 420;
    const { panel } = setupPanel(() => naturalHeight, { scrollMetrics: true });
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
    env.notifyResize();
    env.flushRaf();

    expect(panel.style.maxHeight).toBe("");
    expect(panel.style.top).toBe("62px");
  });

  it("클램프된 팝오버 내부 스크롤을 무시하고 외부 스크롤·뷰포트 리사이즈에서도 maxHeight 비우기·scrollTop=0 없이 재배치한다", () => {
    const env = installLayerTestEnv(1280, 460);
    cleanups.push(() => env.restore());
    const instrumented = setupPanel(() => 480, { scrollMetrics: true });
    const { panel, stats } = instrumented;
    const child = document.createElement("div");
    panel.appendChild(child);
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
    instrumented.resetStats();

    panel.dispatchEvent(new Event("scroll"));
    child.dispatchEvent(new Event("scroll"));
    expect(env.rafQueue).toHaveLength(0);
    expect(panel.scrollTop).toBe(48);

    document.body.dispatchEvent(new Event("scroll"));
    env.flushRaf();
    expect(panel.style.maxHeight).toBe(initialMaxHeight);
    expect(panel.scrollTop).toBe(48);
    expect(stats.emptyMaxHeightDuringRead).toBe(0);
    expect(stats.zeroScrollResets).toBe(0);
    expect(stats.rectReads).toBe(1);

    instrumented.resetStats();
    env.setViewport(1280, 440);
    window.dispatchEvent(new Event("resize"));
    let resizeTriggers = 0;
    let lastHeight = 460 - 62 - OVERLAY_GAP;
    for (let step = 0; step < 10; step += 1) {
      const next = env.rafQueue.shift();
      if (!next) break;
      next(step * 16);
      const currentHeight = parseFloat(panel.style.maxHeight);
      if (currentHeight !== lastHeight) {
        lastHeight = currentHeight;
        resizeTriggers += 1;
        env.notifyResize();
      }
    }

    expect(panel.style.maxHeight).toBe(`${440 - 62 - OVERLAY_GAP}px`);
    expect(panel.scrollTop).toBe(48);
    expect(resizeTriggers).toBe(1);
    expect(stats.emptyMaxHeightDuringRead).toBe(0);
    expect(stats.zeroScrollResets).toBe(0);
    expect(stats.rectReads).toBe(2);
  });

  it("자연 높이가 가용 높이에 정확히 맞거나 0.5px 이내로 작아지면 인라인 maxHeight가 빈 문자열로 복원된다", () => {
    const env = installLayerTestEnv(1280, 360);
    cleanups.push(() => env.restore());
    const { panel } = setupPanel(() => 327.5, { scrollMetrics: true });
    cleanups.push(() => panel.remove());

    const unmount = mountLayer(panel, {
      anchor: () => ({ left: 200, right: 240, top: 180, bottom: 200 }),
      minTop: () => 62,
      onClose: () => {},
    });
    cleanups.push(unmount);

    expect(panel.style.maxHeight).toBe(`${360 - 62 - OVERLAY_GAP}px`);
    expect(panel.scrollHeight).toBe(328);

    env.setViewport(1280, 62 + 328 + OVERLAY_GAP);
    window.dispatchEvent(new Event("resize"));
    env.flushRaf();

    expect(panel.style.maxHeight).toBe("");
  });

  it("자연 높이가 가용 높이를 0~0.5px 서브픽셀만큼 초과해도 maxHeight 비우기·리플로 없이 클램프와 scrollTop을 유지한다", () => {
    const env = installLayerTestEnv(1280, 460);
    cleanups.push(() => env.restore());
    const instrumented = setupPanel(() => 390.4, { scrollMetrics: true });
    const { panel, stats } = instrumented;
    cleanups.push(() => panel.remove());

    const unmount = mountLayer(panel, {
      anchor: () => ({ left: 200, right: 240, top: 180, bottom: 200 }),
      minTop: () => 62,
      onClose: () => {},
    });
    cleanups.push(unmount);

    expect(panel.style.maxHeight).toBe("390px");
    panel.scrollTop = 24;
    instrumented.resetStats();

    document.body.dispatchEvent(new Event("scroll"));
    env.flushRaf();
    expect(panel.style.maxHeight).toBe("390px");
    expect(panel.scrollTop).toBe(24);
    expect(stats.emptyMaxHeightDuringRead).toBe(0);
    expect(stats.zeroScrollResets).toBe(0);
    expect(stats.rectReads).toBe(1);

    instrumented.resetStats();
    env.notifyResize();
    env.flushRaf();
    expect(panel.style.maxHeight).toBe("390px");
    expect(panel.scrollTop).toBe(24);
    expect(stats.emptyMaxHeightDuringRead).toBe(0);
    expect(stats.zeroScrollResets).toBe(0);
    expect(stats.rectReads).toBe(1);

    env.setViewport(1280, 462);
    window.dispatchEvent(new Event("resize"));
    env.flushRaf();

    expect(panel.style.maxHeight).toBe("");
  });

  it("overflow:hidden 플렉스 패널의 내부 스크롤러 위치도 클램프 재배치 뒤 유지한다", () => {
    const env = installLayerTestEnv(1280, 460);
    cleanups.push(() => env.restore());
    const instrumented = setupPanel(() => 560, { scrollMetrics: false });
    const { panel, stats } = instrumented;
    const inner = document.createElement("div");
    let innerScrollTop = 0;
    Object.defineProperty(inner, "scrollTop", {
      configurable: true,
      get: () => innerScrollTop,
      set: (value: number) => {
        innerScrollTop = value;
      },
    });
    panel.appendChild(inner);
    cleanups.push(() => panel.remove());

    const originalRect = panel.getBoundingClientRect.bind(panel);
    panel.getBoundingClientRect = () => {
      if (!panel.style.maxHeight) innerScrollTop = 0;
      return originalRect();
    };

    const unmount = mountLayer(panel, {
      anchor: () => ({ left: 200, right: 240, top: 180, bottom: 200 }),
      minTop: () => 62,
      onClose: () => {},
    });
    cleanups.push(unmount);

    expect(panel.style.maxHeight).toBe("390px");
    inner.scrollTop = 250;
    instrumented.resetStats();

    document.body.dispatchEvent(new Event("scroll"));
    env.flushRaf();
    expect(panel.style.maxHeight).toBe("390px");
    expect(inner.scrollTop).toBe(250);
    expect(stats.emptyMaxHeightDuringRead).toBe(0);

    env.setViewport(1280, 480);
    window.dispatchEvent(new Event("resize"));
    env.flushRaf();
    expect(panel.style.maxHeight).toBe("410px");
    expect(inner.scrollTop).toBe(250);
  });
});

describe("mountLayer 후속 dblclick 억제", () => {
  const cleanups: (() => void)[] = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
    window.dispatchEvent(new Event("blur"));
    vi.restoreAllMocks();
  });

  function mountTestLayer(onClose: (reason: "escape" | "outside") => void = () => {}, dismiss = true) {
    const env = installLayerTestEnv(1280, 460);
    cleanups.push(() => env.restore());
    const { panel } = setupPanel(() => 200);
    const item = document.createElement("button");
    panel.appendChild(item);
    const underneath = document.createElement("button");
    document.body.appendChild(underneath);
    cleanups.push(() => panel.remove());
    cleanups.push(() => underneath.remove());
    const onDblClick = vi.fn();
    underneath.addEventListener("dblclick", onDblClick);
    const rawUnmount = mountLayer(panel, { dismiss, onClose });
    let mounted = true;
    const unmount = () => {
      if (!mounted) return;
      mounted = false;
      rawUnmount();
    };
    cleanups.push(unmount);
    return { item, underneath, onDblClick, unmount };
  }

  function mouse(type: "mousedown" | "click" | "dblclick", detail: number) {
    return new MouseEvent(type, { bubbles: true, cancelable: true, detail });
  }

  function pointerDown(button = 0) {
    return new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button });
  }

  it("내부 클릭 뒤 언마운트하면 아래 요소의 dblclick과 detail >= 2 연타를 막는다", () => {
    const { item, underneath, onDblClick, unmount } = mountTestLayer();
    item.dispatchEvent(mouse("mousedown", 1));
    item.dispatchEvent(mouse("click", 1));
    unmount();

    underneath.dispatchEvent(mouse("mousedown", 2));
    const second = mouse("dblclick", 2);
    underneath.dispatchEvent(second);
    underneath.dispatchEvent(mouse("mousedown", 3));
    const third = mouse("dblclick", 3);
    underneath.dispatchEvent(third);

    expect(onDblClick).not.toHaveBeenCalled();
    expect(second.defaultPrevented).toBe(true);
    expect(third.defaultPrevented).toBe(true);
  });

  it("detail이 1인 새 mousedown이 들어오면 가드가 해제되어 dblclick이 전달된다", () => {
    const { item, underneath, onDblClick, unmount } = mountTestLayer();
    item.dispatchEvent(mouse("mousedown", 1));
    item.dispatchEvent(mouse("click", 1));
    unmount();

    underneath.dispatchEvent(mouse("mousedown", 1));
    underneath.dispatchEvent(mouse("dblclick", 2));

    expect(onDblClick).toHaveBeenCalledTimes(1);
  });

  it("내부 클릭 뒤 Escape로 닫히면 dblclick을 막지 않는다", () => {
    let close = () => {};
    const { item, underneath, onDblClick, unmount } = mountTestLayer(() => close());
    close = unmount;
    item.dispatchEvent(mouse("mousedown", 1));
    item.dispatchEvent(mouse("click", 1));

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    underneath.dispatchEvent(mouse("dblclick", 2));

    expect(onDblClick).toHaveBeenCalledTimes(1);
  });

  it("바깥 mousedown 뒤 언마운트하면 dblclick을 막지 않는다", () => {
    const { item, underneath, onDblClick, unmount } = mountTestLayer();
    item.dispatchEvent(mouse("mousedown", 1));
    item.dispatchEvent(mouse("click", 1));
    underneath.dispatchEvent(mouse("mousedown", 1));
    unmount();

    underneath.dispatchEvent(mouse("dblclick", 2));

    expect(onDblClick).toHaveBeenCalledTimes(1);
  });

  it("blur 이벤트가 가드를 해제한다", () => {
    const { item, underneath, onDblClick, unmount } = mountTestLayer();
    item.dispatchEvent(mouse("mousedown", 1));
    item.dispatchEvent(mouse("click", 1));
    unmount();

    window.dispatchEvent(new Event("blur"));
    underneath.dispatchEvent(mouse("dblclick", 2));

    expect(onDblClick).toHaveBeenCalledTimes(1);
  });

  it("내부 클릭 뒤 바깥 pointerdown으로 닫히면 dblclick을 막지 않는다", () => {
    let close = () => {};
    const { item, underneath, onDblClick, unmount } = mountTestLayer(() => close());
    close = unmount;
    item.dispatchEvent(mouse("mousedown", 1));
    item.dispatchEvent(mouse("click", 1));

    underneath.dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
    underneath.dispatchEvent(mouse("dblclick", 2));

    expect(onDblClick).toHaveBeenCalledTimes(1);
  });

  it("dismiss가 false인 레이어는 내부 클릭 뒤 언마운트해도 dblclick을 막지 않는다", () => {
    const { item, underneath, onDblClick, unmount } = mountTestLayer(() => {}, false);
    item.dispatchEvent(mouse("mousedown", 1));
    item.dispatchEvent(mouse("click", 1));
    unmount();

    underneath.dispatchEvent(mouse("dblclick", 2));

    expect(onDblClick).toHaveBeenCalledTimes(1);
  });

  it("겹친 레이어 B를 클릭한 뒤 A가 닫혀도 A 때문에 dblclick이 막히지 않는다", () => {
    const first = mountTestLayer();
    const second = mountTestLayer();
    first.item.dispatchEvent(mouse("mousedown", 1));
    first.item.dispatchEvent(mouse("click", 1));
    second.item.dispatchEvent(mouse("mousedown", 1));
    second.item.dispatchEvent(mouse("click", 1));
    first.unmount();

    first.underneath.dispatchEvent(mouse("dblclick", 2));

    expect(first.onDblClick).toHaveBeenCalledTimes(1);
  });

  it("mousedown 없이 주 버튼 pointerdown과 detail 1 click이 이어지면 가드가 해제되어 dblclick이 전달된다", () => {
    const { item, underneath, onDblClick, unmount } = mountTestLayer();
    item.dispatchEvent(mouse("mousedown", 1));
    item.dispatchEvent(mouse("click", 1));
    unmount();

    underneath.dispatchEvent(pointerDown(0));
    underneath.dispatchEvent(mouse("click", 1));
    underneath.dispatchEvent(pointerDown(0));
    underneath.dispatchEvent(mouse("click", 2));
    const dblClick = mouse("dblclick", 2);
    underneath.dispatchEvent(dblClick);

    expect(onDblClick).toHaveBeenCalledTimes(1);
    expect(dblClick.defaultPrevented).toBe(false);
  });

  it("mousedown 없이 pointerdown 뒤 detail >= 2 click이 들어오면 가드를 유지한다", () => {
    const { item, underneath, onDblClick, unmount } = mountTestLayer();
    item.dispatchEvent(mouse("mousedown", 1));
    item.dispatchEvent(mouse("click", 1));
    unmount();

    underneath.dispatchEvent(pointerDown(0));
    underneath.dispatchEvent(mouse("click", 2));
    const second = mouse("dblclick", 2);
    underneath.dispatchEvent(second);
    underneath.dispatchEvent(pointerDown(0));
    underneath.dispatchEvent(mouse("click", 3));
    const third = mouse("dblclick", 3);
    underneath.dispatchEvent(third);

    expect(onDblClick).not.toHaveBeenCalled();
    expect(second.defaultPrevented).toBe(true);
    expect(third.defaultPrevented).toBe(true);
  });

  it("pointerdown 없이 뒤따른 detail 1 click은 가드를 해제하지 않는다", () => {
    const { item, underneath, onDblClick, unmount } = mountTestLayer();
    item.dispatchEvent(mouse("mousedown", 1));
    unmount();

    underneath.dispatchEvent(mouse("click", 1));
    underneath.dispatchEvent(pointerDown(0));
    underneath.dispatchEvent(mouse("click", 2));
    const second = mouse("dblclick", 2);
    underneath.dispatchEvent(second);

    expect(onDblClick).not.toHaveBeenCalled();
    expect(second.defaultPrevented).toBe(true);
  });
});

describe("떠 있는 부품을 연 곳", () => {
  it("메뉴 항목을 눌러 메뉴가 닫히고 연 대화상자도 메뉴를 연 곳의 것이고, 다른 곳을 눌러 연 것은 아니다", () => {
    const source = document.body.appendChild(document.createElement("div"));
    const opener = source.appendChild(document.createElement("button"));
    const elsewhere = document.body.appendChild(document.createElement("button"));
    const layer = () => {
      const panel = document.body.appendChild(document.createElement("div"));
      panel.showPopover = () => {};
      panel.hidePopover = () => {};
      return panel;
    };

    const menu = layer();
    const item = menu.appendChild(document.createElement("button"));
    const closeMenu = mountLayer(menu, { trigger: opener, onClose: () => {} });
    item.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    closeMenu();
    menu.remove();
    const dialog = layer();
    const closeDialog = mountLayer(dialog, { onClose: () => {} });
    expect(hasOpenLayerFrom(source)).toBe(true);
    closeDialog();

    elsewhere.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    const other = mountLayer(layer(), { onClose: () => {} });
    expect(hasOpenLayerFrom(source)).toBe(false);
    other();
    document.body.replaceChildren();
  });
});

describe("조건 편집 칸의 키", () => {
  it.each([
    ["ArrowDown", true],
    ["Delete", true],
    ["Backspace", true],
    ["Escape", false],
  ])("%s를 조건 편집 칸이 가지는지는 %s", (key, owned) => {
    const editor = document.createElement("section");
    editor.setAttribute("data-screen-editor", "");
    const button = editor.appendChild(document.createElement("button"));
    document.body.append(editor);
    try {
      expect(ownsChartKeyboard({ key, target: button })).toBe(owned);
    } finally {
      editor.remove();
    }
  });
});
