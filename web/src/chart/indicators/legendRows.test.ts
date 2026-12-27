import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { indicatorsPinnedOpen, resetIndicatorsPinnedCache } from "../legendFold";
import { TrackedValues } from "../legendShapes";
import type { IndicatorRow } from "./layer";
import { IndicatorLegend } from "./legendRows";

class FakeElement {
  className = "";
  textContent = "";
  innerHTML = "";
  title = "";
  type = "";
  hidden = false;
  open = false;
  onclick: unknown = null;
  readonly dataset: Record<string, string> = {};
  readonly style = { removeProperty: () => {}, setProperty: () => {} } as unknown as Record<string, string>;
  readonly classList = { toggle: () => {} };
  readonly children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  private readonly attributes = new Map<string, string>();
  private readonly listeners = new Map<string, ((event: Record<string, unknown>) => void)[]>();

  constructor(readonly tagName: string) {}

  get firstElementChild(): FakeElement | null { return this.children[0] ?? null; }
  get lastElementChild(): FakeElement | null { return this.children[this.children.length - 1] ?? null; }
  get isConnected(): boolean { return false; }
  append(...nodes: FakeElement[]) { for (const node of nodes) { node.remove(); node.parentElement = this; this.children.push(node); } }
  replaceChildren(...nodes: FakeElement[]) { for (const child of [...this.children]) child.remove(); this.append(...nodes); }
  remove() {
    const parent = this.parentElement;
    if (!parent) return;
    parent.children.splice(parent.children.indexOf(this), 1);
    this.parentElement = null;
  }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  getAttribute(name: string) { return this.attributes.get(name) ?? null; }
  removeAttribute(name: string) { this.attributes.delete(name); }
  hasAttribute(name: string) { return this.attributes.has(name); }
  toggleAttribute(name: string, force: boolean) { if (force) this.attributes.set(name, ""); else this.attributes.delete(name); return force; }
  addEventListener(type: string, listener: (event: Record<string, unknown>) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, listener: (event: Record<string, unknown>) => void) {
    const list = this.listeners.get(type);
    if (!list) return;
    const index = list.indexOf(listener);
    if (index >= 0) list.splice(index, 1);
  }
  dispatch(type: string, event: Record<string, unknown> = {}) {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
  contains(node: unknown): boolean {
    if (node === this) return true;
    return this.children.some((child) => child.contains(node));
  }
  querySelectorAll() { return []; }
  getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  closest() { return null; }
  focus() {}
}

beforeEach(() => {
  vi.stubGlobal("document", { createElement: (tag: string) => new FakeElement(tag), activeElement: null });
  vi.stubGlobal("Element", FakeElement);
  vi.stubGlobal("Text", class {});
  vi.stubGlobal("HTMLElement", FakeElement);
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
  vi.stubGlobal("getComputedStyle", () => ({ marginTop: "0px" }));
  resetIndicatorsPinnedCache();
});

afterEach(() => {
  vi.useRealTimers();
  resetIndicatorsPinnedCache();
  vi.unstubAllGlobals();
});

const movingAverage = (period: number): IndicatorRow => ({ id: `ma${period}`, name: `이동평균 ${period}`, color: "#000", values: [], state: "ok", panel: null });
const volume = (panel: IndicatorRow["panel"]): IndicatorRow => ({ id: "volume", name: "거래량", color: "#000", values: [], state: "ok", panel });
const MOVING_AVERAGES = [5, 10, 20, 60, 120, 200, 240].map(movingAverage);
const VOLUME_PANE = volume({ index: 0, count: 1 });
const VOLUME_ON_PRICE = volume(null);

function foldButtonOf(legend: IndicatorLegend): FakeElement {
  return (legend.priceBox as unknown as FakeElement).children.find((child) => "indicatorFold" in child.dataset)!;
}

function rowsBoxOf(legend: IndicatorLegend): FakeElement {
  return (legend.priceBox as unknown as FakeElement).children.find((child) => "indicatorFoldPanel" in child.dataset)!;
}

function foldLabel(legend: IndicatorLegend): string {
  return foldButtonOf(legend).firstElementChild?.textContent ?? "";
}

function newLegend(): IndicatorLegend {
  return new IndicatorLegend(document.createElement("div"), () => {});
}

test("배치 줄보다 그리는 줄의 가격 줄이 적으면 알약은 그리는 줄의 가격 줄을 센다", () => {
  const legend = newLegend();
  legend.setLayoutRows([...MOVING_AVERAGES, VOLUME_ON_PRICE], []);
  expect(foldLabel(legend)).toBe("지표 8개 접기");
  legend.render([...MOVING_AVERAGES, VOLUME_PANE], []);
  expect(foldLabel(legend)).toBe("지표 7개 접기");
});

test("배치 줄보다 그리는 줄의 가격 줄이 많으면 알약은 그리는 줄의 가격 줄을 센다", () => {
  const legend = newLegend();
  legend.setLayoutRows([...MOVING_AVERAGES.slice(0, 4), VOLUME_PANE], []);
  expect(foldLabel(legend)).toBe("지표 4개 접기");
  legend.render([...MOVING_AVERAGES.slice(0, 5), VOLUME_PANE], []);
  expect(foldLabel(legend)).toBe("지표 5개 접기");
});

test("배치 줄과 그리는 줄의 가격 줄 수가 같으면 그리기가 알약을 다시 맞추지 않는다", () => {
  const legend = newLegend();
  legend.setLayoutRows([...MOVING_AVERAGES, VOLUME_PANE], []);
  const label = foldButtonOf(legend).firstElementChild;
  legend.render([...MOVING_AVERAGES, VOLUME_PANE], []);
  expect(foldButtonOf(legend).firstElementChild).toBe(label);
  expect(foldLabel(legend)).toBe("지표 7개 접기");
});

test("setLayoutRows는 같은 모양 갱신에는 false, 모양·상태·줄 바뀜에는 true를 돌려준다", () => {
  const legend = newLegend();
  const row = movingAverage(5);
  const slot = new TrackedValues();
  slot.setAll(["71,200", "72,300"]);
  expect(legend.setLayoutRows([row], [{ id: row.id, slots: [slot.values] }])).toBe(true);
  slot.setAt(1, "79,800");
  expect(legend.setLayoutRows([row], [{ id: row.id, slots: [slot.values] }])).toBe(false);
  slot.setAt(1, "100,000");
  expect(legend.setLayoutRows([row], [{ id: row.id, slots: [slot.values] }])).toBe(true);
  slot.setAt(1, "75,000");
  expect(legend.setLayoutRows([row], [{ id: row.id, slots: [slot.values] }])).toBe(true);
  expect(legend.setLayoutRows([{ ...row, state: "hidden" }], [{ id: row.id, slots: [] }])).toBe(true);
  expect(legend.setLayoutRows([{ ...row, state: "hidden" }], [{ id: row.id, slots: [] }])).toBe(false);
});

test("지표 범례 줄은 이름과 단추에만 title을 두고 줄 컨테이너에는 중복 title을 두지 않는다", () => {
  const overlay = new FakeElement("div");
  const legend = new IndicatorLegend(overlay as unknown as HTMLElement, () => {});
  const ma = movingAverage(20);
  legend.render([ma, VOLUME_PANE], []);
  const rowsBox = rowsBoxOf(legend);
  const priceRow = rowsBox.children[0]!;
  const panelRow = overlay.children[0]!;
  const nameOf = (row: FakeElement) => row.children.find((child) => "indicatorEdit" in child.dataset);
  expect(priceRow.title).toBe("");
  expect(nameOf(priceRow)?.title).toBe(ma.name);
  expect(panelRow.title).toBe("");
  expect(nameOf(panelRow)?.title).toBe(VOLUME_PANE.name);
});

test("범례 줄의 조작은 숨기기, 설정, 코드, 지우기이고, 접힌 패널에서만 펼치기 화살표가 나온다", () => {
  const overlay = new FakeElement("div");
  const legend = new IndicatorLegend(overlay as unknown as HTMLElement, () => {});
  legend.render([VOLUME_PANE], [{ top: 0, height: 300 }, { top: 300, height: 100 }]);
  const panelRow = overlay.children[0]!;
  const tools = panelRow.children.find((child) => "indicatorTools" in child.dataset)!;
  const buttonOf = (cmd: string) => tools.children.find((child) => child.dataset.indicatorCommand === cmd)!;
  expect(tools.children.map((child) => child.dataset.indicatorCommand)).toEqual(["collapse", "toggle", "settings", "code", "remove"]);
  expect(buttonOf("settings").getAttribute("aria-label")).toBe(`${VOLUME_PANE.name} 설정`);
  expect(buttonOf("code").hidden).toBe(true);
  expect(buttonOf("collapse").hidden).toBe(true);
  expect("fade" in buttonOf("toggle").dataset).toBe(true);
  legend.render([volume({ index: 0, count: 1, collapsed: true })], [{ top: 0, height: 300 }, { top: 300, height: 30 }]);
  expect(buttonOf("collapse").hidden).toBe(false);
  expect("fade" in buttonOf("collapse").dataset).toBe(false);
});

test("줄의 설정 단추는 이름과 같은 카드를, 코드 단추는 코드를, 묶음 줄의 네 단추는 묶음 전체 명령을 보낸다", () => {
  const sent: [string, string][] = [];
  const overlay = new FakeElement("div");
  const legend = new IndicatorLegend(overlay as unknown as HTMLElement, (id, command) => sent.push([id, command]));
  const press = (row: FakeElement) => {
    const tools = row.children.find((child) => "indicatorTools" in child.dataset)!;
    const buttons = tools.children.filter((child) => !child.hidden);
    for (const button of buttons) button.dispatch("click");
    return buttons.map((button) => button.dataset.indicatorCommand);
  };
  legend.render([{ ...movingAverage(20), code: true }], []);
  expect(press(rowsBoxOf(legend).children[0]!)).toEqual(["toggle", "settings", "code", "remove"]);
  expect(sent.splice(0).map(([, command]) => command)).toEqual(["toggle", "edit", "code", "remove"]);

  legend.render([{ ...groupedMa(5), code: true }, { ...groupedMa(20), code: true }], []);
  expect(press(rowsBoxOf(legend).children[0]!)).toEqual(["toggle", "settings", "code", "remove"]);
  expect(sent).toEqual([["sma5", "toggleGroup"], ["sma5", "editGroup"], ["sma5", "code"], ["sma5", "removeGroup"]]);
});

test("이름 끝의 숫자 설정값은 눌러서 바꾸는 토큰으로 나누고 줄 글자는 그대로 읽힌다", () => {
  const edits: (string | undefined)[] = [];
  const overlay = new FakeElement("div");
  const legend = new IndicatorLegend(overlay as unknown as HTMLElement, (_id, _command, _anchor, field) => edits.push(field));
  const ma = { ...movingAverage(20), tokens: [{ key: "period", text: "20" }] };
  legend.render([ma], []);
  const row = rowsBoxOf(legend).children[0]!;
  const name = row.children.find((child) => "indicatorEdit" in child.dataset)!;
  const tokens = row.children.find((child) => "indicatorTokens" in child.dataset)!;
  expect(name.textContent).toBe(ma.name.slice(0, -2));
  expect(name.children).toHaveLength(0);
  expect(name.title).toBe(ma.name);
  expect(tokens.hidden).toBe(false);
  expect(tokens.children.map((child) => [child.dataset.indicatorToken, child.textContent])).toEqual([["period", "20"]]);
});

test("지표 4개는 저장값이 없으면 기본 펼침으로 시작하고, 1클릭으로 접힘·펼침을 전환하며 호버로 열리지 않는다", () => {
  const onFoldChange = vi.fn();
  const legend = new IndicatorLegend(document.createElement("div"), () => {}, onFoldChange);
  legend.render(MOVING_AVERAGES.slice(0, 4), []);
  const box = legend.priceBox as unknown as FakeElement;
  const rowsBox = box.children[0]!;
  const fold = box.children[1]!;

  expect(indicatorsPinnedOpen()).toBe(true);
  expect(box.hasAttribute("data-folded")).toBe(false);
  expect(box.hasAttribute("data-open")).toBe(false);
  expect(fold.getAttribute("aria-expanded")).toBe("true");
  expect(fold.lastElementChild?.dataset.foldCaret).toBe("up");
  expect(rowsBox.children).toHaveLength(4);
  expect("chartControl" in rowsBox.dataset).toBe(false);

  fold.dispatch("click");
  expect(indicatorsPinnedOpen()).toBe(false);
  expect(box.hasAttribute("data-folded")).toBe(true);
  expect(box.hasAttribute("data-open")).toBe(false);
  expect(fold.getAttribute("aria-expanded")).toBe("false");
  expect(fold.lastElementChild?.dataset.foldCaret).toBe("down");
  expect("chartControl" in rowsBox.dataset).toBe(true);
  expect(onFoldChange).toHaveBeenCalledTimes(1);

  fold.dispatch("pointerenter", { pointerType: "mouse" });
  expect(box.hasAttribute("data-folded")).toBe(true);
  expect(box.hasAttribute("data-open")).toBe(false);
  expect(fold.getAttribute("aria-expanded")).toBe("false");
  expect(indicatorsPinnedOpen()).toBe(false);

  fold.dispatch("click");
  expect(indicatorsPinnedOpen()).toBe(true);
  expect(box.hasAttribute("data-folded")).toBe(false);
  expect(box.hasAttribute("data-open")).toBe(false);
  expect(fold.getAttribute("aria-expanded")).toBe("true");
  expect(fold.lastElementChild?.dataset.foldCaret).toBe("up");
  expect("chartControl" in rowsBox.dataset).toBe(false);
  expect(onFoldChange).toHaveBeenCalledTimes(2);
  legend.dispose();
});

test("최소 단계의 지표 버튼은 1클릭으로 플로팅 목록을 열고 다시 클릭하면 닫는다", () => {
  const legend = newLegend();
  legend.render(MOVING_AVERAGES.slice(0, 4), []);
  legend.setTier("minimal");
  const box = legend.priceBox as unknown as FakeElement;
  const fold = foldButtonOf(legend);

  expect(box.hasAttribute("data-folded")).toBe(true);
  expect(box.hasAttribute("data-open")).toBe(false);
  expect(fold.getAttribute("aria-expanded")).toBe("false");
  expect(fold.lastElementChild?.dataset.foldCaret).toBe("down");

  fold.dispatch("click");
  expect(box.hasAttribute("data-folded")).toBe(true);
  expect(box.hasAttribute("data-open")).toBe(true);
  expect(fold.getAttribute("aria-expanded")).toBe("true");
  expect(fold.lastElementChild?.dataset.foldCaret).toBe("up");
  expect(indicatorsPinnedOpen()).toBe(true);

  fold.dispatch("click");
  expect(box.hasAttribute("data-folded")).toBe(true);
  expect(box.hasAttribute("data-open")).toBe(false);
  expect(fold.getAttribute("aria-expanded")).toBe("false");
  expect(fold.lastElementChild?.dataset.foldCaret).toBe("down");
  legend.dispose();
});

test("서로 다른 cellId의 지표 범례는 각자 독립적으로 접히고 펼쳐진다", () => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
  });
  resetIndicatorsPinnedCache();

  const onFoldA = vi.fn();
  const onFoldB = vi.fn();
  const legendA = new IndicatorLegend(document.createElement("div"), () => {}, onFoldA, "cell-0");
  const legendB = new IndicatorLegend(document.createElement("div"), () => {}, onFoldB, "cell-1");
  legendA.render(MOVING_AVERAGES.slice(0, 4), []);
  legendB.render(MOVING_AVERAGES.slice(0, 4), []);

  const boxA = legendA.priceBox as unknown as FakeElement;
  const foldA = foldButtonOf(legendA);
  const boxB = legendB.priceBox as unknown as FakeElement;
  const foldB = foldButtonOf(legendB);

  expect(boxA.hasAttribute("data-folded")).toBe(false);
  expect(boxB.hasAttribute("data-folded")).toBe(false);

  foldA.dispatch("click");
  expect(boxA.hasAttribute("data-folded")).toBe(true);
  expect(foldA.getAttribute("aria-expanded")).toBe("false");
  expect(boxB.hasAttribute("data-folded")).toBe(false);
  expect(foldB.getAttribute("aria-expanded")).toBe("true");
  expect(onFoldA).toHaveBeenCalledTimes(1);
  expect(onFoldB).toHaveBeenCalledTimes(0);

  legendB.setCellId("cell-0");
  expect(boxB.hasAttribute("data-folded")).toBe(true);
  expect(foldB.getAttribute("aria-expanded")).toBe("false");

  legendA.dispose();
  legendB.dispose();
});

test("가격 오버레이 지표 1~3개도 압축 단계에서 접기 버튼이 항상 보이고 클릭으로 접기·펼치기가 전환된다", () => {
  const onFoldChange = vi.fn();
  const legend = new IndicatorLegend(document.createElement("div"), () => {}, onFoldChange);
  const box = legend.priceBox as unknown as FakeElement;
  const fold = foldButtonOf(legend);

  for (const count of [1, 2, 3]) {
    legend.render(MOVING_AVERAGES.slice(0, count), []);
    expect(fold.hidden).toBe(false);
    expect(foldLabel(legend)).toBe(`지표 ${count}개 접기`);
    expect(box.hasAttribute("data-folded")).toBe(false);
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    expect(fold.lastElementChild?.dataset.foldCaret).toBe("up");
  }

  fold.dispatch("click");
  expect(indicatorsPinnedOpen()).toBe(false);
  expect(box.hasAttribute("data-folded")).toBe(true);
  expect(fold.getAttribute("aria-expanded")).toBe("false");
  expect(fold.lastElementChild?.dataset.foldCaret).toBe("down");

  legend.render(MOVING_AVERAGES.slice(0, 1), []);
  expect(fold.hidden).toBe(false);
  expect(foldLabel(legend)).toBe("지표 1개 펼치기");
  expect(box.hasAttribute("data-folded")).toBe(true);
  expect(fold.getAttribute("aria-expanded")).toBe("false");

  fold.dispatch("click");
  expect(indicatorsPinnedOpen()).toBe(true);
  expect(box.hasAttribute("data-folded")).toBe(false);
  expect(fold.getAttribute("aria-expanded")).toBe("true");
  expect(fold.lastElementChild?.dataset.foldCaret).toBe("up");
  expect(onFoldChange).toHaveBeenCalledTimes(2);

  legend.render([VOLUME_PANE], []);
  expect(fold.hidden).toBe(true);
  legend.dispose();
});

test("가격 오버레이 지표 1~3개를 모두 숨겨도 지표 접기 버튼이 유지되고 접기·펼치기가 동작한다", () => {
  const legend = newLegend();
  const threeVisible = MOVING_AVERAGES.slice(0, 3);
  const threeHidden = threeVisible.map((row) => ({ ...row, state: "hidden" as const }));
  const box = legend.priceBox as unknown as FakeElement;
  const fold = foldButtonOf(legend);

  legend.render(threeVisible, []);
  expect(fold.hidden).toBe(false);
  expect(fold.hasAttribute("data-all-hidden")).toBe(false);
  expect(foldLabel(legend)).toBe("지표 3개 접기");
  expect(fold.getAttribute("aria-expanded")).toBe("true");
  expect(box.hasAttribute("data-folded")).toBe(false);

  legend.render(threeHidden, []);
  expect(fold.hidden).toBe(false);
  expect(fold.hasAttribute("data-all-hidden")).toBe(true);
  expect(foldLabel(legend)).toBe("지표 3개 접기");
  expect(fold.getAttribute("aria-expanded")).toBe("true");
  expect(box.hasAttribute("data-folded")).toBe(false);

  fold.dispatch("click");
  expect(fold.hidden).toBe(false);
  expect(box.hasAttribute("data-folded")).toBe(true);
  expect(fold.getAttribute("aria-expanded")).toBe("false");
  expect(fold.lastElementChild?.dataset.foldCaret).toBe("down");

  fold.dispatch("click");
  expect(box.hasAttribute("data-folded")).toBe(false);
  expect(fold.getAttribute("aria-expanded")).toBe("true");
  expect(fold.lastElementChild?.dataset.foldCaret).toBe("up");

  legend.render([threeVisible[0]!, ...threeHidden.slice(1)], []);
  expect(fold.hidden).toBe(false);
  expect(fold.hasAttribute("data-all-hidden")).toBe(false);

  legend.render([], []);
  expect(fold.hidden).toBe(true);
  legend.dispose();
});

test("가격 오버레이 지표 4개 이상을 모두 숨겨도 지표 N 버튼과 접기 상태가 유지된다", () => {
  const legend = newLegend();
  const fourHidden = MOVING_AVERAGES.slice(0, 4).map((row) => ({ ...row, state: "hidden" as const }));
  const box = legend.priceBox as unknown as FakeElement;
  const fold = foldButtonOf(legend);

  legend.render(fourHidden, []);
  expect(fold.hidden).toBe(false);
  expect(fold.hasAttribute("data-all-hidden")).toBe(true);
  expect(foldLabel(legend)).toBe("지표 4개 접기");
  expect(fold.getAttribute("aria-expanded")).toBe("true");

  fold.dispatch("click");
  expect(fold.hidden).toBe(false);
  expect(box.hasAttribute("data-folded")).toBe(true);
  expect(fold.getAttribute("aria-expanded")).toBe("false");
  legend.dispose();
});

test("projection은 후보 단계만 계산하고 현재 단계와 열린 드롭다운 상태를 훼손하지 않는다", () => {
  const legend = newLegend();
  legend.render(MOVING_AVERAGES.slice(0, 3), []);
  legend.setTier("minimal");
  const box = legend.priceBox as unknown as FakeElement;
  const fold = foldButtonOf(legend);

  fold.dispatch("click");
  expect(box.hasAttribute("data-open")).toBe(true);

  const compactProjection = legend.projection("compact");
  const compactRoot = compactProjection.root as unknown as FakeElement;
  expect(compactRoot.hasAttribute("data-folded")).toBe(false);
  expect(compactRoot.children).toHaveLength(2);
  expect("indicatorFoldPanel" in compactRoot.children[0]!.dataset).toBe(true);
  expect(compactRoot.lastElementChild?.firstElementChild?.textContent).toBe("지표 3개 접기");
  expect(compactRoot.lastElementChild?.lastElementChild?.dataset.foldCaret).toBe("up");

  const minimalProjection = legend.projection("minimal");
  const minimalRoot = minimalProjection.root as unknown as FakeElement;
  expect(minimalRoot.hasAttribute("data-folded")).toBe(true);
  expect(minimalRoot.children).toHaveLength(2);
  expect("indicatorFoldPanel" in minimalRoot.children[0]!.dataset).toBe(true);
  expect(minimalRoot.lastElementChild?.firstElementChild?.textContent).toBe("지표 3개 펼치기");

  legend.setTier("minimal");
  expect(box.hasAttribute("data-open")).toBe(true);
  legend.dispose();
});

test("접힌 압축 단계에서 펼침을 눌렀다가 넘침으로 최소 단계가 되면 플로팅 목록을 바로 열어 둔다", () => {
  const legend = newLegend();
  legend.render(MOVING_AVERAGES.slice(0, 4), []);
  const box = legend.priceBox as unknown as FakeElement;
  const fold = foldButtonOf(legend);

  fold.dispatch("click");
  expect(box.hasAttribute("data-folded")).toBe(true);

  fold.dispatch("click");
  expect(box.hasAttribute("data-folded")).toBe(false);
  legend.setTier("minimal");
  expect(box.hasAttribute("data-folded")).toBe(true);
  expect(box.hasAttribute("data-open")).toBe(true);
  expect(fold.getAttribute("aria-expanded")).toBe("true");

  legend.setTier("compact");
  expect(box.hasAttribute("data-open")).toBe(false);
  legend.setTier("minimal");
  expect(box.hasAttribute("data-open")).toBe(false);
  legend.dispose();
});

test("closeFold는 열린 최소 단계 목록을 닫고 대기 중인 펼침 전환도 취소한다", () => {
  const legend = newLegend();
  legend.render(MOVING_AVERAGES.slice(0, 4), []);
  const box = legend.priceBox as unknown as FakeElement;
  const fold = foldButtonOf(legend);

  legend.setTier("minimal");
  fold.dispatch("click");
  expect(box.hasAttribute("data-open")).toBe(true);
  expect(fold.getAttribute("aria-expanded")).toBe("true");

  legend.closeFold();
  expect(box.hasAttribute("data-open")).toBe(false);
  expect(fold.getAttribute("aria-expanded")).toBe("false");

  legend.setTier("compact");
  fold.dispatch("click");
  expect(box.hasAttribute("data-folded")).toBe(true);
  fold.dispatch("click");
  legend.closeFold();
  legend.setTier("minimal");
  expect(box.hasAttribute("data-open")).toBe(false);
  expect(fold.getAttribute("aria-expanded")).toBe("false");
  legend.dispose();
});

test("최소 단계 플로팅 목록은 숨겨진 행 내부 ui-popover와 무관하게 Escape로 닫히고 설정 팝오버가 열렸을 때는 유지된다", () => {
  const listeners = new Map<string, Set<(event: Record<string, unknown>) => void>>();
  let ipPopoverOpen = false;
  vi.stubGlobal("document", {
    createElement: (tag: string) => new FakeElement(tag),
    activeElement: null,
    addEventListener: (type: string, listener: (event: Record<string, unknown>) => void) => {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener: (type: string, listener: (event: Record<string, unknown>) => void) => {
      listeners.get(type)?.delete(listener);
    },
    querySelector: (selector: string) => {
      if (selector === ".ip-popover") return ipPopoverOpen ? new FakeElement("div") : null;
      if (selector.includes(".ui-popover")) return new FakeElement("div");
      return null;
    },
  });
  const dispatchKey = (event: Record<string, unknown>) => {
    for (const listener of listeners.get("keydown") ?? []) listener(event);
  };

  const legend = newLegend();
  legend.render(MOVING_AVERAGES.slice(0, 4), []);
  legend.setTier("minimal");
  const box = legend.priceBox as unknown as FakeElement;
  const fold = foldButtonOf(legend);

  fold.dispatch("click");
  expect(box.hasAttribute("data-open")).toBe(true);

  ipPopoverOpen = true;
  dispatchKey({ key: "Escape", defaultPrevented: false, target: null });
  expect(box.hasAttribute("data-open")).toBe(true);

  ipPopoverOpen = false;
  dispatchKey({ key: "Escape", defaultPrevented: true, target: null });
  expect(box.hasAttribute("data-open")).toBe(true);

  dispatchKey({ key: "Escape", defaultPrevented: false, target: null });
  expect(box.hasAttribute("data-open")).toBe(false);
  expect(fold.getAttribute("aria-expanded")).toBe("false");
  legend.dispose();
});

test("가격 패널 지표 이름 버튼의 Alt+ArrowUp·Alt+ArrowDown은 이동 명령을 내고 보이는 이웃 기준 자리를 계산하며 패널 지표에서는 무시한다", () => {
  const commands: [string, string][] = [];
  const overlay = new FakeElement("div");
  const legend = new IndicatorLegend(overlay as unknown as HTMLElement, (id, cmd) => commands.push([id, cmd]));
  legend.render([movingAverage(5), movingAverage(20), VOLUME_PANE], []);

  const priceRow = rowsBoxOf(legend).children[0]!;
  const priceName = priceRow.children.find((child) => "indicatorEdit" in child.dataset)!;
  expect(priceName.getAttribute("aria-keyshortcuts")).toBe("Alt+ArrowUp Alt+ArrowDown");

  const panelRow = overlay.children[0]!;
  const panelName = panelRow.children.find((child) => "indicatorEdit" in child.dataset)!;
  expect(panelName.getAttribute("aria-keyshortcuts")).toBeNull();

  const preventDefault = vi.fn();
  const stopPropagation = vi.fn();
  priceName.dispatch("keydown", { key: "ArrowDown", altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, preventDefault, stopPropagation });
  priceName.dispatch("keydown", { key: "ArrowUp", altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, preventDefault, stopPropagation });
  priceName.dispatch("keydown", { key: "ArrowDown", altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, preventDefault, stopPropagation });
  panelName.dispatch("keydown", { key: "ArrowUp", altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, preventDefault, stopPropagation });

  expect(commands).toEqual([["ma5", "moveDown"], ["ma5", "moveUp"]]);
  expect(preventDefault).toHaveBeenCalledTimes(2);
  expect(stopPropagation).toHaveBeenCalledTimes(2);
  expect(legend.reorderPlaceForStep("ma5", -1)).toBeNull();
  expect(legend.reorderPlaceForStep("ma5", 1)).toEqual({ afterId: "ma20" });
  expect(legend.reorderPlaceForStep("ma20", -1)).toEqual({ beforeId: "ma5" });
  expect(legend.reorderPlaceForStep("ma20", 1)).toBeNull();

  legend.render([movingAverage(5), VOLUME_PANE], []);
  expect(priceName.getAttribute("aria-keyshortcuts")).toBeNull();
  legend.dispose();
});

const groupedMa = (
  period: number,
  options: { method?: "sma" | "ema"; color?: string; state?: IndicatorRow["state"] } = {},
): IndicatorRow => {
  const method = options.method ?? "sma";
  const label = method === "sma" ? "이동평균" : "이동평균 지수";
  return {
    id: `${method}${period}`,
    name: `${label} ${period}`,
    color: options.color ?? "#111",
    values: [],
    state: options.state ?? "ok",
    panel: null,
    group: { key: `ma:${method}`, label, token: String(period) },
  };
};

const groupButtonsOf = (group: FakeElement): FakeElement[] => group.children.filter((child) => "indicatorGroupItem" in child.dataset);
const groupValuesOf = (group: FakeElement): FakeElement[] => group.children.find((child) => "indicatorValues" in child.dataset)!.children;

test("그룹 키가 같은 이동평균이 1개면 단독 줄로 남는다", () => {
  const legend = newLegend();
  legend.render([groupedMa(20, { color: "var(--ind-1)" })], []);

  const children = rowsBoxOf(legend).children;
  expect(children).toHaveLength(1);
  expect(children[0]!.dataset.indicatorRow).toBe("sma20");
  expect(children[0]!.dataset.indicatorGroup).toBeUndefined();
  legend.dispose();
});

test("같은 키의 이동평균이 2개 이상이면 한 줄로 묶이고 기간 버튼을 누르면 edit 명령을 보낸다", () => {
  const calls: [string, string, unknown][] = [];
  const legend = new IndicatorLegend(document.createElement("div"), (id, cmd, anchor) => calls.push([id, cmd, anchor]));
  legend.render([
    groupedMa(5, { color: "var(--ind-1)" }),
    groupedMa(20, { color: "var(--ind-2)" }),
    groupedMa(60, { color: "var(--ind-3)" }),
    groupedMa(120, { color: "var(--ind-4)" }),
  ], []);

  const children = rowsBoxOf(legend).children;
  expect(children).toHaveLength(1);
  const group = children[0]!;
  expect(group.dataset.indicatorGroup).toBe("ma:sma");
  expect(group.children[0]!.textContent).toBe("이동평균");
  const buttons = groupButtonsOf(group);
  expect(buttons.map((b) => b.textContent)).toEqual(["5", "20", "60", "120"]);
  expect(buttons.map((b) => b.style.color)).toEqual(["var(--ind-1)", "var(--ind-2)", "var(--ind-3)", "var(--ind-4)"]);
  expect(buttons.map((b) => b.dataset.indicatorGroupItem)).toEqual(["sma5", "sma20", "sma60", "sma120"]);

  buttons[2]!.dispatch("click");
  expect(calls).toEqual([["sma60", "edit", buttons[2]]]);
  legend.dispose();
});

test("서로 다른 그룹 키(ma:sma, ma:ema)는 분리된다", () => {
  const legend = newLegend();
  legend.render([
    groupedMa(5, { method: "sma" }),
    groupedMa(10, { method: "ema" }),
    groupedMa(20, { method: "sma" }),
    groupedMa(30, { method: "ema" }),
  ], []);

  const children = rowsBoxOf(legend).children;
  expect(children).toHaveLength(2);
  expect(children[0]!.dataset.indicatorGroup).toBe("ma:sma");
  expect(children[0]!.children[0]!.textContent).toBe("이동평균");
  expect(children[1]!.dataset.indicatorGroup).toBe("ma:ema");
  expect(children[1]!.children[0]!.textContent).toBe("이동평균 지수");
  legend.dispose();
});

test("오류 상태(calc)의 이동평균은 묶지 않고 단독 줄로 남긴다", () => {
  const legend = newLegend();
  legend.render([
    groupedMa(5),
    groupedMa(20, { state: "calc" }),
    groupedMa(60),
  ], []);

  const children = rowsBoxOf(legend).children;
  expect(children).toHaveLength(2);
  expect(children[0]!.dataset.indicatorGroup).toBe("ma:sma");
  expect(groupButtonsOf(children[0]!).map((b) => b.textContent)).toEqual(["5", "60"]);
  expect(children[1]!.dataset.indicatorRow).toBe("sma20");
  legend.dispose();
});

test("숨김 상태의 이동평균은 그룹 안에 남고 data-indicator-state=hidden을 가진다", () => {
  const legend = newLegend();
  legend.render([
    groupedMa(5),
    groupedMa(20, { state: "hidden" }),
  ], []);

  const buttons = groupButtonsOf(rowsBoxOf(legend).children[0]!);
  expect(buttons[0]!.dataset.indicatorState).toBeUndefined();
  expect(buttons[1]!.dataset.indicatorState).toBe("hidden");
  legend.dispose();
});

const valued = (row: IndicatorRow, text: string): IndicatorRow => ({ ...row, values: [{ text, color: row.color }] });

test("묶인 이동평균 줄은 기간 숫자 뒤에 선마다 값을 선 색으로 보이고, 값이 없는 선은 건너뛰며 값이 바뀌면 같은 자리를 고친다", () => {
  const legend = newLegend();
  const ma5 = groupedMa(5, { color: "var(--ind-1)" });
  const ma20 = groupedMa(20, { color: "var(--ind-2)", state: "hidden" });
  const ma60 = groupedMa(60, { color: "var(--ind-3)" });
  legend.render([valued(ma5, "71,200"), ma20, valued(ma60, "69,400")], []);

  const group = rowsBoxOf(legend).children[0]!;
  expect(group.children.map((child) => child.tagName)).toEqual(["button", "button", "button", "button", "button", "span", "span"]);
  expect(group.lastElementChild!.children.map((child) => child.dataset.indicatorCommand)).toEqual(["toggle", "settings", "code", "remove"]);
  expect(group.lastElementChild!.children.every((child) => "chartHoverHide" in child.dataset)).toBe(true);
  const values = [...groupValuesOf(group)];
  expect(values.map((v) => [v.dataset.indicatorGroupValue, v.textContent, v.style.color])).toEqual([
    ["sma5", "71,200", "var(--ind-1)"],
    ["sma60", "69,400", "var(--ind-3)"],
  ]);

  legend.render([valued(ma5, "71,300"), valued({ ...ma20, state: "ok" }, "70,850"), valued(ma60, "69,400")], []);
  const next = groupValuesOf(group);
  expect(next.map((v) => v.textContent)).toEqual(["71,300", "70,850", "69,400"]);
  expect(next[0]).toBe(values[0]);
  expect(next[2]).toBe(values[1]);
  legend.dispose();
});

test("projection은 묶인 이동평균의 값마다 첫 후보를 적고 폭을 잡을 후보 목록을 함께 낸다", () => {
  const legend = newLegend();
  const rows = [groupedMa(5, { color: "var(--ind-1)" }), groupedMa(20, { color: "var(--ind-2)" }), groupedMa(60, { state: "hidden" })];
  legend.setLayoutRows(rows, [
    { id: "sma5", slots: [["71,200", "100,000"]] },
    { id: "sma20", slots: [["70,850", "—"]] },
    { id: "sma60", slots: [] },
  ]);

  const { root, fields } = legend.projection("compact");
  const group = (root as unknown as FakeElement).children[0]!.children[0]!;
  expect(group.dataset.indicatorGroup).toBe("ma:sma");
  expect(groupButtonsOf(group).map((b) => b.textContent)).toEqual(["5", "20", "60"]);
  expect(fields.map(({ element, alternatives }) => [element.textContent, element.style.color, alternatives])).toEqual([
    ["71,200", "var(--ind-1)", ["71,200", "100,000"]],
    ["70,850", "var(--ind-2)", ["70,850", "—"]],
  ]);
  expect(fields.map(({ element }) => element)).toEqual(groupValuesOf(group));
  legend.dispose();
});

test("거절된 지표와 없는 종목은 뱃지에 이유를 그대로 보이고, 이유가 사라지면 뱃지를 숨긴다", () => {
  const overlay = new FakeElement("div");
  const legend = new IndicatorLegend(overlay as unknown as HTMLElement, () => {});
  const badgeOf = () => overlay.children[0]!.children.find((child) => child.className.includes("max-w-[48ch]"))!;
  const shown = () => [badgeOf().hidden, badgeOf().textContent];
  legend.render([{ ...VOLUME_PANE, state: "refused", reason: "15분봉은 30분 차트보다 길어야 합니다" }], []);
  expect(shown()).toEqual([false, "15분봉은 30분 차트보다 길어야 합니다"]);
  legend.render([{ ...VOLUME_PANE, reason: "없는 종목: 999999" }], []);
  expect(shown()).toEqual([false, "없는 종목: 999999"]);
  legend.render([VOLUME_PANE], []);
  expect(shown()).toEqual([true, ""]);
  legend.render([{ ...VOLUME_PANE, state: "calc" }], []);
  expect(shown()).toEqual([false, "계산 오류"]);
});
