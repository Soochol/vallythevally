import { afterEach, expect, test, vi } from "vitest";
import { dockHitAt, hostSelector, scrollerForHost } from "./tabStripDom";

class FakeDomElement {
  readonly dataset: Record<string, string | undefined>;
  private readonly children: FakeDomElement[] = [];

  constructor(
    private readonly classes: readonly string[] = [],
    attrs: Record<string, string> = {},
    private readonly parent: FakeDomElement | null = null,
    private readonly tabScroll = false,
  ) {
    this.dataset = attrs;
    if (parent) parent.children.push(this);
  }

  contains(other: FakeDomElement | null): boolean {
    for (let node: FakeDomElement | null = other; node !== null; node = node.parent) {
      if (node === this) return true;
    }
    return false;
  }

  matches(selector: string): boolean {
    return selector.split(",").map((part) => part.trim()).some((part) => {
      if (part === ".window-resize") return this.classes.includes("window-resize");
      if (part === ".window-head") return this.classes.includes("window-head");
      if (part === ".dock-tabs") return this.classes.includes("dock-tabs");
      if (part === "[data-tab-scroll]") return this.tabScroll;
      if (part === "[data-dock-group]") return this.dataset.dockGroup !== undefined;
      if (part === "[data-dock-float-id]") return this.dataset.dockFloatId !== undefined;
      return false;
    });
  }

  closest(selector: string): FakeDomElement | null {
    for (let node: FakeDomElement | null = this; node !== null; node = node.parent) {
      if (node.matches(selector)) return node;
    }
    return null;
  }

  querySelector(selector: string): FakeDomElement | null {
    for (const child of this.children) {
      if (child.matches(selector)) return child;
      const nested = child.querySelector(selector);
      if (nested) return nested;
    }
    return null;
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

test("dockHitAt는 한 번의 elementsFromPoint로 떠 있는 창 머리·몸통·도킹 탭 줄·리사이즈 무시·자기 창 무시를 판정한다", () => {
  const root = new FakeDomElement();
  const groupFrame = new FakeDomElement([], { dockGroup: "g1" }, root);
  const groupTabs = new FakeDomElement(["dock-tabs"], {}, groupFrame);
  const groupScroller = new FakeDomElement([], {}, groupTabs, true);
  const groupBody = new FakeDomElement([], {}, groupFrame);

  const floatFrame = new FakeDomElement([], { dockFloatId: "f1" }, root);
  const floatResize = new FakeDomElement(["window-resize"], {}, floatFrame);
  const floatHead = new FakeDomElement(["window-head"], {}, floatFrame);
  const floatScroller = new FakeDomElement([], {}, floatHead, true);
  const floatBody = new FakeDomElement([], {}, floatFrame);

  let stack: FakeDomElement[] = [];
  const elementsFromPoint = vi.fn(() => stack);
  vi.stubGlobal("document", { elementsFromPoint });

  stack = [floatResize, floatScroller, groupScroller];
  expect(dockHitAt(root as unknown as HTMLElement, { x: 10, y: 10 })).toEqual({
    kind: "strip",
    host: { kind: "float", id: "f1" },
    scroller: floatScroller,
  });
  expect(elementsFromPoint).toHaveBeenCalledTimes(1);

  stack = [floatBody, groupScroller];
  expect(dockHitAt(root as unknown as HTMLElement, { x: 10, y: 50 })).toEqual({ kind: "float-cover" });
  expect(elementsFromPoint).toHaveBeenCalledTimes(2);

  stack = [floatBody, groupScroller];
  expect(dockHitAt(root as unknown as HTMLElement, { x: 10, y: 50 }, "f1")).toEqual({
    kind: "strip",
    host: { kind: "group", id: "g1" },
    scroller: groupScroller,
  });

  stack = [groupBody];
  expect(dockHitAt(root as unknown as HTMLElement, { x: 10, y: 90 })).toBeNull();
});

test("hostSelector와 scrollerForHost는 CSS.escape로 id를 감싸 선택자를 만든다", () => {
  const escape = vi.fn((value: string) => `esc(${value})`);
  vi.stubGlobal("CSS", { escape });
  expect(hostSelector({ kind: "group", id: 'g"1' })).toBe('[data-dock-group="esc(g"1)"]');
  expect(hostSelector({ kind: "float", id: 'f"2' })).toBe('[data-dock-float-id="esc(f"2)"]');

  const scroller = {} as HTMLElement;
  const querySelector = vi.fn(() => scroller);
  const root = { querySelector } as unknown as HTMLElement;
  expect(scrollerForHost(root, { kind: "float", id: "f1" })).toBe(scroller);
  expect(querySelector).toHaveBeenCalledWith('[data-dock-float-id="esc(f1)"] [data-tab-scroll]');
});
