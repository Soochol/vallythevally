import { AXIS_WIDTH } from "./axisFormat";
import { setText } from "./textNode";
import type { Bar } from "../api/generated/Bar";
import type { Period } from "../api/generated/Period";
import type { Quote } from "../api/generated/Quote";
import { type Direction, direction, formatChange, formatEokAmount, formatPercent, formatPrice, formatUnsignedPercent, formatVolume } from "../lib/format";
import { PHONE_QUERY } from "../lib/media";
import type { PaneBounds } from "./indicators/legendRows";
import { denserTier, LEGEND_LEFT, legendTier, reserveLegendFields, type LegendField, type LegendProjection, type LegendTier } from "./legendProjection";
import { OptionalTrackedValues, TrackedValues, valueShape } from "./legendShapes";
import type { ChartSettings } from "./settings";
import { formatBarTime, isIntraday } from "../lib/time";

const ROW_SURFACE = "pr-1 rounded-s bg-[color-mix(in_srgb,var(--chart-bg)_78%,transparent)]";
const ROW = `w-max ${ROW_SURFACE}`;
const OHLC_LINE = `w-fit max-w-full relative z-[var(--z-chart-hud)] flex items-center ${ROW_SURFACE} phone:w-auto`;
const OHLC = "flex flex-wrap gap-x-3 whitespace-nowrap text-xs text-text-2 phone:gap-x-2";
const VENUE_AND_OHLC = "flex min-w-0 items-baseline gap-x-2 gap-y-1 [&>:empty]:hidden";
const LEGEND_INSET = LEGEND_LEFT;
const LEGEND_AXIS_GAP = 2;
const LEGEND_MAX_WIDTH = `calc(100% - ${AXIS_WIDTH + LEGEND_INSET + LEGEND_AXIS_GAP}px)`;
const DIR_CLASS = { up: "text-up", down: "text-down", flat: "text-text-2" } as const;
const STATUS_PILL = "self-center rounded-s px-1 text-xs";
const FITTED_PILL = "block rounded-s bg-raised px-1 text-text-2";
const NEUTRAL_PILL = `${STATUS_PILL} bg-raised text-text-2`;
const WARNING_PILL = `${STATUS_PILL} border border-warning text-warning`;

export interface LegendBar {
  bar: Bar;
  prev: Bar | null;
  isCurrent: boolean;
  isFuture?: boolean;
  isIndex: boolean;
  period: Period;
}

export interface PrevBarChange {
  text: string;
  dir: Direction;
}

export interface LegendParts {
  close: string;
  change: string;
  dir: Direction;
  time: string;
  cells: [label: string, value: string, change: PrevBarChange | null][];
}

export type LegendDisplay = Pick<ChartSettings, "showLegend" | "showOhlcChange">;
export type LegendExpectedQuote = Pick<Quote, "price" | "change" | "changeRate">;
type TitleParts = Pick<LegendParts, "close" | "change" | "dir">;
type QuotedTitle = Pick<LegendParts, "close" | "change">;

const EXPECTED_MARK = "*";

function expectedTitle({ price, change, changeRate }: LegendExpectedQuote, isIndex: boolean): TitleParts {
  return { close: formatPrice(price, isIndex), change: `${formatChange(change, isIndex)}  ${formatPercent(changeRate)}`, dir: direction(change) };
}

function prevCloseChange(value: number, prev: Bar | null): PrevBarChange | null {
  if (!prev || prev.c === 0) return null;
  const chg = value - prev.c;
  return { text: formatPercent((chg / prev.c) * 100), dir: direction(chg) };
}

function prevBarRatio(value: number, prevValue: number | undefined): PrevBarChange | null {
  if (!prevValue) return null;
  const dir = direction(value - prevValue);
  return { text: `${dir === "up" ? "+" : ""}${formatUnsignedPercent((value / prevValue) * 100)}`, dir };
}

const TRADED_LABEL = "대금";
const UNKNOWN_TRADED = "—";

const estimatedTradedWon = (bar: Bar): number => ((bar.h + bar.l + bar.c) / 3) * bar.v;

function stockTradedCell(bar: Bar, prev: Bar | null): LegendParts["cells"][number] {
  const won = bar.a ?? estimatedTradedWon(bar);
  const estimated = bar.a === undefined && won > 0;
  return [TRADED_LABEL, `${estimated ? "약 " : ""}${formatEokAmount(won)}`, prevBarRatio(won, prev ? prev.a ?? estimatedTradedWon(prev) : undefined)];
}

function indexTradedCell(bar: Bar, prev: Bar | null): LegendParts["cells"][number] {
  if (bar.a === undefined) return [TRADED_LABEL, UNKNOWN_TRADED, null];
  return [TRADED_LABEL, formatEokAmount(bar.a), prevBarRatio(bar.a, prev?.a)];
}

function tradedCells({ bar, prev, isIndex, period }: LegendBar): LegendParts["cells"] {
  if (!isIndex) return [stockTradedCell(bar, prev)];
  return isIntraday(period) ? [] : [indexTradedCell(bar, prev)];
}

export function legendParts(shown: LegendBar, quotePreviousClose: number | null = null): LegendParts {
  const { bar, prev, isIndex, period } = shown;
  const previousClose = quotePreviousClose ?? prev?.c ?? 0;
  const hasPrev = previousClose !== 0;
  const chg = hasPrev ? bar.c - previousClose : 0;
  return {
    close: formatPrice(bar.c, isIndex),
    change: hasPrev ? `${formatChange(chg, isIndex)}  ${formatPercent((chg / previousClose) * 100)}` : "",
    dir: direction(chg),
    time: formatBarTime(bar.t, period),
    cells: [
      ["시", formatPrice(bar.o, isIndex), prevCloseChange(bar.o, prev)],
      ["고", formatPrice(bar.h, isIndex), prevCloseChange(bar.h, prev)],
      ["저", formatPrice(bar.l, isIndex), prevCloseChange(bar.l, prev)],
      ["종", formatPrice(bar.c, isIndex), prevCloseChange(bar.c, prev)],
      ["량", formatVolume(bar.v), prevBarRatio(bar.v, prev?.v)],
      ...tradedCells(shown),
    ],
  };
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ""): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = className;
  e.textContent = text;
  return e;
}

function fittedPill(text: string): HTMLSpanElement {
  const pill = el("span", "self-center text-xs");
  pill.dataset.legendPill = "";
  pill.append(el("span", FITTED_PILL, text));
  return pill;
}

function fillChange(element: HTMLElement, change: string): void {
  const split = change.lastIndexOf("  ");
  if (split < 0) {
    setText(element, change);
    return;
  }
  const parts = [change.slice(0, split + 2), change.slice(split + 2)];
  if (element.childElementCount !== parts.length) element.replaceChildren(...parts.map((part) => el("span", "", part)));
  else parts.forEach((part, index) => setText(element.children[index]!, part));
}

function priceFields(includeFuture = true) {
  const row = el("div", `${ROW} flex items-baseline gap-2 whitespace-nowrap phone:hidden`);
  row.dataset.priceRow = "";
  const fields = {
    close: el("span", "text-l font-semibold tracking-[-0.02em]"),
    change: el("span", "text-s whitespace-pre"),
    time: el("span", "text-xs text-text-2"),
    fetched: fittedPill("조회 값"),
    future: fittedPill("재생 시각 이후"),
  };
  fields.change.dataset.legendChange = "";
  fields.time.dataset.legendTime = "";
  row.append(fields.close, fields.change, fields.time, fields.fetched);
  if (includeFuture) row.append(fields.future);
  return { row, fields };
}

interface OhlcCellEls {
  root: HTMLSpanElement;
  name: HTMLElement;
  valueNode: Text;
  spaceNode: Text;
  change: HTMLSpanElement;
  label: string;
  value: string;
  changeText: string;
  changeClass: string;
  changeShown: boolean;
}

function ohlcLabel(label: string) {
  return el("i", "mr-1 not-italic text-text-3", label);
}

function createOhlcCell([label, value, change]: LegendParts["cells"][number], withChange: boolean): OhlcCellEls {
  const root = el("span", "");
  const name = ohlcLabel(label);
  const valueNode = document.createTextNode(value);
  const spaceNode = document.createTextNode(" ");
  const changeShown = Boolean(change && withChange);
  const changeClass = change ? DIR_CLASS[change.dir] : "";
  const changeText = change ? `(${change.text})` : "";
  const changeEl = el("span", changeClass, changeText);
  changeEl.dataset.chartHoverHide = "";
  root.append(name, valueNode);
  if (changeShown) root.append(spaceNode, changeEl);
  return { root, name, valueNode, spaceNode, change: changeEl, label, value, changeText, changeClass, changeShown };
}

function syncOhlcCell(cell: OhlcCellEls, [label, value, change]: LegendParts["cells"][number], withChange: boolean): void {
  if (cell.label !== label) {
    cell.label = label;
    cell.name.textContent = label;
  }
  if (cell.value !== value) {
    cell.value = value;
    cell.valueNode.data = value;
  }
  if (withChange && change) {
    const nextClass = DIR_CLASS[change.dir];
    const nextText = `(${change.text})`;
    if (cell.changeClass !== nextClass) {
      cell.changeClass = nextClass;
      cell.change.className = nextClass;
    }
    if (cell.changeText !== nextText) {
      cell.changeText = nextText;
      setText(cell.change, nextText);
    }
    if (!cell.changeShown) {
      cell.changeShown = true;
      cell.root.append(cell.spaceNode, cell.change);
    }
  } else if (cell.changeShown) {
    cell.changeShown = false;
    cell.spaceNode.remove();
    cell.change.remove();
  }
}

function statusParts(value: LegendBar) {
  return {
    fetched: value.isCurrent ? "조회 값" : "",
    future: value.isFuture ? "재생 시각 이후" : "",
  };
}

type PriceAlternatives = {
  close: TrackedValues;
  change: TrackedValues;
  time: TrackedValues;
  fetched: OptionalTrackedValues;
  future: OptionalTrackedValues;
};
type LayoutAlternatives = { price: PriceAlternatives; cells: { label: string; values: TrackedValues }[]; present: boolean; count: number };

function emptyAlternatives(): LayoutAlternatives {
  return {
    price: {
      close: new TrackedValues(),
      change: new TrackedValues(),
      time: new TrackedValues(),
      fetched: new OptionalTrackedValues(),
      future: new OptionalTrackedValues(),
    },
    cells: [],
    present: false,
    count: 0,
  };
}

type LegendViewport = { readonly pricePane: PaneBounds | null; readonly axisWidth: number };
export type LegendBox = { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number };
type LegendHost = {
  readonly projectRows: (tier: LegendTier) => readonly LegendProjection[];
  readonly readViewport: () => LegendViewport;
  readonly applyTier: (tier: LegendTier) => void;
  readonly onAvoidChange?: () => void;
};
type GeometryBox = Pick<DOMRectReadOnly, "x" | "y" | "width" | "height">;
type LegendGeometryInputs = {
  readonly desktop: boolean;
  readonly chart: GeometryBox;
  readonly viewport: LegendViewport;
};
type PresentationState = { readonly kind: "invalidated" } | { readonly kind: "settled"; readonly inputs: LegendGeometryInputs };
type LayoutChange = "content" | "geometry";

function geometryBox(element: HTMLElement): GeometryBox {
  const { x, y, width, height } = element.getBoundingClientRect();
  return { x, y, width, height };
}

function sameBox(first: GeometryBox, second: GeometryBox): boolean {
  return first.x === second.x && first.y === second.y && first.width === second.width && first.height === second.height;
}

function sameAvoidBox(first: LegendBox | null, second: LegendBox | null): boolean {
  if (first === second) return true;
  if (!first || !second) return false;
  return first.left === second.left && first.top === second.top && first.right === second.right && first.bottom === second.bottom;
}

function sameGeometryInputs(first: LegendGeometryInputs, second: LegendGeometryInputs): boolean {
  return first.desktop === second.desktop && sameBox(first.chart, second.chart)
    && first.viewport.axisWidth === second.viewport.axisWidth
    && first.viewport.pricePane?.top === second.viewport.pricePane?.top && first.viewport.pricePane?.height === second.viewport.pricePane?.height;
}

const HOVER_ONLY_PARTS = "[data-chart-hover-hide], [data-chart-hover-space], [data-indicator-tools]:not(:has(> [data-indicator-command=\"collapse\"]:not([hidden])))";

/**
 * 칸 왼쪽 위 범례(frontend.md §2.3). React가 아니라 컨트롤러가 DOM을 직접 고친다.
 * 휴대폰에서는 머리줄과 가격줄을 휴대폰 머리가 대신하므로 숨긴다(§4).
 */
export class Legend {
  readonly root = el("div", "chart-legend pointer-events-none absolute left-3 top-4 flex flex-col gap-1");
  readonly body = el("div", "relative z-[calc(var(--z-chart-extreme)+1)] flex min-w-0 flex-col gap-1");
  private readonly name = el("span", "pointer-events-none inline-flex min-w-0 items-center truncate text-m font-medium");
  private readonly nameFallback = el("span", "pointer-events-none truncate");
  readonly symbolAnchor = el("span", "pointer-events-auto inline-flex min-w-0 max-w-full items-center gap-1");
  private readonly sub = el("span", "flex-none text-s text-text-3");
  readonly venueAnchor = el("span", "inline-flex flex-none phone:hidden");
  readonly sourceAnchor = el("span", "pointer-events-auto relative inline-flex flex-none");
  readonly reasonAnchor = el("div", "pointer-events-auto inline-flex flex-none empty:hidden phone:hidden");
  private readonly closedTag = el("span", `${NEUTRAL_PILL} flex-none`, "마감");
  private readonly regularBadge = el("span", `${NEUTRAL_PILL} flex-none phone:hidden`, "정규장");
  private readonly price = priceFields();
  private readonly notice = el("span", `${WARNING_PILL} max-w-full self-start break-keep phone:hidden`);
  readonly head = el("div", "relative z-[var(--z-chart-hud)] flex min-w-0 max-w-full items-center gap-1 overflow-hidden whitespace-nowrap rounded-s bg-[color-mix(in_srgb,var(--chart-bg)_78%,transparent)] pr-1");
  private readonly ohlcLine = el("div", OHLC_LINE);
  private readonly venueAndOhlc = el("div", VENUE_AND_OHLC);
  private readonly ohlc = el("div", OHLC);
  private display: LegendDisplay = { showLegend: true, showOhlcChange: false };
  private ohlcCells: OhlcCellEls[] = [];
  private lastShownBar: Bar | null = null;
  private lastShownPrev: Bar | null = null;
  private lastShownIsCurrent = false;
  private lastShownIsFuture = false;
  private lastShownIsIndex = false;
  private lastShownExpected: LegendExpectedQuote | null = null;
  private lastShownPreviousClose: number | null = null;
  private quotedTitle: QuotedTitle | null = null;
  private readonly expectedMark = el("span", "", EXPECTED_MARK);
  private readonly expectedSpoken = el("span", "sr-only", "예상체결");
  private lastShownPeriod: Period | null = null;
  private lastShownLegend = true;
  private lastShownOhlcChange = false;
  private lastHeadName = "";
  private lastCloseText = "";
  private lastCloseClass = "";
  private lastChangeText = "";
  private lastChangeClass = "";
  private lastTimeText = "";
  private lastFetchedHidden: boolean | null = null;
  private lastFutureHidden: boolean | null = null;
  private lastPriceHidden: boolean | null = null;
  private lastOhlcHidden: boolean | null = null;
  private lastOhlcLineHidden: boolean | null = null;
  private layout = emptyAlternatives();
  private readonly seenTailShapes = new Map<string, Set<string>>();
  private active = true;
  private deferredFit: LayoutChange | null = null;
  private topRowMaxRight: number | null = null;

  private readonly host: HTMLElement;
  private readonly presentationResize: ResizeObserver;
  private readonly presentationMutations: MutationObserver;
  private readonly phoneMedia: MediaQueryList;
  private phone: boolean;
  private presentation: PresentationState = { kind: "invalidated" };
  private measureHeld = false;
  private presentationFrame: number | null = null;
  private tier: LegendTier = "compact";
  private measuringTier: LegendTier | null = null;
  private avoidBox: LegendBox | null = null;
  private rowsBox: LegendBox | null = null;
  private quietRowsBox: LegendBox | null = null;
  private ohlcBottomInPane: number | null = null;
  private notifyAvoid = true;
  private pointed = false;
  private disposed = false;
  private readonly fontsChanged = () => this.fit("content");
  private readonly onPhoneChange = () => {
    this.phone = this.phoneMedia.matches;
    this.fit("geometry");
  };

  constructor(private readonly parent: HTMLElement, private readonly presentationHost: LegendHost) {
    this.host = parent.closest<HTMLElement>("[data-chart-overlay-host]") ?? parent;
    this.phoneMedia = matchMedia(PHONE_QUERY);
    this.phone = this.phoneMedia.matches;
    this.phoneMedia.addEventListener("change", this.onPhoneChange);
    this.head.dataset.legendHead = "";
    this.sub.dataset.legendSub = "";
    this.regularBadge.dataset.regularHoursBadge = "";
    this.regularBadge.title = "정규장(09:00~15:30) 봉만 표시 중 · 통합·KRX에 적용되며 NXT는 전체 시간(08:00~20:00)을 표시합니다";
    this.regularBadge.hidden = true;
    this.ohlcLine.dataset.ohlcLine = "";
    this.symbolAnchor.dataset.chartControl = "";
    this.reasonAnchor.dataset.chartControl = "";
    this.reasonAnchor.dataset.moveReasonAnchor = "";
    this.expectedMark.title = "예상체결가";
    this.expectedMark.setAttribute("aria-hidden", "true");
    this.name.append(this.nameFallback, this.symbolAnchor);
    this.head.append(this.name, this.reasonAnchor, this.sub, this.venueAnchor, this.regularBadge, this.price.row);
    this.name.setAttribute("role", "heading");
    this.name.setAttribute("aria-level", "2");
    this.notice.hidden = true;
    this.closedTag.dataset.closedTag = "";
    this.closedTag.title = "저장된 종가입니다. 실시간이 아닙니다.";
    this.price.row.dataset.priceRow = "";
    this.ohlc.dataset.ohlc = "";
    this.price.fields.fetched.title = "실시간이 아니라 조회로 받은 값";
    this.price.fields.future.dataset.testid = "legend-future-tag";
    this.price.fields.future.hidden = true;
    this.venueAndOhlc.append(this.ohlc);
    this.ohlcLine.append(this.venueAndOhlc);
    this.body.append(this.ohlcLine);
    this.root.style.maxWidth = LEGEND_MAX_WIDTH;
    this.root.append(this.head, this.notice, this.body);
    parent.append(this.root);
    this.presentationResize = new ResizeObserver(() => this.fit("geometry"));
    this.presentationResize.observe(parent);
    this.presentationMutations = new MutationObserver(() => {
      this.syncNameFallback();
      this.fit("content");
    });
    this.presentationMutations.observe(this.root, { childList: true });
    this.presentationMutations.observe(this.venueAnchor, { subtree: true, childList: true, characterData: true, attributes: true });
    this.presentationMutations.observe(this.sourceAnchor, { subtree: true, childList: true, characterData: true });
    this.presentationMutations.observe(this.symbolAnchor, { subtree: true, childList: true, characterData: true });
    this.presentationMutations.observe(this.reasonAnchor, { subtree: true, childList: true, characterData: true });
    document.fonts.addEventListener("loadingdone", this.fontsChanged);
    void document.fonts.ready.then(this.fontsChanged);
  }

  setTopRowMaxRight(maxRight: number | null): void {
    const next = maxRight === null ? null : Math.max(0, Math.floor(maxRight));
    if (this.topRowMaxRight === next) return;
    this.topRowMaxRight = next;
    this.applyTopRowBudget();
    this.fit("content");
  }

  private applyTopRowBudget(): void {
    const budget = this.topRowMaxRight === null ? "" : `${Math.max(48, this.topRowMaxRight - LEGEND_LEFT)}px`;
    if (this.head.style.maxWidth !== budget) this.head.style.maxWidth = budget;
  }

  private syncNameFallback(): void {
    if (this.symbolAnchor.children.length > 0) {
      if (this.nameFallback.parentElement) this.nameFallback.remove();
      return;
    }
    this.nameFallback.textContent = this.lastHeadName;
    if (!this.nameFallback.parentElement) this.name.prepend(this.nameFallback);
  }

  setHead(h: { name: string; sub: string; regularHoursOnly?: boolean }): void {
    const regularHidden = !h.regularHoursOnly;
    if (this.lastHeadName === h.name && this.sub.textContent === h.sub && this.regularBadge.hidden === regularHidden) return;
    this.lastHeadName = h.name;
    this.name.setAttribute("aria-label", h.name);
    this.syncNameFallback();
    this.sub.textContent = h.sub;
    this.regularBadge.hidden = regularHidden;
    this.fit("content");
  }

  /** 머리줄 끝의 짧은 안내(구독 오류). null이면 숨긴다. */
  setClosed(closed: boolean): void {
    if (this.closedTag.isConnected === closed) return;
    if (closed) {
      this.venueAnchor.after(this.sourceAnchor);
      this.head.append(this.closedTag);
    } else {
      this.sourceAnchor.remove();
      this.closedTag.remove();
    }
    this.fit("content");
  }

  setNotice(text: string | null): void {
    if (this.notice.textContent === (text ?? "") && this.notice.hidden === (text === null)) return;
    this.notice.textContent = text ?? "";
    this.notice.hidden = text === null;
    this.fit("content");
  }

  setDisplay(display: LegendDisplay): void {
    if (display.showLegend === this.display.showLegend && display.showOhlcChange === this.display.showOhlcChange) return;
    const moved = display.showLegend !== this.display.showLegend;
    this.display = { showLegend: display.showLegend, showOhlcChange: display.showOhlcChange };
    this.fit("content");
    if (!moved) return;
    this.root.toggleAttribute("data-bare", !display.showLegend);
    this.sub.hidden = !display.showLegend;
    const priceHidden = !display.showLegend || this.lastShownBar === null;
    this.lastPriceHidden = priceHidden;
    this.price.row.hidden = priceHidden;
    this.body.hidden = !display.showLegend;
    if (display.showLegend) {
      this.mountPriceRow();
    } else {
      this.body.before(this.ohlcLine);
    }
    this.applyTopRowBudget();
  }

  get avoidBoxes(): readonly LegendBox[] {
    return this.boxesWith(this.rowsBox);
  }

  get quietAvoidBoxes(): readonly LegendBox[] {
    return this.boxesWith(this.quietRowsBox);
  }

  private boxesWith(rows: LegendBox | null): readonly LegendBox[] {
    if (!this.avoidBox) return [];
    if (this.ohlcBottomInPane === null) return [this.avoidBox];
    const head = { ...this.avoidBox, bottom: this.ohlcBottomInPane };
    return rows ? [head, rows] : [head];
  }

  get ohlcBottom(): number | null {
    return this.ohlcBottomInPane;
  }

  private mountPriceRow(): void {
    if (!this.display.showLegend) return;
    if (this.closedTag.isConnected) this.closedTag.before(this.price.row);
    else this.head.append(this.price.row);
    this.body.prepend(this.ohlcLine);
  }

  show(v: LegendBar | null, pointed = false, expected: LegendExpectedQuote | null = null, quotePreviousClose: number | null = null): void {
    if (
      v !== null
      && this.pointed === pointed
      && expected === this.lastShownExpected
      && quotePreviousClose === this.lastShownPreviousClose
      && v.bar === this.lastShownBar
      && v.prev === this.lastShownPrev
      && v.isCurrent === this.lastShownIsCurrent
      && (v.isFuture === true) === this.lastShownIsFuture
      && v.isIndex === this.lastShownIsIndex
      && v.period === this.lastShownPeriod
      && this.display.showLegend === this.lastShownLegend
      && this.display.showOhlcChange === this.lastShownOhlcChange
    ) {
      return;
    }
    if (this.pointed !== pointed) {
      this.pointed = pointed;
      this.root.toggleAttribute("data-pointed", pointed);
    }
    const empty = v === null;
    const priceHidden = empty || !this.display.showLegend;
    if (this.lastPriceHidden !== priceHidden) {
      this.lastPriceHidden = priceHidden;
      this.price.row.hidden = priceHidden;
    }
    if (this.lastOhlcHidden !== empty) {
      this.lastOhlcHidden = empty;
      this.ohlc.hidden = empty;
    }
    const lineHidden = empty;
    if (this.lastOhlcLineHidden !== lineHidden) {
      this.lastOhlcLineHidden = lineHidden;
      this.ohlcLine.hidden = lineHidden;
    }
    const { showOhlcChange: withChange } = this.display;
    this.lastShownLegend = this.display.showLegend;
    this.lastShownOhlcChange = withChange;
    this.lastShownExpected = expected;
    this.lastShownPreviousClose = quotePreviousClose;
    if (!v) {
      this.lastShownBar = null;
      return;
    }
    this.lastShownBar = v.bar;
    this.lastShownPrev = v.prev;
    this.lastShownIsCurrent = v.isCurrent;
    this.lastShownIsFuture = v.isFuture === true;
    this.lastShownIsIndex = v.isIndex;
    this.lastShownPeriod = v.period;
    const parts = legendParts(v, quotePreviousClose);
    const title = expected === null ? parts : expectedTitle(expected, v.isIndex);
    const dir = DIR_CLASS[title.dir];
    const closeText = expected === null ? title.close : `${title.close}${EXPECTED_MARK}`;
    if (!pointed) this.reserveQuotedTitle(expected === null && quotePreviousClose === null ? null : { close: closeText, change: title.change });
    if (this.lastCloseText !== closeText) {
      this.lastCloseText = closeText;
      setText(this.price.fields.close, title.close);
      if (expected === null) {
        this.expectedMark.remove();
        this.expectedSpoken.remove();
      } else {
        this.price.fields.close.append(this.expectedMark);
        this.price.fields.close.after(this.expectedSpoken);
      }
    }
    const closeClass = `text-l font-semibold tracking-[-0.02em] ${dir}`;
    if (this.lastCloseClass !== closeClass) {
      this.lastCloseClass = closeClass;
      this.price.fields.close.className = closeClass;
    }
    const status = statusParts(v);
    if (this.lastChangeText !== title.change) {
      this.lastChangeText = title.change;
      fillChange(this.price.fields.change, title.change);
    }
    const changeClass = `text-s whitespace-pre ${dir}`;
    if (this.lastChangeClass !== changeClass) {
      this.lastChangeClass = changeClass;
      this.price.fields.change.className = changeClass;
    }
    if (this.lastTimeText !== parts.time) {
      this.lastTimeText = parts.time;
      setText(this.price.fields.time, parts.time);
    }
    const fetchedHidden = status.fetched === "" || expected !== null;
    if (this.lastFetchedHidden !== fetchedHidden) {
      this.lastFetchedHidden = fetchedHidden;
      this.price.fields.fetched.hidden = fetchedHidden;
    }
    const futureHidden = status.future === "";
    if (this.lastFutureHidden !== futureHidden) {
      this.lastFutureHidden = futureHidden;
      this.price.fields.future.hidden = futureHidden;
    }
    if (this.ohlcCells.length !== parts.cells.length) {
      this.ohlcCells = parts.cells.map((cell) => createOhlcCell(cell, withChange));
      this.ohlc.replaceChildren(...this.ohlcCells.map((cell) => cell.root));
      return;
    }
    for (let i = 0; i < parts.cells.length; i++) {
      syncOhlcCell(this.ohlcCells[i]!, parts.cells[i]!, withChange);
    }
  }

  private reserveQuotedTitle(next: QuotedTitle | null): void {
    const shape = (title: QuotedTitle | null) => (title === null ? "" : valueShape(`${title.close} ${title.change}`));
    const changed = shape(this.quotedTitle) !== shape(next);
    this.quotedTitle = next;
    if (changed) this.fit("content");
  }

  setLayoutBars(bars: readonly LegendBar[]): void {
    const layout = emptyAlternatives();
    this.seenTailShapes.clear();
    layout.present = bars.length > 0;
    layout.count = bars.length;
    for (let i = 0; i < bars.length; i++) this.putLayoutBar(layout, i, bars[i]!, false);
    this.layout = layout;
    this.fit("content");
  }

  prependLayoutBars(added: readonly LegendBar[], first: LegendBar, last: LegendBar): boolean {
    const head = emptyAlternatives();
    added.forEach((bar, i) => this.putLayoutBar(head, i, bar, false));
    const { layout } = this;
    if (!layout.present || head.cells.length !== layout.cells.length) return false;
    layout.price.close.prepend(head.price.close);
    layout.price.change.prepend(head.price.change);
    layout.price.time.prepend(head.price.time);
    layout.price.fetched.prepend(head.price.fetched);
    layout.price.future.prepend(head.price.future);
    layout.cells.forEach((cell, i) => cell.values.prepend(head.cells[i]!.values));
    layout.count += added.length;
    this.putLayoutBar(layout, added.length, first, false);
    this.putLayoutBar(layout, layout.count - 1, last, false);
    this.fit("content");
    return true;
  }

  updateLayoutTail(from: number, bars: readonly LegendBar[]): boolean {
    if (from < 0 || from > this.layout.count || (from === 0 && !this.layout.present)) {
      this.setLayoutBars(bars);
      return true;
    }
    let changed = false;
    for (let offset = 0; offset < bars.length; offset++) {
      if (this.putLayoutBar(this.layout, from + offset, bars[offset]!, true)) changed = true;
    }
    const nextCount = from + bars.length;
    if (nextCount < this.layout.count && this.truncateLayout(this.layout, nextCount)) changed = true;
    this.layout.count = nextCount;
    const nextPresent = nextCount > 0;
    if (this.layout.present !== nextPresent) {
      this.layout.present = nextPresent;
      changed = true;
    }
    return changed;
  }

  private recordTailShape(slot: string, text: string): boolean {
    if (text === "") return false;
    const shape = valueShape(text);
    let set = this.seenTailShapes.get(slot);
    if (!set) {
      set = new Set();
      this.seenTailShapes.set(slot, set);
    }
    if (set.has(shape)) return false;
    set.add(shape);
    return true;
  }

  private putLayoutBar(layout: LayoutAlternatives, index: number, bar: LegendBar, tailOnly: boolean): boolean {
    const parts = legendParts(bar);
    const status = statusParts(bar);
    let changed = false;
    const closeChanged = layout.price.close.setAt(index, parts.close);
    const changeChanged = layout.price.change.setAt(index, parts.change);
    const timeChanged = layout.price.time.setAt(index, parts.time);
    const fetchedChanged = layout.price.fetched.setAt(index, status.fetched);
    const futureChanged = layout.price.future.setAt(index, status.future);
    const closeNew = this.recordTailShape("close", parts.close);
    const changeNew = this.recordTailShape("change", parts.change);
    const timeNew = this.recordTailShape("time", parts.time);
    const fetchedNew = this.recordTailShape("fetched", status.fetched);
    const futureNew = this.recordTailShape("future", status.future);
    if (tailOnly) {
      if (closeNew || changeNew || timeNew || fetchedNew || futureNew) changed = true;
    } else if (closeChanged || changeChanged || timeChanged || fetchedChanged || futureChanged) {
      changed = true;
    }
    for (let i = 0; i < parts.cells.length; i++) {
      const [label, value, change] = parts.cells[i]!;
      let field = layout.cells[i];
      if (!field) {
        field = { label, values: new TrackedValues() };
        layout.cells.push(field);
        changed = true;
      }
      const text = `${value}${this.display.showOhlcChange && change ? ` (${change.text})` : ""}`;
      const cellChanged = field.values.setAt(index, text);
      const cellNew = this.recordTailShape(`cell:${i}`, text);
      if (tailOnly ? cellNew : cellChanged) changed = true;
    }
    return changed;
  }

  private truncateLayout(layout: LayoutAlternatives, length: number): boolean {
    let changed = false;
    if (layout.price.close.truncate(length)) changed = true;
    if (layout.price.change.truncate(length)) changed = true;
    if (layout.price.time.truncate(length)) changed = true;
    if (layout.price.fetched.truncate(length)) changed = true;
    if (layout.price.future.truncate(length)) changed = true;
    for (const cell of layout.cells) if (cell.values.truncate(length)) changed = true;
    return changed;
  }

  setActive(active: boolean): void {
    if (this.disposed || this.active === active) return;
    this.active = active;
    if (!active) {
      if (this.presentationFrame !== null) {
        cancelAnimationFrame(this.presentationFrame);
        this.presentationFrame = null;
        this.deferredFit = this.deferredFit === "content" ? "content" : "geometry";
      }
      return;
    }
    if (this.deferredFit !== null) {
      const change = this.deferredFit;
      this.deferredFit = null;
      this.fit(change);
    }
  }

  holdMeasure(held: boolean): void {
    if (held === this.measureHeld) return;
    this.measureHeld = held;
    if (!held && this.presentation.kind === "invalidated") this.fit("content");
  }

  fit(change: LayoutChange): void {
    if (change === "content") this.presentation = { kind: "invalidated" };
    if (this.disposed) return;
    if (!this.active) {
      this.deferredFit = this.deferredFit === "content" || change === "content" ? "content" : "geometry";
      return;
    }
    if (this.presentationFrame !== null) return;
    this.presentationFrame = requestAnimationFrame(() => {
      this.presentationFrame = null;
      this.refreshPresentation();
    });
  }

  flushPresentation(): void {
    if (this.disposed || !this.active || this.presentationFrame === null) return;
    cancelAnimationFrame(this.presentationFrame);
    this.presentationFrame = null;
    this.notifyAvoid = false;
    try {
      this.refreshPresentation();
    } finally {
      this.notifyAvoid = true;
    }
  }

  private readGeometryInputs(): LegendGeometryInputs {
    const viewport = this.presentationHost.readViewport();
    return {
      desktop: !this.phone,
      chart: geometryBox(this.parent),
      viewport: { axisWidth: viewport.axisWidth, pricePane: viewport.pricePane ? { top: viewport.pricePane.top, height: viewport.pricePane.height } : null },
    };
  }

  private contentBounds(root: HTMLElement): { right: number; bottom: number } {
    const box = root.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(root);
    const boxes = [...range.getClientRects(), ...[...root.querySelectorAll("*")].flatMap((element) => [...element.getClientRects()])].filter((rect) => rect.width > 0 && rect.height > 0);
    return { right: Math.max(box.left, ...boxes.map((rect) => rect.right)), bottom: Math.max(box.top, ...boxes.map((rect) => rect.bottom)) };
  }

  private rowBounds(root: HTMLElement, top: number, hidden: string | null = null): Omit<LegendBox, "left"> | null {
    const leaves = [...root.querySelectorAll("*")].filter((element) => element.childElementCount === 0 && (hidden === null || element.closest(hidden) === null)).map((element) => element.getBoundingClientRect())
      .filter((rect) => rect.width > 0 && rect.height > 0 && rect.top >= top - 1);
    if (leaves.length === 0) return null;
    return { top: Math.min(...leaves.map((rect) => rect.top)), right: Math.max(...leaves.map((rect) => rect.right)), bottom: Math.max(...leaves.map((rect) => rect.bottom)) };
  }

  private projection(): LegendProjection {
    const root = el("div", this.root.className);
    root.dataset.legendProjection = "";
    root.toggleAttribute("data-bare", !this.display.showLegend);
    root.setAttribute("aria-hidden", "true");
    root.inert = true;
    root.style.maxWidth = this.root.style.maxWidth;
    root.style.visibility = "hidden";
    root.style.pointerEvents = "none";
    const headInChart = this.head.parentElement === this.root;
    const head = this.head.cloneNode(false) as HTMLElement;
    for (const child of headInChart ? this.head.children : []) {
      if (child === this.price.row) continue;
      head.append(child.cloneNode(true));
    }
    const body = el("div", this.body.className);
    body.hidden = !this.display.showLegend;
    const hasFuture = this.layout.price.future.values.length > 0;
    const price = priceFields(hasFuture);
    price.row.hidden = !this.layout.present;
    const quotedTexts: Partial<Record<keyof PriceAlternatives, string>> = this.quotedTitle ?? {};
    const field = (name: keyof PriceAlternatives): LegendField => {
      const element = price.fields[name];
      const alternatives = this.layout.price[name].values;
      element.hidden = alternatives.length === 0;
      element.textContent = alternatives[0] ?? "";
      return { element, alternatives, overlay: quotedTexts[name] };
    };
    const fields = headInChart ? [field("close"), field("change"), field("time"), field("fetched")] : [];
    if (headInChart && hasFuture) fields.push(field("future"));
    const line = el("div", OHLC_LINE);
    line.dataset.ohlcLine = "";
    const group = el("div", VENUE_AND_OHLC);
    const ohlc = el("div", OHLC);
    ohlc.dataset.ohlc = "";
    ohlc.hidden = !this.layout.present;
    line.hidden = !this.layout.present;
    for (const { label, values } of this.layout.cells) {
      const alternatives = values.values;
      const root = el("span", "");
      const slot = el("span", "", alternatives[0] ?? "");
      root.append(ohlcLabel(label), slot);
      ohlc.append(root);
      fields.push({ element: slot, alternatives });
    }
    group.append(ohlc);
    line.append(group);
    if (this.display.showLegend) {
      head.append(price.row);
      body.append(line);
    }
    const projectionTier = this.measuringTier ?? this.tier;
    for (const projected of this.presentationHost.projectRows(projectionTier)) {
      body.append(projected.root);
      fields.push(...projected.fields);
    }
    if (headInChart) root.append(head);
    if (!this.notice.hidden) root.append(this.notice.cloneNode(true));
    if (!this.display.showLegend) root.append(line);
    root.append(body);
    return { root, fields };
  }

  private applyHostTier(tier: LegendTier, desktop: boolean): void {
    if (this.host.dataset.legendTier !== tier) this.host.dataset.legendTier = tier;
    if (desktop) {
      if (this.host.dataset.legendDensity !== "compact") this.host.dataset.legendDensity = "compact";
    } else delete this.host.dataset.legendDensity;
  }

  private applyTier(tier: LegendTier, desktop: boolean): void {
    this.tier = tier;
    this.applyHostTier(tier, desktop);
    this.presentationHost.applyTier(tier);
    this.mountPriceRow();
  }

  private refreshPresentation(): void {
    if (this.measureHeld && this.presentation.kind === "invalidated" && this.avoidBox) return;
    const inputs = this.readGeometryInputs();
    if (this.presentation.kind === "settled" && sameGeometryInputs(this.presentation.inputs, inputs)) return;
    this.presentation = { kind: "invalidated" };
    const previousAvoid = this.avoidBox;
    const previousRows = this.rowsBox;
    const previousQuietRows = this.quietRowsBox;
    const previousOhlcBottom = this.ohlcBottomInPane;
    const { viewport, chart: chartBox } = inputs;
    if (!viewport.pricePane) {
      delete this.host.dataset.legendDensity;
      delete this.host.dataset.legendTier;
      this.avoidBox = null;
      this.rowsBox = null;
      this.quietRowsBox = null;
      this.ohlcBottomInPane = null;
      this.presentation = { kind: "settled", inputs };
      if (this.notifyAvoid && (!sameAvoidBox(previousAvoid, this.avoidBox) || !sameAvoidBox(previousRows, this.rowsBox) || !sameAvoidBox(previousQuietRows, this.quietRowsBox) || previousOhlcBottom !== this.ohlcBottomInPane)) this.presentationHost.onAvoidChange?.();
      return;
    }
    const paneBottom = chartBox.y + viewport.pricePane.top + viewport.pricePane.height;
    const plotRight = chartBox.x + chartBox.width - viewport.axisWidth;
    const measureProjection = (tier: LegendTier) => {
      this.applyHostTier(tier, inputs.desktop);
      this.measuringTier = tier;
      const projection = this.projection();
      this.parent.append(projection.root);
      reserveLegendFields(projection.fields);
      return { root: projection.root, content: this.contentBounds(projection.root), origin: projection.root.getBoundingClientRect() };
    };
    let resolvedTier = legendTier({ chartWidth: chartBox.width, paneHeight: viewport.pricePane.height, phone: !inputs.desktop });
    let measured: ReturnType<typeof measureProjection> | null = null;
    try {
      measured = measureProjection(resolvedTier);
      const nextFromCompact = resolvedTier === "compact" && (measured.content.right > plotRight + 0.5 || measured.content.bottom > paneBottom + 0.5) ? denserTier(resolvedTier) : null;
      if (nextFromCompact) {
        measured.root.remove();
        resolvedTier = nextFromCompact;
        measured = measureProjection(resolvedTier);
      }
      this.applyTier(resolvedTier, inputs.desktop);
      this.avoidBox = { left: measured.origin.left - chartBox.x, top: measured.origin.top - chartBox.y, right: measured.content.right - chartBox.x, bottom: measured.content.bottom - chartBox.y };
      const ohlcRect = measured.root.querySelector<HTMLElement>("[data-ohlc-line]")?.getBoundingClientRect();
      this.ohlcBottomInPane = inputs.desktop && ohlcRect && ohlcRect.height > 0 ? ohlcRect.bottom - chartBox.y - viewport.pricePane.top : null;
      const rowsBoxOf = (hidden: string | null): LegendBox | null => {
        const rows = this.ohlcBottomInPane !== null && ohlcRect && this.avoidBox ? this.rowBounds(measured!.root, ohlcRect.bottom, hidden) : null;
        return rows && this.avoidBox && { left: this.avoidBox.left, top: rows.top - chartBox.y, right: rows.right - chartBox.x, bottom: rows.bottom - chartBox.y };
      };
      this.rowsBox = rowsBoxOf(null);
      this.quietRowsBox = rowsBoxOf(HOVER_ONLY_PARTS);
    } finally {
      this.measuringTier = null;
      measured?.root.remove();
    }
    this.presentation = { kind: "settled", inputs };
    if (this.notifyAvoid && (!sameAvoidBox(previousAvoid, this.avoidBox) || !sameAvoidBox(previousRows, this.rowsBox) || !sameAvoidBox(previousQuietRows, this.quietRowsBox) || previousOhlcBottom !== this.ohlcBottomInPane)) this.presentationHost.onAvoidChange?.();
  }

  dispose(): void {
    this.disposed = true;
    this.phoneMedia.removeEventListener("change", this.onPhoneChange);
    document.fonts.removeEventListener("loadingdone", this.fontsChanged);
    if (this.presentationFrame !== null) cancelAnimationFrame(this.presentationFrame);
    this.presentationResize.disconnect();
    this.presentationMutations.disconnect();
    delete this.host.dataset.legendDensity;
    delete this.host.dataset.legendTier;
    this.root.remove();
  }
}
