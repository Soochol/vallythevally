import { afterEach, expect, test, vi } from "vitest";
import type { Bar } from "../api/generated/Bar";
import type { Period } from "../api/generated/Period";
import { Legend, type LegendBar, legendParts } from "./legend";

const ALL_PERIODS: readonly Period[] = ["1m", "3m", "5m", "10m", "15m", "30m", "60m", "D", "W", "M", "Q", "Y"];
const bar = (over: Partial<Bar>): Bar => ({ t: 1_735_689_600, o: 71_200, h: 72_000, l: 70_000, c: 70_600, v: 1_234_567, ...over });
const parts = (prev: Bar | null, period: Period = "D", isIndex = false) =>
  legendParts({ bar: bar({}), prev, isCurrent: false, isIndex, period } satisfies LegendBar);

afterEach(() => { vi.unstubAllGlobals(); });

test("시·고·저·종마다 직전 봉 종가 대비 등락률을, 거래량과 거래대금에는 직전 봉 대비 비율을 방향과 함께 붙인다", () => {
  for (const period of ALL_PERIODS) {
    expect(parts(bar({ c: 70_600, v: 1_000_000 }), period).cells).toEqual([
      ["시", "71,200", { text: "+0.85%", dir: "up" }],
      ["고", "72,000", { text: "+1.98%", dir: "up" }],
      ["저", "70,000", { text: "−0.85%", dir: "down" }],
      ["종", "70,600", { text: "0.00%", dir: "flat" }],
      ["량", "123만", { text: "+123.46%", dir: "up" }],
      ["대금", "약 875억", { text: "+123.46%", dir: "up" }],
    ]);
  }
});

test("지수도 모든 봉 주기에서 직전 봉 종가 대비 OHLC 등락률을 계산한다", () => {
  const indexBar = bar({ o: 2_610.5, h: 2_650.0, l: 2_580.0, c: 2_600.0 });
  const prevBar = bar({ c: 2_600.0, v: 2_469_134 });
  for (const period of ALL_PERIODS) {
    const result = legendParts({ bar: indexBar, prev: prevBar, isCurrent: false, isIndex: true, period });
    expect(result.cells.slice(0, 5)).toEqual([
      ["시", "2,610.50", { text: "+0.40%", dir: "up" }],
      ["고", "2,650.00", { text: "+1.92%", dir: "up" }],
      ["저", "2,580.00", { text: "−0.77%", dir: "down" }],
      ["종", "2,600.00", { text: "0.00%", dir: "flat" }],
      ["량", "123만", { text: "50.00%", dir: "down" }],
    ]);
  }
});

test("직전 봉이 없거나 직전 봉 종가와 거래량이 0이면 등락률을 붙이지 않는다", () => {
  for (const prev of [null, bar({ c: 0, v: 0 })]) {
    for (const period of ["1m", "D", "W", "M", "Q", "Y"] as const) {
      const result = parts(prev, period);
      expect(result.change).toBe("");
      expect(result.dir).toBe("flat");
      expect(result.cells.map(([, , change]) => change)).toEqual([null, null, null, null, null, null]);
    }
  }
});

test("받은 거래대금은 그대로, 받지 못한 주식 봉은 어림값에 약을 붙여 직전 봉 대비 비율과 함께 보인다", () => {
  const traded = (over: Partial<Bar>, prev: Bar | null, period: Period) =>
    legendParts({ bar: bar(over), prev, isCurrent: false, isIndex: false, period }).cells.at(-1);
  const prev = bar({ a: 7_896_188_000_000 });
  for (const period of ["D", "W", "M", "Q", "Y"] as const) {
    expect(traded({ a: 10_534_607_000_000 }, prev, period)).toEqual(["대금", "10.5조", { text: "+133.41%", dir: "up" }]);
  }
  const flat = { h: 10_000, l: 10_000, c: 10_000 };
  expect(traded({ ...flat, v: 5_000 }, bar({ ...flat, v: 10_000 }), "1m")).toEqual(["대금", "약 5,000만", { text: "50.00%", dir: "down" }]);
  expect(traded({ ...flat, v: 0 }, null, "1m")).toEqual(["대금", "0", null]);
});

test("지수 거래대금은 일봉 이상에서만 보이고 받지 못한 봉은 비워 둔다", () => {
  const cells = (over: Partial<Bar>, prev: Bar | null, period: Period) =>
    legendParts({ bar: bar(over), prev, isCurrent: false, isIndex: true, period }).cells;
  expect(cells({ a: 28_982_905_000_000 }, bar({ a: 23_612_859_000_000 }), "D").at(-1)).toEqual(["대금", "29.0조", { text: "+122.74%", dir: "up" }]);
  expect(cells({ a: 28_982_905_000_000 }, bar({}), "D").at(-1)).toEqual(["대금", "29.0조", null]);
  expect(cells({}, bar({ a: 1 }), "Y").at(-1)).toEqual(["대금", "—", null]);
  expect(cells({}, bar({}), "5m").map(([label]) => label)).toEqual(["시", "고", "저", "종", "량"]);
});

class FakeText {
  parentElement: FakeEl | null = null;
  constructor(public data: string) {}
  get textContent(): string { return this.data; }
  remove() {
    if (!this.parentElement) return;
    this.parentElement.nodes.splice(this.parentElement.nodes.indexOf(this), 1);
    this.parentElement = null;
  }
}

class FakeEl {
  className = "";
  title = "";
  hidden = false;
  readonly style: Record<string, string> = {};
  readonly dataset: Record<string, string> = {};
  readonly toggled = new Set<string>();
  readonly nodes: (FakeEl | FakeText)[] = [];
  parentElement: FakeEl | null = null;
  private text = "";

  constructor(readonly tagName: string) {}

  get firstChild(): FakeEl | FakeText | null { return this.nodes[0] ?? null; }
  get children(): FakeEl[] { return this.nodes.filter((n): n is FakeEl => n instanceof FakeEl); }
  get textContent(): string {
    return this.nodes.length > 0 ? this.nodes.map((n) => n.textContent).join("") : this.text;
  }
  set textContent(value: string) {
    this.nodes.length = 0;
    this.text = "";
    if (value !== "") this.append(value);
  }
  append(...items: (FakeEl | FakeText | string)[]) {
    for (const item of items) {
      const node = typeof item === "string" ? new FakeText(item) : item;
      node.remove();
      node.parentElement = this;
      this.nodes.push(node);
    }
  }
  prepend(...items: (FakeEl | FakeText | string)[]) {
    const inserted = items.map((item) => {
      const node = typeof item === "string" ? new FakeText(item) : item;
      node.remove();
      node.parentElement = this;
      return node;
    });
    this.nodes.unshift(...inserted);
  }
  before(...items: (FakeEl | FakeText | string)[]) {
    const parent = this.parentElement;
    if (!parent) return;
    const inserted = items.map((item) => {
      const node = typeof item === "string" ? new FakeText(item) : item;
      node.remove();
      node.parentElement = parent;
      return node;
    });
    const index = parent.nodes.indexOf(this);
    if (index >= 0) parent.nodes.splice(index, 0, ...inserted);
  }
  after(...items: (FakeEl | FakeText | string)[]) {
    const parent = this.parentElement;
    if (!parent) return;
    const inserted = items.map((item) => {
      const node = typeof item === "string" ? new FakeText(item) : item;
      node.remove();
      node.parentElement = parent;
      return node;
    });
    const index = parent.nodes.indexOf(this);
    if (index >= 0) parent.nodes.splice(index + 1, 0, ...inserted);
  }
  replaceChildren(...items: (FakeEl | FakeText | string)[]) {
    for (const node of [...this.nodes]) node.remove();
    this.append(...items);
  }
  remove() {
    if (!this.parentElement) return;
    this.parentElement.nodes.splice(this.parentElement.nodes.indexOf(this), 1);
    this.parentElement = null;
  }
  setAttribute() {}
  toggleAttribute(name: string, force?: boolean) {
    const on = force ?? !this.toggled.has(name);
    if (on) this.toggled.add(name);
    else this.toggled.delete(name);
    return on;
  }
  closest() { return null; }
}

test("범례 OHLC 갱신은 셀 DOM을 다시 만들지 않고 텍스트와 등락률만 제자리에서 바꾼다", () => {
  vi.stubGlobal("Text", FakeText);
  vi.stubGlobal("document", {
    createElement: (tag: string) => new FakeEl(tag),
    createTextNode: (text: string) => new FakeText(text),
    fonts: { addEventListener: () => {}, removeEventListener: () => {}, ready: new Promise(() => {}) },
  });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("MutationObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});

  const parent = new FakeEl("div");
  const legend = new Legend(parent as unknown as HTMLElement, {
    projectRows: () => [],
    readViewport: () => ({ pricePane: null, axisWidth: 72 }),
    applyTier: () => {},
  });
  legend.setDisplay({ showLegend: true, showOhlcChange: true });

  const prev = bar({ c: 70_000, v: 1_000_000 });
  legend.show({ bar: bar({ o: 71_000, h: 72_000, l: 69_000, c: 70_700, v: 500_000 }), prev, isCurrent: false, isIndex: false, period: "D" }, true);
  const ohlc = legend.body.children[0]!.children[0]!.children[0] as unknown as FakeEl;
  const firstCells = [...ohlc.children];
  expect(firstCells).toHaveLength(6);
  expect(firstCells[0]!.textContent).toBe("시71,000 (+1.43%)");

  legend.show({ bar: bar({ o: 68_600, h: 70_000, l: 68_000, c: 69_300, v: 900_000 }), prev, isCurrent: false, isIndex: false, period: "D" }, true);
  expect(ohlc.children).toEqual(firstCells);
  expect(firstCells[0]!.textContent).toBe("시68,600 (−2.00%)");
  expect(firstCells[3]!.textContent).toBe("종69,300 (−1.00%)");
  expect(firstCells[4]!.textContent).toBe("량90만 (90.00%)");

  legend.show({ bar: bar({ o: 68_600, h: 70_000, l: 68_000, c: 69_300, v: 900_000 }), prev: null, isCurrent: false, isIndex: false, period: "D" }, true);
  expect(ohlc.children).toEqual(firstCells);
  expect(firstCells[0]!.textContent).toBe("시68,600");

  for (const period of ["3m", "W", "M", "Q", "Y"] as const) {
    legend.show(null);
    legend.show({ bar: bar({ o: 71_400, h: 72_100, l: 69_300, c: 70_000, v: 500_000 }), prev, isCurrent: false, isIndex: false, period }, false);
    expect(ohlc.children).toEqual(firstCells);
    expect(firstCells.map((cell) => cell.textContent)).toEqual([
      "시71,400 (+2.00%)",
      "고72,100 (+3.00%)",
      "저69,300 (−1.00%)",
      "종70,000 (0.00%)",
      "량50만 (50.00%)",
      "대금약 352억 (49.86%)",
    ]);
    expect(firstCells.map((cell) => cell.children[1]?.className)).toEqual([
      "text-up",
      "text-up",
      "text-down",
      "text-text-2",
      "text-down",
      "text-down",
    ]);
  }
  legend.dispose();
});

test("범례 머리줄의 정규장 배지는 setHead의 regularHoursOnly에 따라 보이고 숨는다", () => {
  const raf = vi.fn(() => 1);
  vi.stubGlobal("Text", FakeText);
  vi.stubGlobal("document", {
    createElement: (tag: string) => new FakeEl(tag),
    createTextNode: (text: string) => new FakeText(text),
    fonts: { addEventListener: () => {}, removeEventListener: () => {}, ready: new Promise(() => {}) },
  });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("MutationObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal("requestAnimationFrame", raf);
  vi.stubGlobal("cancelAnimationFrame", () => {});

  const parent = new FakeEl("div");
  const legend = new Legend(parent as unknown as HTMLElement, {
    projectRows: () => [],
    readViewport: () => ({ pricePane: null, axisWidth: 72 }),
    applyTier: () => {},
  });
  const head = (legend.root as unknown as FakeEl).children[0]!;
  const badge = head.children.find((child) => "regularHoursBadge" in child.dataset);
  expect(badge).toBeDefined();
  expect(badge!.textContent).toBe("정규장");
  expect(badge!.title).toBe("정규장(09:00~15:30) 봉만 표시 중 · 통합·KRX에 적용되며 NXT는 전체 시간(08:00~20:00)을 표시합니다");
  expect(badge!.hidden).toBe(true);

  legend.setHead({ name: "삼성전자", sub: "005930", regularHoursOnly: true });
  expect(badge!.hidden).toBe(false);
  expect(raf).toHaveBeenCalledTimes(1);

  legend.setHead({ name: "삼성전자", sub: "005930", regularHoursOnly: true });
  expect(raf).toHaveBeenCalledTimes(1);

  legend.setHead({ name: "삼성전자", sub: "005930", regularHoursOnly: false });
  expect(badge!.hidden).toBe(true);
  legend.dispose();
});

test("setTopRowMaxRight는 showLegend 여부와 무관하게 머리줄에 maxWidth를 걸고 범례 머리줄에 주기 요소를 두지 않는다", () => {
  vi.stubGlobal("Text", FakeText);
  vi.stubGlobal("document", {
    createElement: (tag: string) => new FakeEl(tag),
    createTextNode: (text: string) => new FakeText(text),
    fonts: { addEventListener: () => {}, removeEventListener: () => {}, ready: new Promise(() => {}) },
  });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("MutationObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});

  const parent = new FakeEl("div");
  const legend = new Legend(parent as unknown as HTMLElement, {
    projectRows: () => [],
    readViewport: () => ({ pricePane: null, axisWidth: 72 }),
    applyTier: () => {},
  });
  const head = (legend.root as unknown as FakeEl).children[0]!;
  const sub = head.children.find((child) => "legendSub" in child.dataset)!;
  const priceRow = head.children.find((child) => "priceRow" in child.dataset)!;
  expect(head.children.find((child) => "legendPeriod" in child.dataset)).toBeUndefined();

  legend.setHead({ name: "삼성전자", sub: "005930" });
  legend.show({ bar: bar({}), prev: null, isCurrent: false, isIndex: false, period: "D" });

  legend.setTopRowMaxRight(320.8);
  expect(head.style.maxWidth).toBe("308px");

  legend.setDisplay({ showLegend: false, showOhlcChange: false });
  expect(head.hidden).toBe(false);
  expect(sub.hidden).toBe(true);
  expect(priceRow.hidden).toBe(true);
  expect((legend.body as unknown as FakeEl).hidden).toBe(true);
  expect(head.style.maxWidth).toBe("308px");

  legend.setDisplay({ showLegend: true, showOhlcChange: false });
  expect(sub.hidden).toBe(false);
  expect(priceRow.hidden).toBe(false);
  expect((legend.body as unknown as FakeEl).hidden).toBe(false);
  expect(head.style.maxWidth).toBe("308px");

  legend.setTopRowMaxRight(40);
  expect(head.style.maxWidth).toBe("48px");

  legend.setTopRowMaxRight(null);
  expect(head.style.maxWidth).toBe("");
  legend.dispose();
});

test("refreshPresentation은 압축 단계가 넘쳐 최소 단계로 내려갈 때 applyTier를 최종 단계 한 번만 부른다", () => {
  const rafQueue: (() => void)[] = [];
  class RectFakeEl extends FakeEl {
    inert = false;
    constructor(tag: string, private width = 0) { super(tag); }
    cloneNode(deep?: boolean): RectFakeEl {
      const copy = new RectFakeEl(this.tagName, this.width);
      copy.className = this.className;
      Object.assign(copy.dataset, this.dataset);
      if (deep) {
        for (const node of this.nodes) {
          copy.append(node instanceof FakeText ? new FakeText(node.data) : (node as RectFakeEl).cloneNode(true));
        }
      }
      return copy;
    }
    querySelector(selector: string): RectFakeEl | null {
      const attr = /^\[data-([a-z-]+)\]$/.exec(selector);
      if (!attr) return null;
      const key = attr[1]!.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      for (const node of this.querySelectorAll()) {
        if (key in node.dataset) return node;
      }
      return null;
    }
    querySelectorAll(): RectFakeEl[] {
      const out: RectFakeEl[] = [];
      for (const child of this.children) {
        const rectChild = child as RectFakeEl;
        out.push(rectChild, ...rectChild.querySelectorAll());
      }
      return out;
    }
    getBoundingClientRect() { return { x: 0, y: 0, left: 0, top: 0, right: this.width, bottom: 20, width: this.width, height: 20 }; }
    getClientRects() { return this.width > 0 ? [this.getBoundingClientRect()] : []; }
  }
  vi.stubGlobal("document", {
    createElement: (tag: string) => new RectFakeEl(tag),
    createTextNode: (text: string) => new FakeText(text),
    createRange: () => ({ selectNodeContents: () => {}, getClientRects: () => [] }),
    fonts: { addEventListener: () => {}, removeEventListener: () => {}, ready: new Promise(() => {}) },
  });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("MutationObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => { rafQueue.push(cb); return rafQueue.length; });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal("getComputedStyle", () => ({ font: "", letterSpacing: "", fontFeatureSettings: "", fontVariantNumeric: "", paddingLeft: "0px", paddingRight: "0px", borderLeftWidth: "0px", borderRightWidth: "0px" }));

  const parent = new RectFakeEl("div", 360);
  const applied: string[] = [];
  const projectedTiers: string[] = [];
  const legend = new Legend(parent as unknown as HTMLElement, {
    projectRows: (tier) => {
      projectedTiers.push(tier);
      const root = new RectFakeEl("div", tier === "compact" ? 340 : 120);
      return [{ root: root as unknown as HTMLElement, fields: [] }];
    },
    readViewport: () => ({ pricePane: { top: 0, height: 300 }, axisWidth: 72 }),
    applyTier: (tier) => { applied.push(tier); },
  });

  legend.fit("content");
  while (rafQueue.length > 0) rafQueue.shift()!();

  expect(projectedTiers).toEqual(["compact", "minimal"]);
  expect(applied).toEqual(["minimal"]);
  expect(legend.symbolAnchor.dataset.chartControl).toBe("");

  legend.setHead({ name: "삼성전자", sub: "005930" });
  legend.setDisplay({ showLegend: false, showOhlcChange: false });
  const projection = (legend as unknown as { projection(): { root: RectFakeEl } }).projection();
  expect(projection.root.toggled.has("data-bare")).toBe(true);
  legend.dispose();
});

test("refreshPresentation이 avoid 상자를 바꾸면 onAvoidChange를 부르고 flushPresentation은 rAF를 취소해 즉시 반영한다", () => {
  const rafQueue = new Map<number, () => void>();
  let nextRaf = 1;
  class BoxFakeEl extends FakeEl {
    inert = false;
    constructor(tag: string, private width = 0) { super(tag); }
    cloneNode(deep?: boolean): BoxFakeEl {
      const copy = new BoxFakeEl(this.tagName, this.width);
      copy.className = this.className;
      Object.assign(copy.dataset, this.dataset);
      if (deep) {
        for (const node of this.nodes) {
          copy.append(node instanceof FakeText ? new FakeText(node.data) : (node as BoxFakeEl).cloneNode(true));
        }
      }
      return copy;
    }
    querySelector() { return null; }
    querySelectorAll(): BoxFakeEl[] {
      const out: BoxFakeEl[] = [];
      for (const child of this.children) {
        const boxChild = child as BoxFakeEl;
        out.push(boxChild, ...boxChild.querySelectorAll());
      }
      return out;
    }
    getBoundingClientRect() { return { x: 0, y: 0, left: 0, top: 0, right: this.width, bottom: 20, width: this.width, height: 20 }; }
    getClientRects() { return this.width > 0 ? [this.getBoundingClientRect()] : []; }
  }
  vi.stubGlobal("document", {
    createElement: (tag: string) => new BoxFakeEl(tag),
    createTextNode: (text: string) => new FakeText(text),
    createRange: () => ({ selectNodeContents: () => {}, getClientRects: () => [] }),
    fonts: { addEventListener: () => {}, removeEventListener: () => {}, ready: new Promise(() => {}) },
  });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("MutationObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
    const id = nextRaf++;
    rafQueue.set(id, cb);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => { rafQueue.delete(id); });
  vi.stubGlobal("getComputedStyle", () => ({ font: "", letterSpacing: "", fontFeatureSettings: "", fontVariantNumeric: "", paddingLeft: "0px", paddingRight: "0px", borderLeftWidth: "0px", borderRightWidth: "0px" }));

  let projectedWidth = 180;
  let avoidChanges = 0;
  const parent = new BoxFakeEl("div", 900);
  const legend = new Legend(parent as unknown as HTMLElement, {
    projectRows: () => [{ root: new BoxFakeEl("div", projectedWidth) as unknown as HTMLElement, fields: [] }],
    readViewport: () => ({ pricePane: { top: 0, height: 300 }, axisWidth: 72 }),
    applyTier: () => {},
    onAvoidChange: () => { avoidChanges++; },
  });

  legend.fit("content");
  for (const cb of [...rafQueue.values()]) cb();
  rafQueue.clear();
  expect(legend.avoidBoxes).toEqual([{ left: 0, top: 0, right: 180, bottom: 20 }]);
  expect(avoidChanges).toBe(1);

  legend.fit("content");
  for (const cb of [...rafQueue.values()]) cb();
  rafQueue.clear();
  expect(avoidChanges).toBe(1);

  projectedWidth = 340;
  legend.fit("content");
  for (const cb of [...rafQueue.values()]) cb();
  rafQueue.clear();
  expect(legend.avoidBoxes).toEqual([{ left: 0, top: 0, right: 340, bottom: 20 }]);
  expect(avoidChanges).toBe(2);

  projectedWidth = 420;
  legend.fit("content");
  expect(rafQueue.size).toBe(1);
  legend.flushPresentation();
  expect(rafQueue.size).toBe(0);
  expect(legend.avoidBoxes).toEqual([{ left: 0, top: 0, right: 420, bottom: 20 }]);
  expect(avoidChanges).toBe(2);

  legend.dispose();
});
