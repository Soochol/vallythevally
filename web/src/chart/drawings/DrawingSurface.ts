import { ownsChartKeyboard } from "../../ui/topLayer";
import type { IPaneApi, Logical, Time } from "lightweight-charts";
import { isTypingTarget } from "../../lib/typingTarget";
import { DESKTOP_QUERY } from "../../lib/media";
import { cellDrawing, toggleDrawingMode, useDrawingSession } from "../../stores/drawingSession";
import { useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { currentActionKeys, useUiStore } from "../../stores/ui";
import type { ChartExtension, ChartHost } from "../extensions";
import { chartTimeProjection } from "../timeAxis";
import { formatBarTime } from "../../lib/time";
import { barLength, fromScreen, logicalToT, startAt, tToLogical, timelineOf, toolContext, type Frame } from "./anchor";
import { reusableStyle } from "./objects";
import { DrawingLayer, VLinePaneLayer } from "./DrawingLayer";
import { fineDemand, frameHit, placementPreview, renderItem, visible, type RenderFrame, type SnapIndicator } from "./frame";
import * as clipboard from "./clipboard";
import { DrawingEdits, type ReorderDirection } from "./edits";
import { idsInBox, shapeBounds, unionBoxes, type Hit, type NudgeKey } from "./geometry";
import { holds, resolvePress, type DragAction, type Mods } from "./gestures";
import { matchDrawingHotkey, type DrawingHotkey } from "../../lib/hotkeys";
import { captures, IDLE, step, type Context, type Effect, type Input, type Interaction } from "./interaction";
import { effectiveMagnet, ohlcSource, snap } from "./magnet";
import { measureShapes } from "./modes/measure";
import { resolvePanel, type DrawingTarget, type PanelResolution } from "./panelTarget";
import type { DrawingSync } from "./sync";
import type { Shape, Tool, ToolContext } from "./toolSpec";
import { toolOf, toolReach } from "./tools";
import type { DrawingBody, DrawingPanel, DrawingScope, ScreenPoint } from "./types";
import type { DrawingPoint } from "../../api/generated/DrawingPoint";
import { modeOf, registeredModes, type ModeContext, type TransientShapes } from "./modes";
import type { WindowId } from "../../layout/kinds";
import { registerDrawingDepth, undoChartSettings } from "../settingsHistory";
import { createDrawingEditor, keepDrawingEditor } from "./liveEditor";

export interface DrawingSurfacePolicy {
  readonly isEditable: () => boolean;
  readonly isActive: () => boolean;
}

type TargetKey = DrawingTarget["key"];

interface TargetBinding {
  target: DrawingTarget;
  layer: DrawingLayer;
}

interface MirrorItem {
  id: string;
  tool: DrawingBody["tool"];
  panel: TargetKey;
  pane: number;
  selected: boolean;
  points: (ScreenPoint | null)[];
  handles: ScreenPoint[];
  texts: string[];
}

interface HitAtResult {
  binding: TargetBinding;
  localAt: ScreenPoint;
  hit: Hit;
}

const surfaces = new Map<WindowId, DrawingSurface>();
export const surfaceFor = (cellId: WindowId) => surfaces.get(cellId);
const modsOf = (e: MouseEvent | KeyboardEvent): Mods => ({ ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, shift: e.shiftKey });
const toast = (text: string) => useSelectionStore.getState().showToast(text);

function sameDrawings(a: readonly DrawingBody[], b: readonly DrawingBody[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export class DrawingSurface implements ChartExtension {
  private state: Interaction = IDLE;
  private targets: readonly DrawingTarget[] = [];
  private bindings = new Map<TargetKey, TargetBinding>();
  private pressKey: TargetKey | null = null;
  private mirrorEntries = new Map<TargetKey, MirrorItem[]>();
  private boxHitCounts = new Map<TargetKey, number>();
  private cloneCount = 0;
  private resolutionCache: { targets: readonly DrawingTarget[]; drawings: readonly DrawingBody[]; map: Map<string, PanelResolution> } | null = null;
  private cleanup: (() => void)[] = [];
  private pointer: number | null = null;
  private scroll: { handleScroll: ReturnType<ChartHost["chart"]["options"]>["handleScroll"]; handleScale: ReturnType<ChartHost["chart"]["options"]>["handleScale"] } | null = null;
  private mirror = document.createElement("div");
  private lastMirror = "";
  private editable = false;
  private raf: number | null = null;
  private paneLayers = new Map<IPaneApi<Time>, VLinePaneLayer>();
  private transient: (TransientShapes & { createdAt: number; key: TargetKey }) | null = null;
  private snapState: { indicator: SnapIndicator; key: TargetKey } | null = null;
  private lastPointer: ScreenPoint | null = null;
  private autoExitingMeasure = false;
  private readonly edits: DrawingEdits;
  private readonly frameListeners = new Set<() => void>();
  private readonly targetListeners = new Set<() => void>();

  constructor(
    readonly host: ChartHost,
    readonly cellId: WindowId,
    readonly sync: DrawingSync,
    private readonly policy?: DrawingSurfacePolicy,
  ) {
    this.editable = this.resolveEditable();
    this.edits = new DrawingEdits(sync, cellId, () => { const view = host.view(); return view ? { symbol: view.symbol, scope: this.newScope(), period: view.period } : null; });
    this.mirror.className = "drawing-mirror";
    this.mirror.setAttribute("aria-hidden", "true");
    this.mirror.hidden = true;
    host.el.append(this.mirror);
    this.syncTargets();
    surfaces.set(cellId, this);
    const on = <K extends keyof HTMLElementEventMap>(name: K, handler: (e: HTMLElementEventMap[K]) => void) => {
      const listener = (event: HTMLElementEventMap[K]) => {
        if (event.composedPath().some((target) => target instanceof Element && target.hasAttribute("data-chart-control"))) return;
        handler(event);
      };
      host.el.addEventListener(name, listener, { capture: true });
      this.cleanup.push(() => host.el.removeEventListener(name, listener, { capture: true }));
    };
    on("pointerdown", (e) => this.onPointer(e, "down"));
    on("pointermove", (e) => this.onPointer(e, "move"));
    on("pointerup", (e) => this.onPointer(e, "up"));
    on("pointerleave", () => {
      this.lastPointer = null;
      if (this.snapState !== null) {
        this.snapState = null;
        this.refresh();
      }
    });
    on("pointercancel", () => this.reset());
    on("lostpointercapture", () => { if (this.pointer !== null) this.reset(); });
    on("contextmenu", (e) => this.contextMenu(e));
    on("dblclick", (e) => {
      if (this.state.kind === "placing") {
        e.preventDefault();
        e.stopImmediatePropagation();
        const next = this.input({ kind: "finish" });
        if (next.kind === "idle") {
          this.pressKey = null;
          this.snapState = null;
        }
        return;
      }
      const hitInfo = this.hitAt(this.local(e));
      if (!hitInfo) return;
      const hit = hitInfo.hit;
      if (hit.kind === "empty") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const drawing = hitInfo.binding.layer.current().items.find((item) => item.id === hit.id)?.drawing;
      this.openEditor(hit.id, drawing && toolOf(drawing.tool)?.text?.editOnPlace ? "text" : "settings");
    });
    const key = (e: KeyboardEvent) => this.onKey(e);
    window.addEventListener("keydown", key, true);
    const blur = () => this.reset();
    window.addEventListener("blur", blur);
    this.cleanup.push(() => window.removeEventListener("keydown", key, true), () => window.removeEventListener("blur", blur));
    this.cleanup.push(sync.subscribe(() => this.refresh()));
    this.cleanup.push(registerDrawingDepth(cellId, () => sync.history(cellId).past.length));
    this.cleanup.push(host.fineBars.subscribe(() => this.refresh()));
    this.cleanup.push(host.onDrawingTargets(() => { this.syncTargets(); this.refresh(); }));
    this.cleanup.push(useDrawingSession.subscribe((s, old) => {
      if (this.isActive() && (s.tool !== old.tool || s.mode !== old.mode)) {
        if (this.autoExitingMeasure) {
          this.autoExitingMeasure = false;
        } else {
          this.reset();
        }
      }
      this.refresh();
    }));
    this.cleanup.push(useSelectionStore.subscribe((s, old) => { if (old.activeCell === this.cellId && s.activeCell !== this.cellId) this.reset(); }));
    this.cleanup.push(useUiStore.subscribe(() => this.refresh()));
    if (!policy) {
      const media = matchMedia(DESKTOP_QUERY);
      const onMediaChange = () => this.syncEditable();
      media.addEventListener("change", onMediaChange);
      this.cleanup.push(() => media.removeEventListener("change", onMediaChange));
    }
    const observer = new MutationObserver(() => this.refresh());
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    this.cleanup.push(() => observer.disconnect());
  }

  private priceBinding(): TargetBinding {
    const binding = this.bindings.get("price");
    if (!binding) throw new Error("Missing price drawing binding");
    return binding;
  }

  private priceTarget(): DrawingTarget {
    const target = this.bindings.get("price")?.target ?? this.targets.find((t) => t.key === "price");
    if (!target) throw new Error("Missing price drawing target");
    return target;
  }

  private bindingBounds(target: DrawingTarget): { top: number; height: number } {
    const height = target.bounds.height > 0
      ? target.bounds.height
      : (this.host.chart.panes()[target.paneIndex]?.getHeight() ?? (target.paneIndex === 0 ? this.host.el.clientHeight : 0));
    return { top: target.bounds.top, height };
  }

  private resolveFor(drawings: readonly DrawingBody[]): Map<string, PanelResolution> {
    const cached = this.resolutionCache;
    if (cached !== null && cached.targets === this.targets && sameDrawings(cached.drawings, drawings)) {
      return cached.map;
    }
    const map = new Map<string, PanelResolution>();
    for (const drawing of drawings) {
      map.set(drawing.id, resolvePanel(drawing.panel, this.targets));
    }
    const entry = { targets: this.targets, drawings, map };
    this.resolutionCache = entry;
    queueMicrotask(() => {
      if (this.resolutionCache === entry) this.resolutionCache = null;
    });
    return map;
  }

  private bindingFor(drawing: DrawingBody): TargetBinding | null {
    const res = resolvePanel(drawing.panel, this.targets);
    return res.kind === "shown" ? (this.bindings.get(res.target.key) ?? null) : null;
  }

  private syncTargets() {
    this.targets = this.host.drawingTargets();
    this.resolutionCache = null;
    const active = new Map<TargetKey, DrawingTarget>();
    for (const target of this.targets) {
      if (target.key === "price" || target.state === "shown") active.set(target.key, target);
    }
    for (const [key, binding] of this.bindings) {
      const next = active.get(key);
      if (!next || next.series !== binding.target.series) {
        binding.target.series.detachPrimitive(binding.layer);
        this.bindings.delete(key);
        this.mirrorEntries.delete(key);
        this.boxHitCounts.delete(key);
        if (this.pressKey === key) {
          this.pressKey = null;
          if (this.state.kind !== "idle") {
            this.state = IDLE;
            this.release();
          }
        }
        if (this.snapState?.key === key) {
          this.snapState = null;
        }
        if (this.transient?.key === key) {
          this.transient = null;
        }
      }
    }
    const nextBindings = new Map<TargetKey, TargetBinding>();
    for (const [key, target] of active) {
      const existing = this.bindings.get(key);
      if (existing && existing.target.series === target.series) {
        existing.target = target;
        nextBindings.set(key, existing);
      } else {
        const layer = new DrawingLayer(
          () => this.build(key),
          () => { for (const listener of this.frameListeners) listener(); },
        );
        nextBindings.set(key, { target, layer });
        target.series.attachPrimitive(layer);
      }
    }
    this.bindings = nextBindings;
    this.attachPanes();
    this.flushMirror();
    for (const listener of this.targetListeners) listener();
  }

  reattach() {}

  private attachPanes() {
    const active = new Set(this.host.chart.panes().slice(1));
    for (const [pane, primitive] of this.paneLayers) {
      if (active.has(pane)) continue;
      pane.detachPrimitive(primitive);
      this.paneLayers.delete(pane);
    }
    for (const pane of active) {
      if (this.paneLayers.has(pane)) continue;
      const primitive = new VLinePaneLayer(
        () => this.priceBinding().layer.current().items.flatMap((item) => item.shapes.filter((shape): shape is Extract<Shape, { kind: "vline" }> => shape.kind === "vline")),
        () => pane.getHeight(),
      );
      pane.attachPrimitive(primitive);
      this.paneLayers.set(pane, primitive);
    }
  }

  private detachPanes() {
    for (const [pane, primitive] of this.paneLayers) pane.detachPrimitive(primitive);
    this.paneLayers.clear();
  }

  dispose() {
    this.reset();
    this.cleanup.forEach((f) => f());
    this.detachPanes();
    this.host.fineBars.demand([]);
    for (const binding of this.bindings.values()) {
      binding.target.series.detachPrimitive(binding.layer);
    }
    this.bindings.clear();
    this.mirrorEntries.clear();
    this.boxHitCounts.clear();
    this.resolutionCache = null;
    this.mirror.remove();
    if (this.raf !== null) cancelAnimationFrame(this.raf);
    if (surfaces.get(this.cellId) === this) surfaces.delete(this.cellId);
  }

  focus() { this.host.el.parentElement?.focus({ preventScroll: true }); }
  reset() {
    if (this.cell().editor !== null) keepDrawingEditor(this.cellId, false);
    this.state = IDLE;
    this.pressKey = null;
    this.snapState = null;
    this.release();
    this.refresh();
  }

  refresh() {
    if (this.raf !== null) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = null;
      this.resolutionCache = null;
      for (const binding of this.bindings.values()) binding.layer.refresh();
      this.flushMirror();
      if (this.transient) this.refresh();
    });
  }

  frame() { return this.priceBinding().layer.current(); }

  onFrame(listener: () => void): () => void {
    this.frameListeners.add(listener);
    return () => { this.frameListeners.delete(listener); };
  }

  drawingTargets(): readonly DrawingTarget[] { return this.targets; }

  onTargets(listener: () => void): () => void {
    this.targetListeners.add(listener);
    return () => { this.targetListeners.delete(listener); };
  }

  resolveDrawing(drawing: DrawingBody): PanelResolution {
    return resolvePanel(drawing.panel, this.targets);
  }

  toolContextFor(drawing: DrawingBody): ToolContext {
    const res = this.resolveDrawing(drawing);
    if (res.kind === "shown") {
      const binding = this.bindings.get(res.target.key);
      return binding?.layer.current().ctx ?? this.context(res.target).ctx;
    }
    if (res.kind === "hidden") {
      return this.context(res.target).ctx;
    }
    const price = this.priceBinding();
    if (drawing.panel === undefined) {
      return price.layer.current().ctx ?? this.context(price.target).ctx;
    }
    const f = this.projection(price.target);
    return toolContext(f, { price: (value) => value.toFixed(2), time: (t) => formatBarTime(t, f.timeline.period) }, "value");
  }

  toolContext(): ToolContext {
    const first = this.selected()[0];
    if (first) return this.toolContextFor(first);
    const price = this.priceBinding();
    return price.layer.current().ctx ?? this.context(price.target).ctx;
  }

  paneBoundsFor(drawing?: DrawingBody): { readonly top: number; readonly height: number; readonly width: number } {
    const chosen = drawing ?? this.selected()[0];
    const res = chosen ? this.resolveDrawing(chosen) : null;
    const target = res && res.kind !== "missing" ? res.target : this.priceTarget();
    const { top, height } = this.bindingBounds(target);
    return { top, height, width: this.host.chart.timeScale().width() };
  }

  selectionPaneBounds(): { readonly top: number; readonly height: number; readonly width: number } {
    const width = this.host.chart.timeScale().width();
    const selected = this.cell().selected;
    if (selected.length === 0) {
      const { top, height } = this.bindingBounds(this.priceTarget());
      return { top, height, width };
    }
    let minTop = Number.POSITIVE_INFINITY;
    let maxBottom = Number.NEGATIVE_INFINITY;
    for (const binding of this.bindings.values()) {
      const frame = binding.layer.current();
      if (!frame.items.some((item) => selected.includes(item.id))) continue;
      const { top, height } = this.bindingBounds(binding.target);
      if (height <= 0) continue;
      minTop = Math.min(minTop, top);
      maxBottom = Math.max(maxBottom, top + height);
    }
    if (!Number.isFinite(minTop)) return this.paneBoundsFor();
    return { top: minTop, height: Math.max(0, maxBottom - minTop), width };
  }

  projection(target: DrawingTarget = this.priceTarget()): Frame {
    const h = this.host;
    const ts = h.chart.timeScale();
    const view = h.view();
    const period = view?.period ?? "D";
    const bars = h.bars();
    const { height } = this.bindingBounds(target);
    return {
      timeline: timelineOf(bars, period),
      bars,
      logScale: target.key === "price" && view?.settings.scale === "log",
      fine: h.fineBars,
      pane: { width: ts.width(), height },
      axes: {
        time: {
          coordinateOf: (i) => ts.logicalToCoordinate(i as Logical),
          indexAt: (x) => ts.coordinateToLogical(x),
          barSpacing: ts.options().barSpacing,
          projection: chartTimeProjection(ts, period),
        },
        price: {
          toY: (v) => target.series.priceToCoordinate(v),
          toPrice: (y) => target.series.coordinateToPrice(y),
        },
      },
    };
  }

  syncEditable(): void {
    const next = this.resolveEditable();
    if (next !== this.editable) {
      this.editable = next;
      this.reset();
    }
    this.refresh();
  }

  private resolveEditable(): boolean {
    if (this.policy) return this.policy.isEditable();
    return matchMedia(DESKTOP_QUERY).matches;
  }

  private isActive() {
    if (this.policy) return this.policy.isActive();
    return useSelectionStore.getState().activeCell === this.cellId;
  }
  private cell() { return cellDrawing(useDrawingSession.getState(), this.cellId); }
  private liveTool() { const { tool, mode } = useDrawingSession.getState(); return this.isActive() ? { tool, mode } : { tool: null, mode: null }; }

  private context(target: DrawingTarget = this.priceTarget(), frame: Frame = this.projection(target)): Context {
    const live = this.liveTool();
    const prefs = useUiStore.getState().prefs.drawing;
    const view = this.host.view();
    const units = target.key === "price" ? "price" : "value";
    const ctx = toolContext(frame, { price: target.format, time: (t) => formatBarTime(t, frame.timeline.period) }, units);
    const raw = view ? this.sync.drawings(view.symbol) : [];
    const resolved = this.resolveFor(raw);
    const drawings = raw.filter((d) => {
      const res = resolved.get(d.id);
      return res?.kind === "shown" && res.target.key === target.key;
    });
    return {
      tool: live.tool === null ? null : toolOf(live.tool) ?? null,
      selected: this.cell().selected,
      drawings,
      lockAll: prefs.lockAll,
      registeredModes: registeredModes(),
      mode: live.mode,
      ctx,
      point: (at, action, mods) => this.point(target, frame, at, action, mods),
    };
  }

  private hiddenPaneAt(hostAt: ScreenPoint): boolean {
    const width = this.host.chart.timeScale().width();
    if (hostAt.x < 0 || hostAt.x >= width) return false;
    for (const target of this.targets) {
      if (target.state !== "hidden") continue;
      const { top, height } = this.bindingBounds(target);
      if (hostAt.y >= top && hostAt.y < top + height) return true;
    }
    return false;
  }

  private isBlockedOnTarget(tool: DrawingBody["tool"], target: DrawingTarget): boolean {
    return target.paneIndex > 0 && toolReach(tool) === "price";
  }

  private clampToBinding(binding: TargetBinding, at: ScreenPoint): ScreenPoint {
    const bounds = this.bindingBounds(binding.target);
    return {
      x: at.x,
      y: Math.max(0, Math.min(Math.max(0, bounds.height), at.y - bounds.top)),
    };
  }

  private panelOfTarget(target: DrawingTarget, tool: DrawingBody["tool"]): DrawingPanel | undefined {
    if (tool === "vline" || target.key === "price" || target.indicator === null || target.scale === null) return undefined;
    return { indicator: target.indicator, scale: target.scale, indicatorId: target.key };
  }

  private point(target: DrawingTarget, frame: Frame, at: ScreenPoint, action: DragAction, mods: Mods) {
    const raw = fromScreen(frame, at);
    if (!raw) return null;
    const logical = tToLogical(frame.timeline, raw.t);
    if (logical === null || logical < -0.5) {
      this.snapState = null;
      return raw;
    }
    const start = startAt(frame.timeline, Math.floor(logical));
    if (start !== null && start > raw.t) {
      this.snapState = null;
      return raw;
    }
    if (start !== null && raw.t >= start + barLength(frame.timeline.period, start)) {
      this.snapState = null;
      return raw;
    }
    const prefs = useUiStore.getState().prefs.drawing;
    const invert = holds(action, mods).has("invertMagnet");
    const mode = effectiveMagnet({ on: prefs.magnet, strength: prefs.magnetStrength }, invert);
    const magnetSource = target.key === "price" ? ohlcSource(frame.bars) : target.magnet;
    const snapped = snap({ logical, price: raw.price, y: at.y }, mode, [magnetSource], frame.axes.price);
    const t = logicalToT(frame.timeline, snapped.logical);
    if (t === null) {
      this.snapState = null;
      return null;
    }
    const showSnap = action === "place" || action === "handle" || action === "measure";
    if (showSnap && snapped.onCandidate && mode !== "off") {
      const x = frame.axes.time.coordinateOf(snapped.logical);
      const y = frame.axes.price.toY(snapped.price);
      const tag = snapped.tag ?? "스냅";
      this.snapState = x !== null && y !== null
        ? { key: target.key, indicator: { at: { x, y }, cursor: at, searching: false, tag, priceText: target.format(snapped.price), strength: mode, inverted: invert } }
        : null;
    } else if (showSnap && mode === "weak") {
      this.snapState = { key: target.key, indicator: { at, cursor: at, searching: true, tag: "", priceText: "", strength: "weak", inverted: invert } };
    } else if (showSnap) {
      this.snapState = null;
    }
    return { t, price: snapped.price };
  }

  private previewSnap(at: ScreenPoint, mods: Mods) {
    const live = this.liveTool();
    const liveToolSpec = live.tool === null ? null : toolOf(live.tool) ?? null;
    const wantsSnap = (liveToolSpec !== null && liveToolSpec.placement.kind !== "freehand") || live.mode === "measure";
    if (!wantsSnap) {
      if (this.snapState !== null) {
        this.snapState = null;
        this.refresh();
      }
      return;
    }
    const before = this.snapState;
    const hitInfo = this.hitAt(at);
    if (!hitInfo || (live.tool !== null && this.isBlockedOnTarget(live.tool, hitInfo.binding.target))) {
      this.snapState = null;
    } else {
      const target = hitInfo.binding.target;
      this.point(target, this.projection(target), hitInfo.localAt, live.mode === "measure" ? "measure" : "place", mods);
    }
    const after = this.snapState;
    const changed =
      before?.key !== after?.key ||
      (before === null) !== (after === null) ||
      (before !== null && after !== null && (
        before.indicator.at.x !== after.indicator.at.x ||
        before.indicator.at.y !== after.indicator.at.y ||
        before.indicator.cursor?.x !== after.indicator.cursor?.x ||
        before.indicator.cursor?.y !== after.indicator.cursor?.y ||
        before.indicator.searching !== after.indicator.searching ||
        before.indicator.tag !== after.indicator.tag ||
        before.indicator.strength !== after.indicator.strength
      ));
    if (changed) this.refresh();
  }

  private setMirror(next: string) {
    if (this.lastMirror === next) return;
    this.lastMirror = next;
    this.mirror.dataset.drawings = next;
  }

  private flushMirror() {
    const combined: MirrorItem[] = [];
    for (const key of this.bindings.keys()) {
      const entries = this.mirrorEntries.get(key);
      if (!entries) continue;
      for (const item of entries) combined.push(item);
    }
    let totalBoxHits = 0;
    if (this.state.kind === "box") {
      for (const count of this.boxHitCounts.values()) totalBoxHits += count;
    }
    const cloneCount = this.state.kind === "dragging" && this.state.action === "clone" ? this.cloneCount : 0;
    this.setMirror(JSON.stringify(combined));
    this.mirror.dataset.boxHits = String(totalBoxHits);
    this.mirror.dataset.cloneCount = String(cloneCount);
  }

  private build(key: TargetKey): RenderFrame {
    const target = this.bindings.get(key)?.target ?? this.targets.find((t) => t.key === key);
    if (!target) {
      this.mirrorEntries.delete(key);
      this.boxHitCounts.delete(key);
      this.flushMirror();
      const ts = this.host.chart.timeScale();
      return {
        items: [],
        preview: [],
        transient: undefined,
        snapIndicator: null,
        box: null,
        boxHits: [],
        selectionGroupBox: null,
        clonePreview: null,
        pane: { width: ts.width(), height: 0 },
        ctx: null,
        editable: this.editable,
      };
    }
    const view = this.host.view();
    const cell = this.cell();
    const rawDrawings = view ? this.sync.drawings(view.symbol) : [];
    const resolved = this.resolveFor(rawDrawings);
    const targetDrawings = rawDrawings.filter((d) => {
      const res = resolved.get(d.id);
      return res?.kind === "shown" && res.target.key === key;
    });
    const activeKey = this.pressKey ?? "price";
    const isActive = key === activeKey;
    const snapIndicator = this.snapState?.key === key ? this.snapState.indicator : null;
    const hasTransient = this.transient !== null && this.transient.key === key;
    const pressPane = this.state.kind === "box" ? (this.bindings.get(activeKey)?.target.paneIndex ?? 0) : -1;
    const inBoxPane = this.state.kind === "box" && target.paneIndex === pressPane;
    if (targetDrawings.length === 0 && (!isActive || this.state.kind === "idle") && !hasTransient && snapIndicator === null && !inBoxPane) {
      if (key === "price") this.host.fineBars.demand([]);
      this.mirrorEntries.set(key, []);
      this.boxHitCounts.set(key, 0);
      if (isActive) this.cloneCount = 0;
      this.flushMirror();
      const ts = this.host.chart.timeScale();
      const { height } = this.bindingBounds(target);
      return {
        items: [],
        preview: [],
        transient: undefined,
        snapIndicator: null,
        box: null,
        boxHits: [],
        selectionGroupBox: null,
        clonePreview: null,
        pane: { width: ts.width(), height },
        ctx: null,
        editable: this.editable,
      };
    }
    const f = this.projection(target);
    const c = this.context(target, f);
    const prefs = useUiStore.getState().prefs.drawing;
    const editable = this.editable;
    const layoutId = useLayoutStore.getState().layout.id;
    const where = { layoutId, cellId: this.cellId, period: view?.period ?? "D", hideAll: prefs.hideAll, hiddenIds: cell.hiddenIds };
    if (key === "price") {
      this.host.fineBars.demand(fineDemand(f, targetDrawings.filter((d) => visible(d, where)), c.ctx));
    }
    let drawings = targetDrawings;
    const ghostIds = new Set<string>();
    let clonePreview: RenderFrame["clonePreview"] = null;
    if (isActive && this.state.kind === "dragging") {
      const preview = this.state.preview;
      if (this.state.action === "clone") {
        const ghosts = preview.map((d) => {
          const id = `${d.id}:preview`;
          ghostIds.add(id);
          return { ...d, id };
        });
        drawings = [...drawings, ...ghosts];
        if (this.lastPointer && ghosts.length > 0) {
          clonePreview = { count: ghosts.length, at: { x: this.lastPointer.x, y: this.lastPointer.y - target.bounds.top } };
        }
      } else {
        drawings = drawings.map((d) => preview.find((p) => p.id === d.id) ?? d);
      }
    }
    const rendered = drawings.filter((d) => visible(d, where))
      .map((d) => {
        const isGhost = ghostIds.has(d.id);
        const item = renderItem(d, !isGhost && editable && cell.selected.includes(d.id), c.ctx);
        if (item === null) return null;
        return { ...item, ...(cell.hoveredId === d.id ? { hovered: true } : {}), ...(isGhost ? { ghost: true } : {}), ...(!isGhost && cell.editor?.kind === "text" && cell.editor.original.id === d.id ? { textEditing: true } : {}) };
      }).filter((item) => item !== null);
    const boxHits = inBoxPane && this.state.kind === "box" ? idsInBox(rendered, this.state.start, this.state.end, f.pane) : [];
    const boxHitSet = new Set(boxHits);
    const items = boxHitSet.size === 0 ? rendered : rendered.map((item) => (boxHitSet.has(item.id) ? { ...item, boxHit: true } : item));
    const selectedVisible = editable && cell.selected.length >= 2
      ? items.filter((item) => !item.ghost && cell.selected.includes(item.id))
      : [];
    const selectionGroupBox = selectedVisible.length >= 2
      ? unionBoxes(selectedVisible.flatMap((item) => item.shapes.map((s) => shapeBounds(s, f.pane))))
      : null;
    const preview: Shape[] = [];
    if (isActive) {
      if (this.state.kind === "placing" || this.state.kind === "drawing") preview.push(...placementPreview(this.state, prefs.lastStyle[this.state.tool.tool] ?? this.state.tool.defaultStyle(), c.ctx));
      if (this.state.kind === "measuring" || this.state.kind === "measured") preview.push(...measureShapes(this.state.start, this.state.end, c.ctx));
      if (this.state.kind === "mode") preview.push(...(modeOf(this.state.mode)?.preview(this.state.path, this.modeContext({ items, ctx: c.ctx })) ?? []));
    }
    let transient: RenderFrame["transient"];
    if (this.transient !== null && this.transient.key === key) {
      const elapsed = performance.now() - this.transient.createdAt - this.transient.holdMs;
      if (elapsed >= this.transient.fadeMs) this.transient = null;
      else transient = { shapes: this.transient.shapes, opacity: Math.max(0, 1 - Math.max(0, elapsed) / Math.max(1, this.transient.fadeMs)) };
    }
    const top = target.bounds.top;
    this.mirrorEntries.set(
      key,
      items.filter((i) => !i.ghost).map((i) => ({
        id: i.id,
        tool: i.drawing.tool,
        panel: target.key,
        pane: target.paneIndex,
        selected: cell.selected.includes(i.id),
        points: i.drawing.points.map((p) => {
          const s = c.ctx.toScreen(p);
          return s === null ? null : { x: s.x, y: s.y + top };
        }),
        handles: i.handles.map((h) => ({ x: h.x, y: h.y + top })),
        texts: i.shapes.flatMap((s) => (s.kind === "text" ? [s.text] : [])),
      })),
    );
    this.boxHitCounts.set(key, boxHits.length);
    if (isActive) this.cloneCount = clonePreview?.count ?? 0;
    this.flushMirror();
    return {
      items,
      preview,
      transient,
      snapIndicator,
      box: isActive && this.state.kind === "box" ? this.state : null,
      boxHits,
      selectionGroupBox,
      clonePreview,
      pane: f.pane,
      ctx: c.ctx,
      editable,
    };
  }

  private hitAt(hostAt: ScreenPoint): HitAtResult | null {
    const width = this.host.chart.timeScale().width();
    if (hostAt.x < 0 || hostAt.x >= width) return null;
    let matchedPane: number | null = null;
    let paneTop = 0;
    const inPane: TargetBinding[] = [];
    for (const binding of this.bindings.values()) {
      const { top, height } = this.bindingBounds(binding.target);
      if (matchedPane === null) {
        if (hostAt.y >= top && hostAt.y < top + height) {
          matchedPane = binding.target.paneIndex;
          paneTop = top;
          inPane.push(binding);
        }
      } else if (binding.target.paneIndex === matchedPane) {
        inPane.push(binding);
      }
    }
    if (inPane.length === 0) return null;
    const localAt: ScreenPoint = { x: hostAt.x, y: hostAt.y - paneTop };
    let best: { binding: TargetBinding; hit: Exclude<Hit, { kind: "empty" }>; priority: number; z: number } | null = null;
    for (const binding of inPane) {
      const frame = binding.layer.current();
      const hit = frameHit(frame, localAt);
      if (hit.kind === "empty") continue;
      const priority = hit.kind === "handle" ? 3 : hit.part === "line" ? 2 : 1;
      const z = frame.items.find((item) => item.id === hit.id)?.z ?? -Infinity;
      if (best === null || priority > best.priority || (priority === best.priority && z >= best.z)) {
        best = { binding, hit, priority, z };
      }
    }
    if (best !== null) return { binding: best.binding, localAt, hit: best.hit };
    return { binding: inPane[0]!, localAt, hit: { kind: "empty" } };
  }

  private local(e: MouseEvent): ScreenPoint { const r = this.host.el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
  private setCursor(next: string) {
    if (this.host.el.style.cursor !== next) this.host.el.style.cursor = next;
  }

  private onPointer(e: PointerEvent, kind: "down" | "move" | "up") {
    if (!this.editable || (kind === "down" && e.button !== 0) || this.cell().editor) return;
    if (this.pointer !== null && this.pointer !== e.pointerId) return;
    const at = this.local(e);
    this.lastPointer = at;
    if (kind === "move" && (this.state.kind === "idle" || this.state.kind === "measured") && this.pointer === null) {
      const hitInfo = this.hitAt(at);
      const live = this.liveTool();
      if (
        live.tool !== null &&
        (
          (hitInfo !== null && this.isBlockedOnTarget(live.tool, hitInfo.binding.target)) ||
          (hitInfo === null && this.hiddenPaneAt(at))
        )
      ) {
        if (this.snapState !== null) {
          this.snapState = null;
          this.refresh();
        }
        this.setCursor("not-allowed");
        return;
      }
      this.previewSnap(at, modsOf(e));
      const aiming = live.mode === "eraser" || live.mode === "measure";
      const hitKind = hitInfo?.hit.kind ?? "empty";
      this.setCursor(live.tool || aiming ? "crosshair" : hitKind === "handle" ? "grab" : hitKind === "body" ? "move" : "");
      return;
    }
    if (kind === "down") {
      if ((this.state.kind === "placing" || this.state.kind === "measuring") && this.pressKey !== null) {
        const binding = this.bindings.get(this.pressKey);
        if (!binding) {
          this.reset();
          e.preventDefault();
          e.stopImmediatePropagation();
          return;
        }
        const localAt = this.clampToBinding(binding, at);
        this.focus();
        useDrawingSession.getState().patchCell(this.cellId, { popup: null });
        const next = this.input({ kind: "down", at: localAt, mods: modsOf(e), hit: { kind: "empty" } }, this.context(binding.target));
        if (next.kind === "idle" && this.pointer === null) {
          this.pressKey = null;
        }
        if ((next.kind === "idle" || next.kind === "measured") && this.snapState !== null) {
          this.snapState = null;
          this.refresh();
        }
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      const hitInfo = this.hitAt(at);
      const live = this.liveTool();
      if (!hitInfo) {
        if (this.state.kind === "measured") this.reset();
        if (live.tool !== null && this.hiddenPaneAt(at)) toast("숨긴 지표 위에는 그릴 수 없습니다");
        return;
      }
      if (live.tool !== null && this.isBlockedOnTarget(live.tool, hitInfo.binding.target)) {
        toast("이 도구는 가격 패널에만 그립니다");
        return;
      }
      this.focus();
      useDrawingSession.getState().patchCell(this.cellId, { popup: null });
      this.pressKey = hitInfo.binding.target.key;
      const wasCaptured = captures(this.state);
      const c = this.context(hitInfo.binding.target);
      const pressMode = c.tool ? "draw" : c.mode === "eraser" ? "erase" : c.mode === "measure" ? "measure" : "select";
      const resolution = resolvePress(pressMode, hitInfo.hit.kind, modsOf(e), c.registeredModes);
      if (resolution?.capturesPointer) this.capture(e.pointerId);
      const capturedHere = this.pointer !== null;
      this.input({ kind, at: hitInfo.localAt, mods: modsOf(e), hit: hitInfo.hit }, c);
      if (this.state.kind === "idle" && this.pointer === null) {
        this.pressKey = null;
      }
      if (wasCaptured || capturedHere || captures(this.state) || this.pointer !== null) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
      return;
    }
    if (this.pressKey === null) {
      if (kind === "up") {
        if ((this.state.kind === "idle" || this.state.kind === "measured") && this.snapState !== null) {
          this.snapState = null;
          this.refresh();
        }
        this.release();
      }
      return;
    }
    const binding = this.bindings.get(this.pressKey);
    if (!binding) {
      this.reset();
      return;
    }
    const localAt = this.clampToBinding(binding, at);
    const wasCaptured = captures(this.state);
    const capturedHere = this.pointer !== null;
    this.input({ kind, at: localAt, mods: modsOf(e) }, this.context(binding.target));
    if (wasCaptured || capturedHere || captures(this.state) || this.pointer !== null) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
    if (kind === "up") {
      if (this.state.kind === "idle") {
        this.pressKey = null;
      }
      if ((this.state.kind === "idle" || this.state.kind === "measured") && this.snapState !== null) {
        this.snapState = null;
        this.refresh();
      }
      this.release();
    }
    if (kind === "move") {
      if (this.state.kind === "idle" && this.pointer === null) {
        this.pressKey = null;
      }
      const live = this.liveTool();
      const aiming = this.state.kind === "mode" || live.mode === "eraser" || live.mode === "measure";
      const hit = frameHit(binding.layer.current(), localAt);
      this.setCursor(captures(this.state) && !aiming ? "grabbing" : live.tool || aiming ? "crosshair" : hit.kind === "handle" ? "grab" : hit.kind === "body" ? "move" : "");
    }
  }

  private capture(id: number) {
    this.pointer = id;
    this.host.el.setPointerCapture(id);
    if (this.scroll === null) {
      const { handleScale, handleScroll } = this.host.chart.options();
      this.scroll = structuredClone({ handleScale, handleScroll });
    }
    this.host.chart.applyOptions({ handleScroll: false, handleScale: false });
  }

  private release() {
    const id = this.pointer;
    this.pointer = null;
    if (id !== null && this.host.el.hasPointerCapture(id)) this.host.el.releasePointerCapture(id);
    if (this.scroll !== null) { this.host.chart.applyOptions(this.scroll); this.scroll = null; }
    this.host.el.style.cursor = "";
  }

  private input(e: Input, ctx?: Context): Interaction {
    const previous = this.state;
    if (previous.kind === "idle" && e.kind !== "down") return this.state;
    const binding = this.pressKey !== null ? this.bindings.get(this.pressKey) : undefined;
    const resolvedCtx = ctx ?? this.context(binding?.target ?? this.priceTarget());
    const transition = step(previous, e, resolvedCtx);
    this.state = transition.state;
    for (const effect of transition.effects) this.effect(effect);
    if (transition.state !== previous || transition.effects.length > 0) this.refresh();
    return this.state;
  }

  private placeOn(target: DrawingTarget, tool: Tool, points: DrawingPoint[]) {
    if (!this.host.view()) return;
    const session = useDrawingSession.getState();
    const prefs = useUiStore.getState().prefs.drawing;
    if (prefs.hideAll) useUiStore.getState().setDrawingPrefs({ hideAll: false });
    const baseStyle = prefs.lastStyle[tool.tool] ?? tool.defaultStyle();
    const style = tool.initStyle ? tool.initStyle(points, baseStyle, this.context(target).ctx) : baseStyle;
    const panel = this.panelOfTarget(target, tool.tool);
    const body = this.edits.place(tool, points, style, panel);
    if (!body) return;
    const continuous = prefs.keepDrawing || session.pinnedTool === body.tool;
    if (continuous) {
      session.select(this.cellId, []);
    } else {
      session.setTool(this.cellId, null);
      session.select(this.cellId, [body.id]);
    }
    if (tool.text?.editOnPlace) this.openEditor(body.id, "text");
  }

  private effect(effect: Effect) {
    const session = useDrawingSession.getState();
    switch (effect.kind) {
      case "select": session.select(this.cellId, effect.ids, effect.toggle); break;
      case "place": {
        const binding = this.bindings.get(this.pressKey ?? "price") ?? this.priceBinding();
        this.placeOn(binding.target, effect.tool, effect.points);
        break;
      }
      case "change": {
        if (effect.clone) this.commitClones(effect.preview);
        else { this.edits.move(effect.preview, effect.originals); session.select(this.cellId, effect.preview.map((d) => d.id)); }
        break;
      }
      case "box": {
        const pressBinding = this.bindings.get(this.pressKey ?? "price") ?? this.priceBinding();
        const paneIndex = pressBinding.target.paneIndex;
        const ids: string[] = [];
        for (const binding of this.bindings.values()) {
          if (binding.target.paneIndex !== paneIndex) continue;
          const f = binding.layer.current();
          ids.push(...idsInBox(f.items, effect.start, effect.end, f.pane));
        }
        session.select(this.cellId, ids);
        break;
      }
      case "mode": {
        if (effect.mode === "measure") {
          if (!useUiStore.getState().prefs.drawing.keepDrawing) {
            this.autoExitingMeasure = true;
            useDrawingSession.setState({ mode: null });
          }
          break;
        }
        const binding = this.bindings.get(this.pressKey ?? "price") ?? this.priceBinding();
        const frame = binding.layer.current();
        const ctx = frame.ctx ?? this.context(binding.target).ctx;
        const result = modeOf(effect.mode)?.finish(effect.path, effect.action === "erasePartial", this.modeContext({ items: frame.items, ctx }));
        if (result) {
          this.sync.commit(this.cellId, result.ops);
          if (result.transient) this.transient = { ...result.transient, createdAt: performance.now(), key: binding.target.key };
        }
        if (effect.mode === "eraser" && !useUiStore.getState().prefs.drawing.keepDrawing) useDrawingSession.setState({ mode: null });
        break;
      }
    }
  }

  private modeContext(frame: { items: RenderFrame["items"]; ctx: ToolContext }): ModeContext {
    return { ...frame, lockAll: useUiStore.getState().prefs.drawing.lockAll, panesBottom: this.host.el.clientHeight - this.host.chart.timeScale().height(), scope: this.newScope(), newId: () => crypto.randomUUID() };
  }

  newScope(): DrawingScope {
    const kind = useUiStore.getState().prefs.drawing.newScope;
    const layoutId = useLayoutStore.getState().layout.id;
    return kind === "symbol" ? { kind } : kind === "layout" ? { kind, layoutId } : { kind, layoutId, windowId: this.cellId };
  }

  selected() { return this.edits.selected(this.cell().selected); }

  updateSelected(change: (d: DrawingBody) => DrawingBody) {
    const ops = this.edits.update(this.cell().selected, change);
    const changed = ops.filter((op) => op.after.style !== op.before.style);
    if (changed.length) {
      const ui = useUiStore.getState();
      const lastStyle = { ...ui.prefs.drawing.lastStyle };
      for (const op of changed) lastStyle[op.after.tool] = reusableStyle(op.after.style);
      ui.setDrawingPrefs({ lastStyle });
    }
  }

  copy() { const symbol = this.host.view()?.symbol; if (symbol) useDrawingSession.setState({ clip: clipboard.copy(this.selected(), symbol) }); }

  paste() {
    const session = useDrawingSession.getState();
    const view = this.host.view();
    if (!view || !session.clip) return;
    const priceCtx = this.context().ctx;
    const result = this.edits.paste(session.clip, priceCtx.shiftBars);
    if (!result) return;
    useDrawingSession.setState({ clip: result.clip });
    session.select(this.cellId, result.bodies.map((d) => d.id));
    const missingCount = result.bodies.filter((d) => this.resolveDrawing(d).kind === "missing").length;
    if (missingCount > 0) {
      toast(`붙여넣은 드로잉 ${missingCount}개는 이 칸에 맞는 지표가 없어 보이지 않습니다`);
      return;
    }
    const ctxCache = new Map<TargetKey, ToolContext>([["price", priceCtx]]);
    const offscreen = result.bodies.some((d) => {
      const binding = this.bindingFor(d);
      if (!binding) return false;
      let ctx = ctxCache.get(binding.target.key);
      if (!ctx) {
        ctx = this.context(binding.target).ctx;
        ctxCache.set(binding.target.key, ctx);
      }
      return d.points.some((p) => {
        const s = ctx.toScreen(p);
        return s === null || s.y < 0 || s.y > ctx.paneHeight;
      });
    });
    if (offscreen) toast("보이는 범위 밖에 붙였습니다");
  }

  clone() {
    const ctxCache = new Map<TargetKey, ToolContext>();
    const ctxFor = (d: DrawingBody): ToolContext => {
      const target = this.bindingFor(d)?.target ?? this.priceTarget();
      let ctx = ctxCache.get(target.key);
      if (!ctx) {
        ctx = this.context(target).ctx;
        ctxCache.set(target.key, ctx);
      }
      return ctx;
    };
    this.commitClones(this.selected().map((d) => {
      const ctx = ctxFor(d);
      const tool = toolOf(d.tool);
      if (tool?.moveBody) return { ...d, ...tool.moveBody({ ...d, selected: false }, { x: 24, y: 24 }, ctx) };
      return { ...d, points: d.points.map((p) => ({ ...p, t: ctx.shiftBars(p.t, 5) ?? p.t })) };
    }));
  }

  private commitClones(drawings: readonly DrawingBody[]) {
    if (!this.host.view()) return;
    useDrawingSession.getState().select(this.cellId, this.edits.clone(drawings).map((d) => d.id));
  }

  remove(force = false) {
    this.edits.remove(this.cell().selected, { force, lockAll: useUiStore.getState().prefs.drawing.lockAll });
    useDrawingSession.getState().select(this.cellId, []);
  }

  openEditor(id: string, kind: "settings" | "text" = "settings") {
    if (this.cell().editor !== null) keepDrawingEditor(this.cellId, false);
    const d = this.edits.find(id);
    if (!d) return;
    const binding = this.bindingFor(d) ?? this.priceBinding();
    if (!binding.layer.current().ctx) binding.layer.refresh();
    const session = useDrawingSession.getState();
    session.select(this.cellId, [d.id]);
    session.patchCell(this.cellId, { editor: createDrawingEditor(kind, d), popup: null });
  }

  reorder(id: string, direction: ReorderDirection, targetId?: string, dropPosition: "above" | "below" = "below") { this.edits.reorder(id, direction, targetId, dropPosition); }

  textShapeOf(id: string): { readonly shape: Extract<Shape, { kind: "text" }>; readonly paneTop: number } | null {
    for (const binding of this.bindings.values()) {
      const item = binding.layer.current().items.find((candidate) => candidate.id === id);
      const shape = item?.shapes.find((candidate) => candidate.kind === "text");
      if (shape?.kind === "text") return { shape, paneTop: this.bindingBounds(binding.target).top };
    }
    return null;
  }

  selectionBounds() {
    const selected = this.cell().selected;
    if (selected.length === 0) return null;
    const boxes = [...this.bindings.values()].flatMap((binding) => {
      const frame = binding.layer.current();
      const top = this.bindingBounds(binding.target).top;
      return frame.items
        .filter((i) => selected.includes(i.id))
        .flatMap((i) => i.shapes.map((s) => {
          const b = shapeBounds(s, frame.pane);
          return { x1: b.x1, x2: b.x2, y1: b.y1 + top, y2: b.y2 + top };
        }));
    });
    return boxes.length
      ? {
          x1: Math.min(...boxes.map((b) => b.x1)),
          x2: Math.max(...boxes.map((b) => b.x2)),
          y1: Math.min(...boxes.map((b) => b.y1)),
          y2: Math.max(...boxes.map((b) => b.y2)),
        }
      : null;
  }

  private bindingAtY(hostY: number): TargetBinding | null {
    for (const binding of this.bindings.values()) {
      const { top, height } = this.bindingBounds(binding.target);
      if (hostY >= top && hostY < top + height) return binding;
    }
    return null;
  }

  targetAt(client: ScreenPoint): DrawingTarget | null {
    const r = this.host.el.getBoundingClientRect();
    return this.bindingAtY(client.y - r.top)?.target ?? null;
  }

  private plotWidth(): number {
    return this.host.chart.timeScale().width();
  }

  private pointOnBinding(binding: TargetBinding, plotX: number, hostY: number): { price: number; t: DrawingPoint["t"] | null } | null {
    const localY = hostY - this.bindingBounds(binding.target).top;
    const frame = this.projection(binding.target);
    const inPlot = plotX >= 0 && plotX < this.plotWidth();
    const onBar = inPlot ? fromScreen(frame, { x: plotX, y: localY }) : null;
    if (onBar) return onBar;
    const price = frame.axes.price.toPrice(localY);
    return price === null ? null : { price, t: null };
  }

  pointAt(client: ScreenPoint): { price: number; t: DrawingPoint["t"] | null; target: DrawingTarget } | null {
    const r = this.host.el.getBoundingClientRect();
    const plotX = client.x - r.left;
    const hostY = client.y - r.top;
    const binding = this.bindingAtY(hostY) ?? this.priceBinding();
    const point = this.pointOnBinding(binding, plotX, hostY);
    return point ? { ...point, target: binding.target } : null;
  }

  barTimeAt(client: ScreenPoint): number | null {
    const r = this.host.el.getBoundingClientRect();
    const plotX = client.x - r.left;
    if (plotX < 0 || plotX >= this.plotWidth()) return null;
    const logical = this.host.chart.timeScale().coordinateToLogical(plotX);
    if (logical === null) return null;
    const index = Math.round(logical);
    return this.host.bars()[index]?.t ?? null;
  }

  placeHorizontalLine(client: ScreenPoint) {
    const tool = toolOf("hline");
    if (!tool) return;
    const r = this.host.el.getBoundingClientRect();
    const hostAt: ScreenPoint = { x: client.x - r.left, y: client.y - r.top };
    const chosen = this.bindingAtY(hostAt.y);
    if (!chosen) {
      if (this.hiddenPaneAt(hostAt)) toast("숨긴 지표 위에는 그릴 수 없습니다");
      return;
    }
    const point = this.pointOnBinding(chosen, hostAt.x, hostAt.y);
    const t = point?.t ?? this.host.bars().at(-1)?.t;
    if (point && t !== undefined) this.placeOn(chosen.target, tool, [{ t, price: point.price }]);
  }

  placeHorizontalLineAtPrice(price: number) {
    const tool = toolOf("hline");
    const t = this.host.bars().at(-1)?.t;
    if (tool && t !== undefined) this.placeOn(this.priceBinding().target, tool, [{ t, price }]);
  }

  private keepsDrawing() { return useUiStore.getState().prefs.drawing.keepDrawing || useDrawingSession.getState().pinnedTool !== null; }

  private endDrawingRun() {
    const session = useDrawingSession.getState();
    this.input({ kind: "cancel" });
    this.release();
    this.pressKey = null;
    this.snapState = null;
    session.setTool(this.cellId, null);
    if (useUiStore.getState().prefs.drawing.keepDrawing) useUiStore.getState().setDrawingPrefs({ keepDrawing: false });
    this.focus();
  }

  private contextMenu(e: MouseEvent) {
    if (!this.editable) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const placing = this.state.kind === "placing" || this.state.kind === "drawing";
    if (placing) {
      this.input({ kind: "cancel" });
      this.release();
      this.pressKey = null;
      this.snapState = null;
      if (!this.keepsDrawing()) useDrawingSession.getState().setTool(this.cellId, null);
      this.refresh();
      this.focus();
      return;
    }
    const session = useDrawingSession.getState();
    if (session.tool !== null || session.mode !== null || this.keepsDrawing()) { this.endDrawingRun(); return; }
    this.reset();
    this.focus();
    const hitInfo = this.hitAt(this.local(e));
    const id = !hitInfo || hitInfo.hit.kind === "empty" ? null : hitInfo.hit.id;
    if (id && !this.cell().selected.includes(id)) session.select(this.cellId, [id]);
    session.patchCell(this.cellId, { popup: { x: e.clientX, y: e.clientY, id, fromChart: true } });
  }

  private runHotkey(hotkey: DrawingHotkey) {
    const session = useDrawingSession.getState();
    const ui = useUiStore.getState();
    const prefs = ui.prefs.drawing;
    if (hotkey.kind === "tool") { if (toolOf(hotkey.tool)) session.setTool(this.cellId, hotkey.tool); }
    else if (hotkey.kind === "select") session.setTool(this.cellId, null);
    else if (hotkey.kind === "magnet") ui.setDrawingPrefs({ magnet: !prefs.magnet });
    else if (hotkey.kind === "magnetStrength") ui.setDrawingPrefs({ magnetStrength: prefs.magnetStrength === "weak" ? "strong" : "weak" });
    else if (hotkey.kind === "keepDrawing") ui.setDrawingPrefs({ keepDrawing: !prefs.keepDrawing });
    else if (hotkey.kind === "lockAll") ui.setDrawingPrefs({ lockAll: !prefs.lockAll });
    else if (hotkey.kind === "mode") toggleDrawingMode(hotkey.mode);
    else ui.setDrawingPrefs({ hideAll: !prefs.hideAll });
  }

  private onKey(e: KeyboardEvent) {
    if (e.composedPath().some((target) => target instanceof Element && target.hasAttribute("data-chart-control"))) return;
    if (ownsChartKeyboard(e) || !this.editable || isTypingTarget(e.target) || e.isComposing || this.cell().editor || useSelectionStore.getState().dialog) return;
    if (!this.host.el.parentElement?.contains(document.activeElement)) return;
    const cell = this.cell();
    const session = useDrawingSession.getState();
    const selected = cell.selected;
    const ui = useUiStore.getState();
    const prefs = ui.prefs.drawing;
    const ctrl = e.ctrlKey || e.metaKey;
    const hotkey = matchDrawingHotkey(e, currentActionKeys());
    let handled = true;
    if (hotkey) this.runHotkey(hotkey);
    else if (e.code === "Escape" && (this.state.kind !== "idle" || session.tool !== null || session.mode !== null || this.keepsDrawing() || selected.length > 0 || cell.popup !== null)) this.endDrawingRun();
    else if ((e.code === "Delete" || e.code === "Backspace") && selected.length) this.remove();
    else if (ctrl && e.code === "KeyC" && selected.length) this.copy();
    else if (ctrl && e.code === "KeyV" && session.clip) this.paste();
    else if (ctrl && (e.code === "KeyZ" || e.code === "KeyY")) {
      const redo = e.code === "KeyY" || e.shiftKey;
      if (!undoChartSettings({ kind: "chart", cellId: this.cellId }, redo)) this.sync.undo(this.cellId, redo);
    } else if (!e.altKey && !ctrl && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.code) && selected.length) {
      const grouped = new Map<TargetKey, { binding: TargetBinding; ids: string[] }>();
      for (const drawing of this.selected()) {
        const binding = this.bindingFor(drawing);
        if (!binding) continue;
        let group = grouped.get(binding.target.key);
        if (!group) {
          group = { binding, ids: [] };
          grouped.set(binding.target.key, group);
        }
        group.ids.push(drawing.id);
      }
      for (const { binding, ids } of grouped.values()) {
        const f = this.projection(binding.target);
        const ctx = this.context(binding.target, f).ctx;
        this.edits.nudge(ids, e.code as NudgeKey, { shiftBars: ctx.shiftBars, price: f.axes.price }, prefs.lockAll);
      }
    } else handled = false;
    if (handled) { e.preventDefault(); e.stopImmediatePropagation(); this.refresh(); }
  }
}
