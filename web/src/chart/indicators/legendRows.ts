import { AXIS_WIDTH } from "../axisFormat";
import { setText } from "../textNode";
import { domSelect } from "../../ui/domSelect";
import { mountLayer, ownsChartKeyboard } from "../../ui/topLayer";
import { glyphMarkup, iconMarkup, type GlyphName, type MarkupIcon } from "../../ui/icons";
import { axisSlotLabel, type ResolvedAxisSlot } from "./scales";
import { type FinancialReport, indicatorErrorText, type IndicatorRow, type PriceLegendValues } from "./layer";
import type { FinancialDetailRow } from "../financials";
import { indicatorRowsFoldable, indicatorRowsFolded, LEGEND_LEFT, type LegendField, type LegendProjection, type LegendTier } from "../legendProjection";
import { sameSlotSignature, type SlotSignature, slotSignature } from "../legendShapes";
import { indicatorsPinnedOpen, onIndicatorsPinnedChange, setIndicatorsPinnedOpen } from "../legendFold";
import type { PriceReorderPlace } from "../settings";
import { QUICK_MA_PERIODS, type NameToken } from "./kinds";
import { attachValueScrub, type ValueScrubTarget } from "./valueScrub";

export type IndicatorCommand = "edit" | "toggle" | "remove" | "collapse" | "axis" | "editGroup" | "addLine" | "code" | "toggleGroup" | "removeGroup";
export type IndicatorLegendCommand = IndicatorCommand | "moveUp" | "moveDown";

export interface PriceRowBox {
  readonly id: string;
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly width: number;
}

const ROW =
  "group pointer-events-auto flex w-max max-w-full items-center gap-1 overflow-x-clip whitespace-nowrap rounded-s pr-1 text-xs " +
  "bg-[color-mix(in_srgb,var(--chart-bg)_78%,transparent)]";
const BTN = "grid size-[18px] place-items-center rounded-s text-xs text-text-2 hover:bg-raised hover:text-text";
const FOLD_BUTTON = "pointer-events-auto flex min-h-[var(--win-legend-row-h)] w-max items-center gap-1 rounded-s pl-0 pr-2 text-xs text-text-2 hover:text-text bg-[color-mix(in_srgb,var(--chart-bg)_78%,transparent)]";
const ROWS_BOX = "flex flex-col";
const TOKEN = "indicator-token";
const ADD_LINE_BTN = "grid size-[18px] flex-none place-items-center rounded-s text-text-3 hover:bg-raised hover:text-text";
const GROUP_BTN = "h-[18px] cursor-pointer rounded-s px-0.5 font-medium tabular-nums hover:bg-raised";
const VALUES = "flex flex-none items-center gap-1 font-medium tabular-nums";

export type PriceLegendItem =
  | { readonly kind: "row"; readonly row: IndicatorRow }
  | { readonly kind: "group"; readonly key: string; readonly label: string; readonly items: readonly { readonly row: IndicatorRow; readonly token: string }[] };

interface GroupEls {
  root: HTMLDivElement;
  label: HTMLButtonElement;
  firstId: string;
  add: HTMLButtonElement;
  buttons: Map<string, HTMLButtonElement>;
  values: HTMLSpanElement;
  valueSpans: Map<string, HTMLSpanElement>;
  tools: HTMLSpanElement;
  toggle: HTMLButtonElement;
  settings: HTMLButtonElement;
  code: HTMLButtonElement;
  remove: HTMLButtonElement;
}

const hasUnusedQuickPeriod = (used: readonly string[]): boolean => QUICK_MA_PERIODS.some((period) => !used.includes(String(period)));

const addLineButton = (groupLabel: string): HTMLButtonElement => {
  const add = el("button", ADD_LINE_BTN);
  add.type = "button";
  add.innerHTML = iconMarkup("plus", 12);
  add.dataset.chartControl = "";
  add.dataset.chartHoverHide = "";
  add.dataset.indicatorAddLine = "";
  add.setAttribute("aria-label", `${groupLabel} 선 추가`);
  return add;
};

const valuesBox = (): HTMLSpanElement => {
  const values = el("span", VALUES);
  values.dataset.indicatorValues = "";
  values.dataset.chartHoverHide = "";
  return values;
};

const toolsBox = (): HTMLSpanElement => {
  const tools = el("span", "flex flex-none gap-0.5");
  tools.dataset.indicatorTools = "";
  tools.dataset.iconTooltips = "";
  return tools;
};

const toolButton = (command: string): HTMLButtonElement => {
  const button = el("button", BTN);
  button.type = "button";
  button.dataset.chartControl = "";
  button.dataset.fade = "";
  button.dataset.chartHoverHide = "";
  button.dataset.indicatorCommand = command;
  return button;
};

const trackPointed = (root: HTMLElement): void => {
  root.addEventListener("pointerenter", () => {
    root.style.minWidth = `${root.getBoundingClientRect().width}px`;
    root.dataset.pointed = "";
  });
  root.addEventListener("pointerleave", () => {
    root.style.minWidth = "";
    delete root.dataset.pointed;
  });
};

const showIcon = (button: HTMLButtonElement, key: string, markup: () => string): void => {
  if (button.dataset.icon === key) return;
  button.innerHTML = markup();
  button.dataset.icon = key;
};

const glyphButton = (command: string, glyph: GlyphName): HTMLButtonElement => {
  const button = toolButton(command);
  button.dataset.extra = "";
  showIcon(button, glyph, () => glyphMarkup(glyph, 14));
  return button;
};

const withLayoutValues = (row: IndicatorRow, slots: PriceLegendValues["slots"]): IndicatorRow =>
  ({ ...row, values: slots.map((texts, i) => ({ text: texts[0] ?? "", color: row.values[i]?.color ?? row.color })) });

const PHONE_LEGEND_QUERY = "(width < 48rem), ((height < 30rem) and (pointer: coarse))";

const isPhoneLegend = (): boolean =>
  typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(PHONE_LEGEND_QUERY).matches;

const isGroupable = (row: IndicatorRow): row is IndicatorRow & { readonly group: NonNullable<IndicatorRow["group"]> } =>
  row.panel === null && row.group !== undefined && row.state !== "spec" && row.state !== "calc" && row.state !== "refused";

export function partitionPriceRows(rows: readonly IndicatorRow[]): PriceLegendItem[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (!isGroupable(row)) continue;
    counts.set(row.group.key, (counts.get(row.group.key) ?? 0) + 1);
  }
  const result: PriceLegendItem[] = [];
  const buckets = new Map<string, { readonly row: IndicatorRow; readonly token: string }[]>();
  for (const row of rows) {
    if (isGroupable(row) && (counts.get(row.group.key) ?? 0) >= 2) {
      let list = buckets.get(row.group.key);
      if (!list) {
        list = [];
        buckets.set(row.group.key, list);
        result.push({ kind: "group", key: row.group.key, label: row.group.label, items: list });
      }
      list.push({ row, token: row.group.token });
    } else {
      result.push({ kind: "row", row });
    }
  }
  return result;
}

interface ValueSpan {
  span: HTMLSpanElement;
  text: string;
  color: string;
}

interface RowEls {
  root: HTMLDivElement;
  grip: HTMLSpanElement;
  swatch: HTMLSpanElement;
  name: HTMLButtonElement;
  tokens: HTMLSpanElement;
  tokenButtons: Map<string, HTMLButtonElement>;
  add: HTMLButtonElement;
  collapse: HTMLButtonElement;
  values: HTMLSpanElement;
  notice: HTMLSpanElement;
  badge: HTMLSpanElement;
  axis: HTMLButtonElement;
  toggle: HTMLButtonElement;
  settings: HTMLButtonElement;
  code: HTMLButtonElement;
  remove: HTMLButtonElement;
  commandButtons: readonly HTMLButtonElement[];
  measureButtons: readonly HTMLButtonElement[];
  valueSpans: ValueSpan[];
  key: RowKey | null;
  detail: HTMLDetailsElement;
  summary: HTMLElement;
  text: HTMLDListElement;
  select: HTMLButtonElement;
  currentRows: readonly FinancialDetailRow[];
  shownRows: readonly FinancialDetailRow[] | null;
  dispose(): void;
  reports: readonly FinancialReport[] | null;
  lastName: string;
  lastTokens: string;
  lastColor: string;
  lastState: IndicatorRow["state"] | null;
  lastCollapsed: boolean | null;
  lastHasDetail: boolean | null;
  lastDetailStatus: string;
  lastDetailSummary: string;
  lastBadge: string;
  lastNotice: string;
  lastDraggable: boolean | null;
  lastReorderable: boolean | null;
  lastMemberCount: number;
  lastSlotIndex: number;
  lastAxisSlot: ResolvedAxisSlot | null;
  lastAxisExplicit: boolean | null;
  lastPanelId: string;
  lastMaxWidth: string;
  lastLeft: string;
  lastPaneTop: number | null;
  lastPaneHeight: number | null;
  lastTop: string;
  lastBottomInPane: number;
  lastPanelLayoutKey: string;
  labelsDirty: boolean;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ""): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = className;
  e.textContent = text;
  return e;
}

function sameDetailRows(a: readonly FinancialDetailRow[] | null, b: readonly FinancialDetailRow[]): boolean {
  if (a === b) return true;
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && (a[i]!.name !== b[i]!.name || a[i]!.value !== b[i]!.value)) return false;
  return true;
}

const CURRENT_REPORT = "차트에서 가리킨 보고기간";

function showReport(r: RowEls, index: number): void {
  const report = index > 0 ? r.reports?.[index - 1] : undefined;
  const label = report?.label ?? CURRENT_REPORT;
  if (r.select.textContent !== label) r.select.textContent = label;
  showDetailRows(r, report?.rows ?? r.currentRows);
}

function showDetailRows(r: RowEls, rows: readonly FinancialDetailRow[]): void {
  if (sameDetailRows(r.shownRows, rows)) return;
  r.shownRows = rows;
  r.text.replaceChildren(...rows.map(({ name, value }) => {
    const line = el("div", "");
    line.append(el("dt", "", name), el("dd", "", value));
    return line;
  }));
}

function labelButton(button: HTMLButtonElement, label: string) {
  button.title = label;
  button.dataset.label = label;
}

export interface PaneBounds { readonly top: number; readonly height: number }

export interface PanelLegendExtent { readonly bottom: number; readonly paneHeight: number }

type RowKey = "panel" | "price";

function foldLabel(count: number, expanded: boolean): string {
  return `지표 ${count}개 ${expanded ? "접기" : "펼치기"}`;
}

function foldButton(): HTMLButtonElement {
  const button = el("button", FOLD_BUTTON);
  button.type = "button";
  button.dataset.chartControl = "";
  button.dataset.indicatorFold = "";
  const caret = el("span", "");
  caret.innerHTML = iconMarkup("chevron", 12);
  caret.dataset.foldCaret = "down";
  caret.setAttribute("aria-hidden", "true");
  button.append(el("span", ""), caret);
  return button;
}

export class IndicatorLegend {
  readonly priceBox = el("div", "relative flex flex-col gap-0.5");
  private readonly rowsBox = el("div", ROWS_BOX);
  private readonly fold = foldButton();
  private readonly rows = new Map<string, RowEls>();
  private readonly groups = new Map<string, GroupEls>();
  private panelExtents: ReadonlyMap<string, PanelLegendExtent> = new Map();
  private tier: LegendTier = "compact";
  private open = false;
  private pendingExpand = false;
  private cellId: string | undefined;
  private unsubscribePinned: () => void;

  private layoutRows: readonly IndicatorRow[] = [];
  private layoutValues: readonly PriceLegendValues[] = [];
  private layoutSignature: readonly {
    readonly id: string;
    readonly name: string;
    readonly state: IndicatorRow["state"];
    readonly reason: string | undefined;
    readonly notice: string | undefined;
    readonly hasDetail: boolean;
    readonly groupKey: string;
    readonly groupLabel: string;
    readonly groupToken: string;
    readonly code: boolean;
    readonly slots: readonly SlotSignature[];
  }[] | null = null;

  private readonly onDocumentPointerDown = (event: PointerEvent): void => {
    if (!this.open) return;
    const target = event.target;
    if (typeof Node !== "undefined" && target instanceof Node && typeof this.priceBox.contains === "function" && this.priceBox.contains(target)) return;
    if (typeof Element !== "undefined" && target instanceof Element && target.closest(".ip-popover, .ui-popover")) return;
    this.closeFold();
  };

  private readonly onDocumentKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || !this.open) return;
    if (event.defaultPrevented || ownsChartKeyboard(event)) return;
    if (typeof document.querySelector === "function" && document.querySelector(".ip-popover") !== null) return;
    this.closeFold();
  };

  constructor(
    private readonly overlay: HTMLElement,
    private readonly onCommand: (id: string, command: IndicatorLegendCommand, anchor: HTMLElement, field?: string) => void,
    private readonly onFoldChange: () => void = () => {},
    cellId?: string,
    private readonly scrubFor?: (id: string, field: string) => ValueScrubTarget,
  ) {
    this.cellId = cellId;
    this.priceBox.dataset.indicatorFoldBox = "";
    this.rowsBox.dataset.indicatorFoldPanel = "";
    this.priceBox.append(this.rowsBox, this.fold);
    this.fold.addEventListener("click", () => this.toggleFold());
    document.addEventListener?.("pointerdown", this.onDocumentPointerDown);
    document.addEventListener?.("keydown", this.onDocumentKeyDown);
    this.unsubscribePinned = this.subscribePinned();
    this.syncFold();
  }

  private subscribePinned(): () => void {
    return onIndicatorsPinnedChange(this.cellId, () => { this.open = false; this.syncFold(); this.onFoldChange(); });
  }

  setCellId(cellId: string): void {
    if (this.cellId === cellId) return;
    this.cellId = cellId;
    this.unsubscribePinned();
    this.unsubscribePinned = this.subscribePinned();
    this.open = false;
    this.pendingExpand = false;
    this.syncFold();
    this.onFoldChange();
  }

  closeFold(): void {
    if (!this.open && !this.pendingExpand) return;
    this.open = false;
    this.pendingExpand = false;
    this.syncFold();
  }

  setTier(tier: LegendTier): void {
    const keepOpen = this.pendingExpand && tier === "minimal" && this.tier === "compact";
    this.pendingExpand = false;
    if (this.tier === tier) return;
    this.tier = tier;
    this.open = keepOpen;
    this.syncFold();
  }

  private foldState(tier: LegendTier = this.tier): {
    readonly count: number;
    readonly hiddenCount: number;
    readonly allHidden: boolean;
    readonly foldable: boolean;
    readonly folded: boolean;
    readonly expanded: boolean;
  } {
    const count = this.layoutRows.length;
    let hiddenCount = 0;
    for (const row of this.layoutRows) if (row.state === "hidden") hiddenCount++;
    const allHidden = count > 0 && hiddenCount === count;
    const pinnedOpen = indicatorsPinnedOpen(this.cellId);
    const foldable = indicatorRowsFoldable(count);
    const folded = indicatorRowsFolded(tier, count, pinnedOpen);
    const expanded = folded ? (tier === this.tier && this.open) : foldable;
    return { count, hiddenCount, allHidden, foldable, folded, expanded };
  }

  private toggleFold(): void {
    if (this.tier === "minimal") {
      this.pendingExpand = false;
      this.open = !this.open;
      this.syncFold();
      return;
    }
    const expanding = this.foldState().folded;
    this.pendingExpand = expanding;
    setIndicatorsPinnedOpen(this.cellId, expanding);
  }

  private syncFold(): void {
    const { count, hiddenCount, allHidden, foldable, folded, expanded } = this.foldState();
    if (!folded) this.open = false;
    this.priceBox.toggleAttribute("data-folded", folded);
    this.priceBox.toggleAttribute("data-open", folded && this.open);
    if (folded) this.rowsBox.dataset.chartControl = "";
    else delete this.rowsBox.dataset.chartControl;
    this.fold.hidden = !foldable;
    this.fold.toggleAttribute("data-all-hidden", allHidden);
    this.fold.classList.toggle("opacity-60", allHidden);
    this.fold.setAttribute("aria-expanded", String(expanded));
    this.fold.title = allHidden
      ? `숨겨진 지표 ${count}개 · 눌러서 ${expanded ? "접기" : "펼치기"}`
      : hiddenCount > 0
        ? `지표 ${count}개 (숨김 ${hiddenCount}개) · 눌러서 ${expanded ? "접기" : "펼치기"}`
        : "";
    const label = this.fold.firstElementChild;
    const nextLabel = foldLabel(count, expanded);
    if (label && label.textContent !== nextLabel) label.textContent = nextLabel;
    const caret = this.fold.lastElementChild;
    const nextCaret = expanded ? "up" : "down";
    if (caret instanceof HTMLElement && caret.dataset.foldCaret !== nextCaret) caret.dataset.foldCaret = nextCaret;
  }

  openPanelExtents(): ReadonlyMap<string, PanelLegendExtent> {
    return this.panelExtents;
  }

  reorderPlaceForStep(id: string, step: -1 | 1): PriceReorderPlace | null {
    const index = this.layoutRows.findIndex((row) => row.id === id);
    const neighbor = index >= 0 ? this.layoutRows[index + step] : undefined;
    if (!neighbor) return null;
    return step < 0 ? { beforeId: neighbor.id } : { afterId: neighbor.id };
  }

  priceRowBoxes(parentRect: DOMRectReadOnly): PriceRowBox[] {
    const { folded } = this.foldState();
    if (folded && !this.open) return [];
    const boxes: PriceRowBox[] = [];
    for (const child of this.rowsBox.children) {
      if (!(child instanceof HTMLElement)) continue;
      const id = child.dataset.indicatorRow
        ?? (child.dataset.indicatorGroup ? child.querySelector<HTMLElement>("[data-indicator-group-item]")?.dataset.indicatorGroupItem : undefined);
      if (!id) continue;
      const rect = child.getBoundingClientRect();
      if (rect.height <= 0 || rect.width <= 0) continue;
      boxes.push({
        id,
        top: rect.top - parentRect.top,
        bottom: rect.bottom - parentRect.top,
        left: rect.left - parentRect.left,
        width: rect.width,
      });
    }
    return boxes;
  }

  private priceRowsChanged(rows: readonly IndicatorRow[]): boolean {
    let index = 0;
    for (const row of rows) {
      if (row.panel) continue;
      const prev = this.layoutRows[index];
      if (
        !prev
        || prev.id !== row.id
        || prev.state !== row.state
        || prev.color !== row.color
        || prev.name !== row.name
        || prev.group?.key !== row.group?.key
        || prev.group?.label !== row.group?.label
        || prev.group?.token !== row.group?.token
        || prev.code !== row.code
        || prev.notice !== row.notice
      ) return true;
      index++;
    }
    return index !== this.layoutRows.length;
  }

  private syncGroup(
    item: Extract<PriceLegendItem, { readonly kind: "group" }>,
    existing: GroupEls | undefined,
    interactive: boolean,
  ): GroupEls {
    let group = existing;
    if (!group) {
      const root = el("div", `${ROW} relative min-h-[var(--win-legend-row-h)]`);
      root.dataset.indicatorGroup = item.key;
      const label = el("button", "h-[18px] leading-[18px] text-text-2 hover:text-text", item.label);
      label.type = "button";
      label.dataset.chartControl = "";
      label.dataset.indicatorGroupName = "";
      label.setAttribute("aria-label", `${item.label} 설정 열기`);
      root.append(label);
      const tools = toolsBox();
      const created: GroupEls = { root, label, firstId: item.items[0]!.row.id, add: addLineButton(item.label), buttons: new Map(), values: valuesBox(), valueSpans: new Map(), tools, toggle: toolButton("toggle"), settings: glyphButton("settings", "set"), code: glyphButton("code", "code"), remove: glyphButton("remove", "del") };
      created.toggle.dataset.extra = "";
      tools.append(created.toggle, created.settings, created.code, created.remove);
      for (const [button, name] of [[created.settings, "설정"], [created.code, "코드"], [created.remove, "지우기"]] as const) {
        button.title = name;
        button.setAttribute("aria-label", `${item.label} ${name}`);
      }
      if (interactive) {
        trackPointed(root);
        label.addEventListener("click", () => this.onCommand(created.firstId, "editGroup", label));
        created.add.addEventListener("click", () => this.onCommand(created.firstId, "addLine", created.add));
        created.toggle.addEventListener("click", () => this.onCommand(created.firstId, "toggleGroup", created.toggle));
        created.settings.addEventListener("click", () => this.onCommand(created.firstId, "editGroup", created.settings));
        created.code.addEventListener("click", () => this.onCommand(created.firstId, "code", created.code));
        created.remove.addEventListener("click", () => this.onCommand(created.firstId, "removeGroup", created.remove));
      }
      group = created;
    }
    group.firstId = item.items[0]!.row.id;
    const seenIds = new Set<string>();
    const children: HTMLElement[] = [group.label];
    const valueNodes: HTMLSpanElement[] = [];
    for (const { row, token } of item.items) {
      seenIds.add(row.id);
      let button = group.buttons.get(row.id);
      if (!button) {
        button = el("button", GROUP_BTN);
        button.type = "button";
        button.dataset.chartControl = "";
        button.dataset.indicatorEdit = row.id;
        button.dataset.indicatorGroupItem = row.id;
        if (interactive) {
          const targetId = row.id;
          const targetButton = button;
          if (this.scrubFor) attachValueScrub(button, this.scrubFor(targetId, "period"));
          button.addEventListener("click", () => this.onCommand(targetId, "edit", targetButton, "period"));
        }
        group.buttons.set(row.id, button);
      }
      if (button.textContent !== token) button.textContent = token;
      if (button.style.color !== row.color) button.style.color = row.color;
      if (button.title !== row.name) button.title = row.name;
      const ariaLabel = `${row.name} 설정 열기`;
      if (button.getAttribute("aria-label") !== ariaLabel) button.setAttribute("aria-label", ariaLabel);
      const hidden = row.state === "hidden";
      button.classList.toggle("opacity-60", hidden);
      if (hidden) button.dataset.indicatorState = "hidden";
      else delete button.dataset.indicatorState;
      children.push(button);
      const value = row.values[0];
      if (!value) continue;
      let span = group.valueSpans.get(row.id);
      if (!span) {
        span = el("span", "");
        span.dataset.indicatorGroupValue = row.id;
        group.valueSpans.set(row.id, span);
      }
      if (span.textContent !== value.text) setText(span, value.text);
      if (span.style.color !== value.color) span.style.color = value.color;
      valueNodes.push(span);
    }
    group.add.hidden = !hasUnusedQuickPeriod(item.items.map(({ token }) => token));
    children.push(group.add);
    for (const [id, button] of group.buttons) {
      if (seenIds.has(id)) continue;
      button.remove();
      group.buttons.delete(id);
    }
    for (const [id, span] of group.valueSpans) {
      if (valueNodes.includes(span)) continue;
      span.remove();
      group.valueSpans.delete(id);
    }
    if (group.values.children.length !== valueNodes.length || valueNodes.some((node, i) => group.values.children[i] !== node)) {
      group.values.replaceChildren(...valueNodes);
    }
    const allHidden = item.items.every(({ row }) => row.state === "hidden");
    const shownLabel = allHidden ? "보이기" : "숨기기";
    showIcon(group.toggle, allHidden ? "off" : "eye", () => glyphMarkup(allHidden ? "off" : "eye", 14));
    if (allHidden) delete group.toggle.dataset.fade;
    else group.toggle.dataset.fade = "";
    if (group.toggle.title !== shownLabel) {
      group.toggle.title = shownLabel;
      group.toggle.setAttribute("aria-label", `${item.label} ${shownLabel}`);
    }
    group.code.hidden = item.items[0]!.row.code !== true;
    children.push(group.values, group.tools);
    if (group.root.children.length !== children.length || children.some((node, i) => group.root.children[i] !== node)) {
      group.root.replaceChildren(...children);
    }
    return group;
  }

  render(rows: IndicatorRow[], panes: readonly PaneBounds[] | null, axisWidth?: number): void {
    const focused = document.activeElement;
    const priceRows = rows.filter((row) => !row.panel);
    if (this.priceRowsChanged(rows)) {
      this.layoutRows = priceRows;
      this.layoutSignature = null;
      this.syncFold();
    }
    const seen = new Set<string>();
    const seenGroups = new Set<string>();
    const priceNodes: HTMLElement[] = [];
    const items = isPhoneLegend()
      ? priceRows.map((row): PriceLegendItem => ({ kind: "row", row }))
      : partitionPriceRows(priceRows);
    for (const item of items) {
      if (item.kind === "group") {
        seenGroups.add(item.key);
        const group = this.syncGroup(item, this.groups.get(item.key), true);
        this.groups.set(item.key, group);
        priceNodes.push(group.root);
      } else {
        const { row } = item;
        seen.add(row.id);
        const r = this.rows.get(row.id) ?? this.build(row.id);
        this.rows.set(row.id, r);
        this.place(r, "price");
        this.fill(r, row);
        priceNodes.push(r.root);
      }
    }
    const panelGroups = new Map<number, { elements: RowEls; panelId: string | undefined; paneTop: number; paneHeight: number; layoutKey: string; slotIndex: number; collapsed: boolean }[]>();
    const dirtyPanels = new Set<number>();
    for (const row of rows) {
      if (!row.panel) continue;
      seen.add(row.id);
      const r = this.rows.get(row.id) ?? this.build(row.id);
      this.rows.set(row.id, r);
      this.place(r, "panel");
      this.fill(r, row);
      if (r.root.parentElement !== this.overlay) this.overlay.append(r.root);
      if (axisWidth !== undefined || r.lastMaxWidth === "") {
        const maxWidth = `calc(100% - ${(axisWidth ?? AXIS_WIDTH) + 16}px)`;
        if (r.lastMaxWidth !== maxWidth) {
          r.lastMaxWidth = maxWidth;
          r.root.style.maxWidth = maxWidth;
        }
      }
      if (panes !== null) {
        const pane = panes[row.panel.index + 1];
        const paneTop = pane?.top ?? 0;
        const paneHeight = pane?.height ?? 0;
        const slotIndex = row.panel.slotIndex ?? 0;
        const memberCount = row.panel.memberCount ?? 1;
        const collapsed = row.panel.collapsed === true;
        const layoutKey = `${r.lastCollapsed}:${r.lastHasDetail}:${slotIndex}:${memberCount}:${collapsed ? `${r.lastState}:${r.lastName}` : ""}`;
        const entry = { elements: r, panelId: row.panel.panelId, paneTop, paneHeight, layoutKey, slotIndex, collapsed };
        const list = panelGroups.get(row.panel.index);
        if (list) list.push(entry);
        else panelGroups.set(row.panel.index, [entry]);
        if (
          r.lastPaneTop !== paneTop
          || r.lastPaneHeight !== paneHeight
          || r.lastPanelLayoutKey !== layoutKey
        ) {
          dirtyPanels.add(row.panel.index);
        }
      }
    }
    if (priceNodes.some((root, i) => this.rowsBox.children[i] !== root) || this.rowsBox.children.length !== priceNodes.length) {
      this.rowsBox.replaceChildren(...priceNodes);
    }
    for (const [id, r] of this.rows) {
      if (seen.has(id)) continue;
      r.dispose();
      r.root.remove();
      this.rows.delete(id);
    }
    for (const [key, g] of this.groups) {
      if (seenGroups.has(key)) continue;
      g.root.remove();
      this.groups.delete(key);
    }
    if (dirtyPanels.size > 0) {
      const measuredGroups = [...dirtyPanels].map((panelIndex) => {
        const group = (panelGroups.get(panelIndex) ?? []).sort((a, b) => a.slotIndex - b.slotIndex);
        return group.map((item) => {
          const rect = item.elements.root.getBoundingClientRect();
          let height = rect.height;
          for (const button of item.elements.measureButtons) {
            if (button.hidden) continue;
            const h = button.getBoundingClientRect().height;
            if (h > height) height = h;
          }
          const marginTop = parseFloat(getComputedStyle(item.elements.root).marginTop);
          return { ...item, height, width: rect.width, marginTop };
        });
      });
      for (const group of measuredGroups) {
        let stackY = 0;
        let stackX = LEGEND_LEFT;
        const single = group.length === 1;
        for (const item of group) {
          const { elements, paneTop, paneHeight, layoutKey, height, width, marginTop, collapsed } = item;
          const topPx = single || collapsed
            ? paneTop - marginTop + Math.min(4, Math.max(0, paneHeight - height))
            : paneTop - marginTop + 4 + stackY;
          const leftPx = collapsed ? stackX : LEGEND_LEFT;
          const top = `${topPx}px`;
          const left = `${leftPx}px`;
          elements.lastPaneTop = paneTop;
          elements.lastPaneHeight = paneHeight;
          elements.lastBottomInPane = topPx + marginTop - paneTop + height;
          elements.lastPanelLayoutKey = layoutKey;
          if (elements.lastTop !== top) {
            elements.lastTop = top;
            elements.root.style.top = top;
          }
          if (elements.lastLeft !== left) {
            elements.lastLeft = left;
            elements.root.style.left = left;
          }
          stackY += height + 2;
          stackX += width + 4;
        }
      }
    }
    if (panes !== null) {
      const extents = new Map<string, PanelLegendExtent>();
      for (const group of panelGroups.values()) {
        const { panelId, paneHeight, collapsed } = group[0]!;
        if (panelId === undefined || collapsed) continue;
        extents.set(panelId, { bottom: Math.max(...group.map(({ elements }) => elements.lastBottomInPane)), paneHeight });
      }
      this.panelExtents = extents;
    }
    if (focused instanceof HTMLElement && focused !== document.activeElement && focused.isConnected) focused.focus({ preventScroll: true });
  }

  setLayoutRows(rows: readonly IndicatorRow[], values: readonly PriceLegendValues[]): boolean {
    const priceRows = rows.filter((row) => !row.panel);
    const grouped = !isPhoneLegend();
    const choices = new Map(values.map((row) => [row.id, row.slots]));
    const nextSignature = priceRows.map((row) => ({
      id: row.id,
      name: row.name,
      state: row.state,
      reason: row.reason,
      notice: row.notice,
      hasDetail: Boolean(row.detail),
      groupKey: grouped ? row.group?.key ?? "" : "",
      groupLabel: grouped ? row.group?.label ?? "" : "",
      groupToken: grouped ? row.group?.token ?? "" : "",
      code: row.code === true,
      slots: (choices.get(row.id) ?? []).map(slotSignature),
    }));
    const prev = this.layoutSignature;
    const changed =
      prev === null
      || prev.length !== nextSignature.length
      || nextSignature.some((next, i) => {
        const before = prev[i]!;
        return (
          before.id !== next.id
          || before.name !== next.name
          || before.state !== next.state
          || before.reason !== next.reason
          || before.notice !== next.notice
          || before.hasDetail !== next.hasDetail
          || before.groupKey !== next.groupKey
          || before.groupLabel !== next.groupLabel
          || before.groupToken !== next.groupToken
          || before.code !== next.code
          || before.slots.length !== next.slots.length
          || next.slots.some((slot, j) => !sameSlotSignature(before.slots[j]!, slot))
        );
      });
    this.layoutRows = priceRows;
    this.layoutValues = values;
    this.layoutSignature = nextSignature;
    this.syncFold();
    return changed;
  }

  projection(tier: LegendTier = this.tier): LegendProjection {
    const { count, foldable, folded } = this.foldState(tier);
    const root = el("div", this.priceBox.className);
    root.dataset.indicatorFoldBox = "";
    root.toggleAttribute("data-folded", folded);
    const rowsBox = el("div", ROWS_BOX);
    rowsBox.dataset.indicatorFoldPanel = "";
    const choices = new Map(this.layoutValues.map((row) => [row.id, row.slots]));
    const fields: LegendField[] = [];
    const items = isPhoneLegend()
      ? this.layoutRows.map((row): PriceLegendItem => ({ kind: "row", row }))
      : partitionPriceRows(this.layoutRows);
    for (const item of items) {
      if (item.kind === "group") {
        const slotsOf = (row: IndicatorRow) => choices.get(row.id) ?? [];
        const group = this.syncGroup({ ...item, items: item.items.map(({ row, token }) => ({ row: withLayoutValues(row, slotsOf(row)), token })) }, undefined, false);
        for (const { row } of item.items) {
          const element = group.valueSpans.get(row.id);
          if (element) fields.push({ element, alternatives: slotsOf(row)[0] ?? [] });
        }
        rowsBox.append(group.root);
        continue;
      }
      const { row } = item;
      const slots = choices.get(row.id) ?? [];
      const elements = this.build(row.id, false);
      this.place(elements, "price");
      const values = this.fill(elements, withLayoutValues(row, slots), false);
      fields.push(...values.map((element, i) => ({ element, alternatives: slots[i] ?? [] })));
      rowsBox.append(elements.root);
    }
    root.append(rowsBox);
    if (foldable) {
      const fold = foldButton();
      fold.firstElementChild!.textContent = foldLabel(count, !folded);
      if (fold.lastElementChild instanceof HTMLElement) fold.lastElementChild.dataset.foldCaret = folded ? "down" : "up";
      root.append(fold);
    }
    return { root, fields };
  }

  invalidatePanelLayout(): void {
    for (const r of this.rows.values()) r.lastPaneTop = null;
  }

  dispose(): void {
    document.removeEventListener?.("pointerdown", this.onDocumentPointerDown);
    document.removeEventListener?.("keydown", this.onDocumentKeyDown);
    for (const r of this.rows.values()) { r.dispose(); r.root.remove(); }
    this.rows.clear();
    for (const g of this.groups.values()) g.root.remove();
    this.groups.clear();
    this.unsubscribePinned();
    this.priceBox.remove();
  }

  private place(r: RowEls, key: RowKey): void {
    if (r.key === key) return;
    r.key = key;
    const panel = key === "panel";
    r.root.className = panel ? `${ROW} absolute left-3 z-[calc(var(--z-chart-extreme)+1)]` : `${ROW} relative min-h-[var(--win-legend-row-h)]`;
    if (!panel) {
      r.root.style.removeProperty("top");
      r.root.style.removeProperty("left");
      r.root.style.removeProperty("max-width");
    }
    r.lastPaneTop = null;
    r.lastPaneHeight = null;
    r.lastReorderable = null;
    r.lastMemberCount = -1;
    r.lastPanelLayoutKey = "";
    r.lastMaxWidth = "";
    r.lastLeft = "";
    r.lastTop = "";
    labelButton(r.remove, panel ? "패널 닫기" : "지우기");
    r.labelsDirty = true;
  }

  private build(id: string, interactive = true): RowEls {
    const root = el("div", ROW);
    root.dataset.indicatorRow = id;
    const grip = el("span", "indicator-grip absolute left-0 top-1/2 grid size-3.5 -translate-y-1/2 place-items-center text-text-3");
    grip.innerHTML = iconMarkup("grip", 12);
    grip.dataset.indicatorGrip = "";
    grip.dataset.chartHoverSpace = "";
    grip.dataset.chartControl = "";
    grip.title = "끌어서 패널 합치기 · 분리";
    grip.hidden = true;
    const swatch = el("span", "indicator-swatch h-0.5 w-2.5 flex-none rounded-full");
    const name = el("button", "h-[18px] min-w-0 truncate leading-[18px] text-text-2 hover:text-text");
    name.type = "button";
    name.dataset.chartControl = "";
    name.dataset.indicatorEdit = id;
    const tokens = el("span", "indicator-tokens");
    tokens.dataset.indicatorTokens = "";
    tokens.hidden = true;
    const add = addLineButton("이동평균");
    add.hidden = true;
    if (interactive) add.addEventListener("click", () => this.onCommand(id, "addLine", add));
    const values = valuesBox();
    const notice = el("span", "min-w-0 truncate text-text-2");
    notice.dataset.indicatorNotice = "";
    notice.hidden = true;
    const badge = el("span", "max-w-[48ch] flex-none truncate rounded-s bg-raised px-1 text-xs text-text-3");
    const axis = el("button", "ui-chip indicator-axis-pill flex-none");
    axis.type = "button";
    axis.dataset.size = "xs";
    axis.dataset.chartControl = "";
    axis.dataset.indicatorAxis = "";
    axis.dataset.chartHoverHide = "";
    axis.dataset.indicatorCommand = "axis";
    axis.hidden = true;
    labelButton(axis, "Y축 전환");
    if (interactive) axis.addEventListener("click", () => this.onCommand(id, "axis", axis));
    const tools = toolsBox();
    const button = (icon: MarkupIcon, label: string, command: IndicatorCommand) => {
      const b = el("button", BTN);
      b.innerHTML = iconMarkup(icon);
      b.type = "button";
      b.dataset.chartControl = "";
      b.dataset.fade = "";
      labelButton(b, label);
      b.dataset.indicatorCommand = command;
      if (command === "toggle" || command === "remove") b.dataset.chartHoverHide = "";
      if (interactive) b.addEventListener("click", () => this.onCommand(id, command, b));
      tools.append(b);
      return b;
    };
    const collapse = button("up", "패널 펼치기", "collapse");
    collapse.hidden = true;
    delete collapse.dataset.fade;
    const toggle = button("eye", "숨기기", "toggle");
    const settings = glyphButton("settings", "set");
    labelButton(settings, "설정");
    const code = glyphButton("code", "code");
    labelButton(code, "코드");
    tools.append(settings, code);
    if (interactive) {
      settings.addEventListener("click", () => this.onCommand(id, "edit", settings));
      code.addEventListener("click", () => this.onCommand(id, "code", code));
    }
    const remove = button("close", "지우기", "remove");
    const commandButtons = [axis, collapse, toggle, settings, code, remove] as const;
    const detail = el("details", "relative min-w-0 text-text-2");
    const summary = el("summary", "max-w-[18ch] cursor-pointer truncate text-xs max-md:max-w-[10ch]", "자료·갱신");
    summary.dataset.chartControl = "";
    summary.setAttribute("aria-label", "재무자료와 갱신 상태");
    const box = el("div", "ui-popover w-[min(440px,85vw)] whitespace-normal p-3");
    box.dataset.chartControl = "";
    let cleanup: (() => void) | null = null;
    const syncDetail = () => {
      if (detail.open && detail.isConnected) {
        cleanup ??= mountLayer(box, { anchor: () => summary.getBoundingClientRect(), trigger: summary, onClose: () => { detail.open = false; syncDetail(); } });
      } else { cleanup?.(); cleanup = null; }
    };
    if (interactive) summary.addEventListener("click", (event) => { event.preventDefault(); detail.open = !detail.open; syncDetail(); });
    if (interactive) detail.addEventListener("toggle", syncDetail);
    const select = el("button", "mb-2 w-full bg-surface text-s");
    select.dataset.chartControl = "";
    select.setAttribute("aria-label", "보고기간 자료");
    const text = el("dl", "financial-detail-rows text-xs");
    box.append(select, text);
    detail.append(summary, box);
    root.append(grip, swatch, name, tokens, add, detail, axis, values, notice, badge, tools);
    const row: RowEls = {
      root, grip, swatch, name, tokens, tokenButtons: new Map(), add, collapse, values, notice, badge, axis, toggle, settings, code, remove,
      commandButtons,
      measureButtons: [name, axis, collapse, toggle, settings, code, remove],
      valueSpans: [],
      key: null, detail, summary, text, select, reports: null, currentRows: [], shownRows: null, dispose: () => {},
      lastName: "", lastTokens: "", lastColor: "", lastState: null, lastCollapsed: null, lastHasDetail: null,
      lastDetailStatus: "", lastDetailSummary: "", lastBadge: "", lastNotice: "",
      lastDraggable: null, lastReorderable: null, lastMemberCount: 1, lastSlotIndex: 0, lastAxisSlot: null, lastAxisExplicit: null, lastPanelId: "",
      lastMaxWidth: "", lastLeft: "",
      lastPaneTop: null, lastPaneHeight: null, lastTop: "", lastBottomInPane: 0, lastPanelLayoutKey: "", labelsDirty: true,
    };
    if (interactive) {
      trackPointed(root);
      name.addEventListener("keydown", (event) => {
        if (row.key !== "price") return;
        if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        event.stopPropagation();
        this.onCommand(id, event.key === "ArrowUp" ? "moveUp" : "moveDown", name);
      });
      name.addEventListener("click", () => this.onCommand(id, row.lastCollapsed === true ? "collapse" : "edit", name));
      tokens.addEventListener("click", (event) => {
        const token = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-indicator-token]") : null;
        if (token) this.onCommand(id, row.lastCollapsed === true ? "collapse" : "edit", name, token.dataset.indicatorToken);
      });
      root.addEventListener("click", (event) => {
        if (row.lastCollapsed === true && !event.composedPath().some((target) => target instanceof Element && target.matches("button,summary"))) {
          this.onCommand(id, "collapse", root);
        }
      });
    }
    const disposeSelect = interactive ? domSelect(select, () => [CURRENT_REPORT, ...(row.reports ?? []).map((report) => report.label)].map((label, i) => ({ label, value: String(i) })), (value) => {
      select.dataset.value = value;
      showReport(row, Number(value));
    }) : null;
    row.dispose = () => { cleanup?.(); disposeSelect?.(); };
    return row;
  }

  private syncTokens(r: RowEls, row: IndicatorRow, tokens: readonly NameToken[], interactive: boolean): void {
    const sameKeys = tokens.length === r.tokenButtons.size && tokens.every((token) => r.tokenButtons.has(token.key));
    if (!sameKeys) {
      r.tokenButtons = new Map(tokens.map((token) => [token.key, r.tokenButtons.get(token.key) ?? this.tokenButton(row.id, token.key, interactive)]));
      r.tokens.replaceChildren(...[...r.tokenButtons.values()].flatMap((button, i) => (i === 0 ? [button] : [" ", button])));
    }
    for (const token of tokens) {
      const button = r.tokenButtons.get(token.key)!;
      if (button.textContent !== token.text) button.textContent = token.text;
      button.setAttribute("aria-label", `${row.name} ${token.text} 바꾸기`);
    }
  }

  private tokenButton(id: string, field: string, interactive: boolean): HTMLButtonElement {
    const button = el("button", TOKEN);
    button.type = "button";
    button.dataset.chartControl = "";
    button.dataset.indicatorToken = field;
    if (interactive && this.scrubFor) attachValueScrub(button, this.scrubFor(id, field));
    return button;
  }

  private fill(r: RowEls, row: IndicatorRow, interactive = true): HTMLSpanElement[] {
    const hasDetail = Boolean(row.detail);
    const nameChanged = r.lastName !== row.name;
    const collapsed = row.panel?.collapsed === true;
    const collapsedChanged = r.lastCollapsed !== collapsed;
    const stateChanged = r.lastState !== row.state;

    const tokens = row.tokens ?? [];
    const tokenKey = tokens.map((token) => `${token.key}=${token.text}`).join(" ");
    if (nameChanged || r.lastTokens !== tokenKey) {
      r.lastName = row.name;
      r.lastTokens = tokenKey;
      const suffix = tokens.map((token) => token.text).join(" ");
      const head = tokens.length > 0 && row.name.endsWith(` ${suffix}`) ? `${row.name.slice(0, row.name.length - suffix.length - 1)} ` : row.name;
      r.name.textContent = head;
      r.name.title = row.name;
      r.tokens.hidden = head === row.name;
      this.syncTokens(r, row, r.tokens.hidden ? [] : tokens, interactive);
      r.labelsDirty = true;
    }

    const addable = row.group !== undefined && !isPhoneLegend() && hasUnusedQuickPeriod([row.group.token]);
    if (r.add.hidden === addable) {
      r.add.hidden = !addable;
      if (row.group) r.add.setAttribute("aria-label", `${row.group.label} 선 추가`);
      r.labelsDirty = true;
    }

    if (r.lastHasDetail !== hasDetail) {
      r.lastHasDetail = hasDetail;
      r.detail.hidden = !hasDetail;
      if (hasDetail) {
        r.name.className = "min-w-0 truncate text-text-2 max-md:max-w-[15ch]";
        r.values.className = "flex min-w-0 gap-1 truncate font-medium max-md:max-w-[10ch]";
        r.summary.textContent = "";
        r.summary.className = "financial-status-dot";
      }
    }
    if (row.detail) {
      if (r.lastDetailStatus !== row.detail.status) {
        r.lastDetailStatus = row.detail.status;
        r.summary.dataset.status = row.detail.status;
      }
      if (r.lastDetailSummary !== row.detail.summary) {
        r.lastDetailSummary = row.detail.summary;
        r.summary.title = row.detail.summary;
      }
      if (r.labelsDirty) r.summary.setAttribute("aria-label", `${row.name} 재무자료와 갱신 상태`);
      r.reports = row.detail.reports;
      r.currentRows = row.detail.rows;
      if (!r.select.dataset.value) r.select.dataset.value = "0";
      showReport(r, Number(r.select.dataset.value));
    }

    if (collapsedChanged) {
      r.lastCollapsed = collapsed;
      r.collapse.hidden = !collapsed;
      r.collapse.setAttribute("aria-expanded", String(!collapsed));
      r.root.classList.toggle("indicator-collapsed", collapsed);
      if (interactive && collapsed) r.root.dataset.chartControl = "";
      else delete r.root.dataset.chartControl;
      r.labelsDirty = true;
    }

    const phone = isPhoneLegend();
    const codeHidden = phone || row.code !== true;
    if (r.settings.hidden !== phone || r.code.hidden !== codeHidden) {
      r.settings.hidden = phone;
      r.code.hidden = codeHidden;
      r.labelsDirty = true;
    }
    if (phone) showIcon(r.remove, "close", () => iconMarkup("close"));
    else showIcon(r.remove, "del", () => glyphMarkup("del", 14));

    const off = row.state === "hidden";
    if (phone) showIcon(r.toggle, off ? "eyeOff" : "eye", () => iconMarkup(off ? "eyeOff" : "eye"));
    else showIcon(r.toggle, off ? "off" : "eye-glyph", () => glyphMarkup(off ? "off" : "eye", 14));

    const notice = row.notice ?? "";
    if (r.lastNotice !== notice) {
      r.lastNotice = notice;
      r.notice.textContent = notice;
      r.notice.title = notice;
      r.notice.hidden = notice === "";
      r.labelsDirty = true;
    }

    const badge = row.reason ?? (row.state === "spec" || row.state === "calc" ? indicatorErrorText(row.state) : "");
    if (stateChanged || r.lastBadge !== badge) {
      r.lastBadge = badge;
      r.badge.textContent = badge;
      r.badge.title = row.reason ?? "";
      r.badge.hidden = badge === "";
      r.labelsDirty = true;
    }

    if (stateChanged) {
      r.lastState = row.state;
      const dim = row.state !== "ok" && row.state !== "pending";
      r.root.classList.toggle("opacity-60", dim);
      const hidden = row.state === "hidden";
      if (hidden) delete r.toggle.dataset.fade;
      else r.toggle.dataset.fade = "";
      labelButton(r.toggle, hidden ? "보이기" : "숨기기");
      r.labelsDirty = true;
    }

    const draggable = row.draggable === true;
    const reorderable = row.panel === null && this.layoutRows.length >= 2;
    const memberCount = row.panel?.memberCount ?? 1;
    const slotIndex = row.panel?.slotIndex ?? 0;
    const panelId = row.panel?.panelId ?? "";
    const merged = row.panel !== null && memberCount >= 2;
    const axisSlot = row.panel?.axisSlot ?? "right";
    const axisExplicit = row.panel?.axisExplicit === true;

    if (r.lastDraggable !== draggable) {
      r.lastDraggable = draggable;
      r.grip.hidden = !draggable;
      if (draggable) r.root.dataset.draggable = "true";
      else delete r.root.dataset.draggable;
    }

    if (r.lastReorderable !== reorderable) {
      r.lastReorderable = reorderable;
      if (reorderable) r.name.setAttribute("aria-keyshortcuts", "Alt+ArrowUp Alt+ArrowDown");
      else r.name.removeAttribute("aria-keyshortcuts");
      r.grip.title = row.panel !== null ? "끌어서 패널 합치기 · 분리" : reorderable ? "끌어서 순서 바꾸기" : "끌어서 패널 분리";
    }

    if (r.lastPanelId !== panelId) {
      r.lastPanelId = panelId;
      if (panelId) r.root.dataset.panelId = panelId;
      else delete r.root.dataset.panelId;
    }

    if (r.lastMemberCount !== memberCount || r.lastSlotIndex !== slotIndex) {
      r.lastMemberCount = memberCount;
      r.lastSlotIndex = slotIndex;
      r.axis.hidden = !merged;
      labelButton(r.remove, row.panel !== null && !merged ? "패널 닫기" : "지우기");
      r.labelsDirty = true;
    } else if (row.panel === null) {
      r.axis.hidden = true;
    }

    if (r.lastAxisSlot !== axisSlot || r.lastAxisExplicit !== axisExplicit) {
      r.lastAxisSlot = axisSlot;
      r.lastAxisExplicit = axisExplicit;
      r.axis.textContent = axisSlotLabel(axisSlot);
      r.axis.dataset.axisSlot = axisSlot;
      if (axisExplicit) r.axis.dataset.axisExplicit = "true";
      else delete r.axis.dataset.axisExplicit;
      labelButton(r.axis, axisSlot === "right" ? "우측 Y축 (클릭하여 독립 스케일로 전환)" : axisSlot === "left" ? "좌측 Y축 (클릭하여 우측 Y축으로 전환)" : "독립 스케일 (클릭하여 우측 Y축으로 전환)");
      r.labelsDirty = true;
    }

    if (r.lastColor !== row.color) {
      r.lastColor = row.color;
      r.swatch.style.background = row.color;
    }

    if (r.labelsDirty) {
      r.labelsDirty = false;
      r.name.setAttribute("aria-label", `${row.name} ${collapsed ? "펼치기" : "설정 열기"}`);
      for (const b of r.commandButtons) b.setAttribute("aria-label", `${row.name} ${b.dataset.label}`);
    }

    const nextCount = row.values.length;
    while (r.valueSpans.length > nextCount) {
      r.valueSpans.pop()!.span.remove();
    }
    for (let i = 0; i < nextCount; i++) {
      const v = row.values[i]!;
      const entry = r.valueSpans[i];
      if (!entry) {
        const span = el("span", "", v.text);
        span.style.color = v.color;
        r.valueSpans.push({ span, text: v.text, color: v.color });
        r.values.append(span);
      } else {
        if (entry.text !== v.text) {
          entry.text = v.text;
          setText(entry.span, v.text);
        }
        if (entry.color !== v.color) {
          entry.color = v.color;
          entry.span.style.color = v.color;
        }
      }
    }
    return interactive ? [] : r.valueSpans.map((entry) => entry.span);
  }
}
