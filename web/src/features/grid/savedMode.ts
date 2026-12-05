import { type IPriceLine, type ISeriesApi, LineStyle, type SeriesType, type Time } from "lightweight-charts";
import type { BarsPage } from "../../api/generated/BarsPage";
import type { Bar } from "../../api/generated/Bar";
import type { MarketOrigin } from "../../api/generated/contract/MarketOrigin";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { FetchPage } from "../../chart/barFeed";
import { useOutageStore } from "../status/outageStore";
import { serverSecondsNow } from "../status/upstreamOutage";
import { type ChartSource, originOf, probeDelaySeconds, type SavedInfo, savedInfoOf, signalDelaySeconds, stalestOrigin, withoutCurrent } from "./savedSource";

export const CLOSE_LINE_TITLE = "종가";
export const EDGE_LABEL = "이전은 복구 뒤";

export interface SavedModeHost {
  container: HTMLElement;
  series(): ISeriesApi<SeriesType, Time>;
  bars(): readonly Bar[];
  coordinateOf(t: UnixSeconds): number | null;
  axisHeight(): number;
  lineColor(): string;
  probe(signal: AbortSignal): Promise<BarsPage>;
  replace(): void;
  onSource(source: ChartSource | null): void;
}

export interface SavedModeClock {
  setTimer(run: () => void, ms: number): ReturnType<typeof setTimeout>;
  clearTimer(handle: ReturnType<typeof setTimeout>): void;
  random(): number;
  now(): UnixSeconds;
  hidden(): boolean;
}

export const BROWSER_CLOCK: SavedModeClock = {
  setTimer: (run, ms) => setTimeout(run, ms),
  clearTimer: (handle) => clearTimeout(handle),
  random: () => Math.random(),
  now: () => serverSecondsNow(),
  hidden: () => typeof document !== "undefined" && document.visibilityState === "hidden",
};

export class SavedMode {
  private origins = new Set<MarketOrigin>();
  private info: SavedInfo | null = null;
  private published: ChartSource | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private attempt = 0;
  private nextCheckAt: UnixSeconds | null = null;
  private probing: AbortController | null = null;
  private replacing = false;
  private line: { series: ISeriesApi<SeriesType, Time>; handle: IPriceLine } | null = null;
  private edge: { root: HTMLDivElement; label: HTMLSpanElement } | null = null;
  private readonly unsubscribe: () => void;

  constructor(private readonly host: SavedModeHost, private readonly clock: SavedModeClock = BROWSER_CLOCK) {
    this.unsubscribe = useOutageStore.subscribe((state, previous) => {
      if (state.recoveries !== previous.recoveries) this.recoverySignal();
    });
  }

  get active(): boolean {
    return stalestOrigin(this.origins) === "saved";
  }

  private get degraded(): boolean {
    return stalestOrigin(this.origins) !== "kiwoom";
  }

  observe(base: FetchPage): FetchPage {
    return async (query, signal) => {
      const page = await base(query, signal);
      if (!signal.aborted) this.note(query.before === undefined, page);
      return originOf(page) === "saved" ? withoutCurrent(page) : page;
    };
  }

  reset(): void {
    this.origins.clear();
    this.info = null;
    this.replacing = false;
    this.attempt = 0;
    this.settle();
  }

  consumeReplace(): boolean {
    const replacing = this.replacing;
    this.replacing = false;
    if (replacing) this.ensureProbe();
    return replacing;
  }

  replaceFailed(): boolean {
    if (!this.replacing) return false;
    this.replacing = false;
    this.ensureProbe();
    return true;
  }

  sync(): void {
    this.syncCloseLine();
    this.layout();
  }

  layout(): void {
    const edge = this.edge;
    if (edge === null) return;
    const bars = this.host.bars();
    const from = this.info?.coverageFrom ?? bars[0]?.t ?? null;
    const x = this.active && from !== null ? this.host.coordinateOf(from) : null;
    if (x === null || x < 0 || x > this.host.container.clientWidth) {
      edge.root.hidden = true;
      return;
    }
    edge.root.hidden = false;
    edge.root.style.left = `${x}px`;
    edge.root.style.bottom = `${this.host.axisHeight()}px`;
    const roomLeft = x > 150;
    edge.label.style.left = roomLeft ? "auto" : "6px";
    edge.label.style.right = roomLeft ? "6px" : "auto";
  }

  dispose(): void {
    this.unsubscribe();
    this.cancelTimer();
    this.probing?.abort();
    this.probing = null;
    this.removeCloseLine();
    this.removeEdge();
    delete this.host.container.dataset.origin;
  }

  private note(latest: boolean, page: BarsPage): void {
    const origin = originOf(page);
    if (latest) {
      this.origins = new Set([origin]);
      this.info = origin === "saved" ? savedInfoOf(page) : null;
    } else {
      this.origins.add(origin);
      if (origin === "saved" && this.info === null) this.info = savedInfoOf(page);
    }
    this.settle();
  }

  private settle(): void {
    if (this.degraded) {
      if (!this.replacing) this.ensureProbe();
    } else {
      this.cancelTimer();
      this.probing?.abort();
      this.probing = null;
      this.attempt = 0;
      this.nextCheckAt = null;
    }
    this.syncCloseLine();
    this.syncEdge();
    this.publish();
  }

  private publish(): void {
    const origin = stalestOrigin(this.origins);
    const next: ChartSource | null = origin === "kiwoom" ? null : { origin, saved: origin === "saved" ? this.info : null, nextCheckAt: this.nextCheckAt };
    const same = this.published === next || (this.published !== null && next !== null && this.published.origin === next.origin && this.published.saved === next.saved && this.published.nextCheckAt === next.nextCheckAt);
    if (same) return;
    this.published = next;
    if (next === null) delete this.host.container.dataset.origin;
    else this.host.container.dataset.origin = next.origin;
    this.host.onSource(next);
  }

  private ensureProbe(): void {
    if (this.timer !== null || this.probing !== null || !this.degraded) return;
    this.schedule(probeDelaySeconds(this.attempt++, () => this.clock.random()));
  }

  private schedule(delaySeconds: number): void {
    this.cancelTimer();
    this.nextCheckAt = this.clock.now() + delaySeconds;
    this.timer = this.clock.setTimer(() => this.probe(), delaySeconds * 1000);
    this.publish();
  }

  private recoverySignal(): void {
    if (!this.degraded || this.replacing || this.probing !== null) return;
    const delay = signalDelaySeconds(() => this.clock.random());
    if (this.timer !== null && this.nextCheckAt !== null && this.nextCheckAt - this.clock.now() <= delay) return;
    this.schedule(delay);
  }

  private probe(): void {
    this.timer = null;
    if (!this.degraded) return;
    if (this.clock.hidden()) {
      this.schedule(probeDelaySeconds(this.attempt, () => this.clock.random()));
      return;
    }
    const controller = new AbortController();
    this.probing = controller;
    this.host.probe(controller.signal).then(
      (page) => {
        if (this.probing !== controller) return;
        this.probing = null;
        if (originOf(page) !== "kiwoom") {
          this.ensureProbe();
          return;
        }
        this.attempt = 0;
        this.replacing = true;
        this.host.replace();
      },
      () => {
        if (this.probing !== controller) return;
        this.probing = null;
        this.ensureProbe();
      },
    );
  }

  private cancelTimer(): void {
    if (this.timer === null) return;
    this.clock.clearTimer(this.timer);
    this.timer = null;
  }

  private syncCloseLine(): void {
    const last = this.host.bars().at(-1);
    if (!this.active || last === undefined) {
      this.removeCloseLine();
      return;
    }
    const series = this.host.series();
    if (this.line !== null && this.line.series !== series) this.line = null;
    if (this.line === null) {
      const handle = series.createPriceLine({ price: last.c, color: this.host.lineColor(), lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: CLOSE_LINE_TITLE });
      this.line = { series, handle };
      return;
    }
    this.line.handle.applyOptions({ price: last.c, color: this.host.lineColor() });
  }

  private removeCloseLine(): void {
    const line = this.line;
    this.line = null;
    if (line === null) return;
    try {
      line.series.removePriceLine(line.handle);
    } catch {
      return;
    }
  }

  private syncEdge(): void {
    if (!this.active) {
      this.removeEdge();
      return;
    }
    if (this.edge === null) {
      const root = document.createElement("div");
      root.setAttribute("data-testid", "saved-edge");
      root.style.cssText = `position:absolute;top:0;width:0;pointer-events:none;z-index:6;border-left:1px dashed ${this.host.lineColor()}`;
      const label = document.createElement("span");
      label.textContent = EDGE_LABEL;
      label.style.cssText = "position:absolute;top:36%;white-space:nowrap;padding:2px 6px;border-radius:4px;font-size:11px;background:var(--surface);color:var(--text-2);border:1px solid var(--line)";
      root.append(label);
      this.host.container.append(root);
      this.edge = { root, label };
    }
    this.layout();
  }

  private removeEdge(): void {
    this.edge?.root.remove();
    this.edge = null;
  }
}
