import { afterEach, describe, expect, test, vi } from "vitest";
import { extremeChange, extremeLabelSlot, type ExtremeSurface, ExtremeTags } from "./extremeTags";

test("현재가 대비는 현재가에서 최고가·최저가까지의 등락률이다", () => {
  expect(extremeChange(60_000, 50_000, "last")).toBe("+20.00%");
  expect(extremeChange(40_000, 50_000, "last")).toBe("−20.00%");
});

test("고가·저가 대비는 최고가·최저가에서 현재가까지의 등락률이다", () => {
  expect(extremeChange(60_000, 50_000, "extreme")).toBe("−16.67%");
  expect(extremeChange(40_000, 50_000, "extreme")).toBe("+25.00%");
});

test("나누는 값이 0이면 등락률을 적지 않는다", () => {
  expect(extremeChange(60_000, 0, "last")).toBeNull();
  expect(extremeChange(0, 50_000, "extreme")).toBeNull();
  expect(extremeChange(0, 50_000, "last")).toBe("−100.00%");
});

const SURFACE: ExtremeSurface = {
  paneWidth: 1000,
  paneHeight: 500,
  legend: [{ left: 12, top: 6, right: 320, bottom: 44 }, { left: 12, top: 44, right: 120, bottom: 130 }],
};

describe("최고·최저 글자 자리", () => {
  test("최고는 봉 바로 위, 최저는 봉 바로 아래에 둔다", () => {
    expect(extremeLabelSlot("high", 300, SURFACE)).toEqual({ top: 275, minLeft: 8, maxRight: 992 });
    expect(extremeLabelSlot("low", 300, SURFACE)).toEqual({ top: 309, minLeft: 8, maxRight: 992 });
  });

  test("같은 높이에 있는 범례 줄의 오른쪽에서 시작한다", () => {
    expect(extremeLabelSlot("high", 100, SURFACE).minLeft).toBe(128);
    expect(extremeLabelSlot("high", 50, SURFACE).minLeft).toBe(328);
    expect(extremeLabelSlot("high", 155, SURFACE).minLeft).toBe(8);
  });

  test("자리가 모자라도 패널 위아래를 벗어나지 않는다", () => {
    expect(extremeLabelSlot("high", 4, SURFACE).top).toBe(0);
    expect(extremeLabelSlot("low", 498, SURFACE).top).toBe(484);
  });
});

interface FakeElement {
  className: string;
  dataset: Record<string, string>;
  style: Record<string, string>;
  attrs: Record<string, string>;
  hidden: boolean;
  textContent: string;
  children: (FakeElement | string)[];
  setAttribute(name: string, value: string): void;
  append(...nodes: (FakeElement | string)[]): void;
  remove(): void;
}

function makeFakeElement(): FakeElement {
  return {
    className: "",
    dataset: {},
    style: {},
    attrs: {},
    hidden: false,
    textContent: "",
    children: [],
    setAttribute(name, value) { this.attrs[name] = value; },
    append(...nodes) { this.children.push(...nodes); },
    remove() {},
  };
}

describe("ExtremeTags DOM", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function mount() {
    const parent = makeFakeElement();
    vi.stubGlobal("document", { createElement: () => makeFakeElement() });
    const tags = new ExtremeTags(parent as unknown as HTMLElement);
    const [high, low] = parent.children as [FakeElement, FakeElement];
    return { tags, high, low, highLabel: high.children[1] as FakeElement, lowLabel: low.children[1] as FakeElement };
  }

  test("표시는 극값 자리에, 글자는 화면 끝에 닿을 때만 안쪽으로 민다", () => {
    const { tags, high, low, highLabel, lowLabel } = mount();
    tags.show(
      { high: { x: 600.4, y: 119.6, price: "74,000", change: "+5.00%" }, low: { x: 4, y: 420, price: "66,000", change: "−5.00%" } },
      { paneWidth: 800, paneHeight: 500, legend: [] },
    );
    expect(high.style.transform).toBe("translate(600px, 120px)");
    expect(highLabel.style.transform).toBe("translate(min(max(-592px, -50%), 192px - 100%), -25px)");
    expect(low.style.transform).toBe("translate(4px, 420px)");
    expect(lowLabel.style.transform).toBe("translate(min(max(4px, -50%), 788px - 100%), 9px)");
  });

  test("등락률 부호가 생기고 사라져도 글자 자리가 바뀌지 않는다", () => {
    const { tags, highLabel } = mount();
    const placed = ["0.00%", "−0.13%", "−10.25%"].map((change) => {
      tags.show({ high: { x: 760, y: 60, price: "75,600", change }, low: null }, SURFACE);
      return highLabel.style.transform;
    });
    expect(new Set(placed).size).toBe(1);
  });
});
