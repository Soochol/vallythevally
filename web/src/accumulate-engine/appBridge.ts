import { create } from "zustand";
import type { AccumulateRunRecord } from "../api/generated/contract/AccumulateRunRecord";
import type { OrderCommand } from "../api/generated/contract/OrderCommand";
import type { SignedAccumulateRule } from "../api/generated/contract/SignedAccumulateRule";
import { fetchQuotes } from "../api/userData";
import type { EnginePort, EngineReply } from "../feed/enginePort";
import { bindDeviceKey, browserDeviceSigner, type DeviceSigner } from "../feed/ticket";
import { signOrder } from "../gateway/signing";
import { fetchRules, runText } from "../public-mode/accumulate";
import { useServerModeStore } from "../public-mode/serverMode";
import { useSelectionStore } from "../stores/selection";
import {
  isWorkerSnapshot,
  parseAccumulateWorkerEvent,
  type AccumulateCalendarSync,
  type AccumulateMarketContext,
  type AccumulateWorkerSnapshot,
} from "./protocol";

const KST_OFFSET_MS = 9 * 3_600_000;

export interface AccumulateWorkerStoreState {
  readonly snapshot: AccumulateWorkerSnapshot | null;
  readonly detailReasons: Readonly<Record<string, string>>;
  readonly lastRunAtMs: number | null;
  setSnapshot(snapshot: AccumulateWorkerSnapshot | null): void;
  noteRun(record: AccumulateRunRecord, detailReason?: string): void;
  reset(): void;
}

export const useAccumulateWorkerStore = create<AccumulateWorkerStoreState>()((set) => ({
  snapshot: null,
  detailReasons: {},
  lastRunAtMs: null,
  setSnapshot: (snapshot) => set({ snapshot }),
  noteRun: (record, detailReason) =>
    set((state) => ({
      lastRunAtMs: record.atMs,
      detailReasons:
        detailReason === undefined
          ? state.detailReasons
          : { ...state.detailReasons, [`${record.ruleId}|${record.runDate}`]: detailReason },
    })),
  reset: () => set({ snapshot: null, detailReasons: {}, lastRunAtMs: null }),
}));

export interface AccumulateAppBridgeDeps {
  readonly fetchRules?: () => Promise<readonly SignedAccumulateRule[]>;
  readonly fetchMarketContext?: (symbol: string, needOrderBook: boolean) => Promise<AccumulateMarketContext>;
  readonly signer?: DeviceSigner;
  readonly bindDeviceKey?: (signer: DeviceSigner) => Promise<void>;
  readonly readMarketClosedToday?: () => boolean | null;
  readonly now?: () => number;
  readonly showToast?: (message: string) => void;
  readonly onRunRecorded?: (record: AccumulateRunRecord) => void;
}

export type AccumulatePortChannel = Pick<EnginePort, "request" | "subscribe">;

function kstTodayYyyymmdd(nowMs: number): string {
  const kst = new Date(nowMs + KST_OFFSET_MS);
  return `${kst.getUTCFullYear()}${String(kst.getUTCMonth() + 1).padStart(2, "0")}${String(kst.getUTCDate()).padStart(2, "0")}`;
}

async function defaultFetchMarketContext(symbol: string): Promise<AccumulateMarketContext> {
  try {
    const quotes = await fetchQuotes([symbol], "krx");
    const found = quotes.find((item) => item.symbol === symbol);
    const currentWon = found && found.price > 0 ? found.price : null;
    return { currentWon, bestAskWon: null, halted: false, viActive: false };
  } catch {
    return { currentWon: null, bestAskWon: null, halted: false, viActive: false };
  }
}

export class AccumulateAppBridge {
  private readonly loadRules: () => Promise<readonly SignedAccumulateRule[]>;
  private readonly loadMarketContext: (symbol: string, needOrderBook: boolean) => Promise<AccumulateMarketContext>;
  private readonly signer: DeviceSigner;
  private readonly bindKey: (signer: DeviceSigner) => Promise<void>;
  private readonly readClosedToday: () => boolean | null;
  private readonly now: () => number;
  private readonly toast: (message: string) => void;
  private readonly runListeners = new Set<(record: AccumulateRunRecord) => void>();
  private unsubPort: (() => void) | null = null;
  private unsubServerMode: (() => void) | null = null;
  private engineReady = false;
  private stopped = false;

  constructor(
    private readonly port: AccumulatePortChannel,
    deps: AccumulateAppBridgeDeps = {},
  ) {
    this.loadRules = deps.fetchRules ?? (async () => (await fetchRules()).map((item) => item.signed));
    this.loadMarketContext = deps.fetchMarketContext ?? defaultFetchMarketContext;
    this.signer = deps.signer ?? browserDeviceSigner();
    this.bindKey = deps.bindDeviceKey ?? ((signer) => bindDeviceKey(signer, fetch, Date.now));
    this.readClosedToday = deps.readMarketClosedToday ?? (() => useServerModeStore.getState().marketClosedToday);
    this.now = deps.now ?? Date.now;
    this.toast = deps.showToast ?? ((message) => useSelectionStore.getState().showToast(message));
    if (deps.onRunRecorded) this.runListeners.add(deps.onRunRecorded);
  }

  start(): void {
    if (this.unsubPort !== null || this.stopped) return;
    this.unsubPort = this.port.subscribe({
      state: (state) => {
        const wasReady = this.engineReady;
        this.engineReady = state === "ready";
        if (this.engineReady && !wasReady) {
          this.syncCalendar();
          void this.refreshRules();
        } else if (!this.engineReady) {
          useAccumulateWorkerStore.getState().setSnapshot(null);
        }
      },
      reply: (reply) => this.handleReply(reply),
    });
    this.unsubServerMode = useServerModeStore.subscribe(() => {
      if (this.engineReady) this.syncCalendar();
    });
  }

  stop(): void {
    this.stopped = true;
    this.unsubPort?.();
    this.unsubPort = null;
    this.unsubServerMode?.();
    this.unsubServerMode = null;
    this.runListeners.clear();
    useAccumulateWorkerStore.getState().reset();
  }

  onRunRecorded(listener: (record: AccumulateRunRecord) => void): () => void {
    this.runListeners.add(listener);
    return () => this.runListeners.delete(listener);
  }

  async refreshRules(): Promise<void> {
    if (this.stopped || !this.engineReady) return;
    try {
      const rules = await this.loadRules();
      if (this.stopped || !this.engineReady) return;
      this.send("sync_rules", { rules });
    } catch {
      return;
    }
  }

  syncCalendar(): void {
    if (this.stopped || !this.engineReady) return;
    const closed = this.readClosedToday();
    const today = kstTodayYyyymmdd(this.now());
    const payload: AccumulateCalendarSync =
      closed === true ? { closedDays: [today], openOverrides: [] } : closed === false ? { closedDays: [], openOverrides: [today] } : { closedDays: [], openOverrides: [] };
    this.send("sync_calendar", payload);
  }

  setPaused(paused: boolean): void {
    this.send("set_settings", { paused });
  }

  setDailyLimit(dailyLimitWon: number): void {
    this.send("set_settings", { dailyLimitWon });
  }

  triggerTick(): void {
    this.send("tick");
  }

  private send(action: string, payload?: unknown): void {
    this.port.request(payload === undefined ? { type: "accumulate", action } : { type: "accumulate", action, payload });
  }

  private handleReply(reply: EngineReply): void {
    if (reply.type === "accumulate_result" && isWorkerSnapshot(reply.payload)) {
      useAccumulateWorkerStore.getState().setSnapshot(reply.payload);
      return;
    }
    if (reply.type !== "accumulate_event") return;
    const event = parseAccumulateWorkerEvent(reply.event);
    if (event === null) return;
    switch (event.kind) {
      case "snapshot":
        useAccumulateWorkerStore.getState().setSnapshot(event.snapshot);
        return;
      case "market_context_request":
        void this.answerMarketContext(event.requestId, event.symbol, event.needOrderBook);
        return;
      case "sign_order_request":
        void this.answerOrderSignature(event.requestId, event.command, event.idempotencyKey, event.signedAtMs);
        return;
      case "run_recorded":
        useAccumulateWorkerStore.getState().noteRun(event.record, event.detailReason);
        this.toast(`모으기 ${event.record.ruleId} · ${runText(event.record.reply)}`);
        for (const listener of [...this.runListeners]) listener(event.record);
        return;
      case "settlement":
        if (event.outcome === "filled") {
          this.toast(`모으기 체결 완료 · ${event.filledQuantity}주 (${event.filledAmountWon.toLocaleString("ko-KR")}원)`);
        } else if (event.outcome === "unfilled") {
          this.toast("모으기 장 마감 미체결");
        }
        return;
    }
  }

  private async answerMarketContext(requestId: number, symbol: string, needOrderBook: boolean): Promise<void> {
    const context = await this.loadMarketContext(symbol, needOrderBook).catch(() => null);
    if (!this.stopped) this.send("market_context_reply", { requestId, context });
  }

  private async answerOrderSignature(requestId: number, command: OrderCommand, idempotencyKey: string, signedAtMs: number): Promise<void> {
    try {
      await this.bindKey(this.signer).catch(() => undefined);
      const order = await signOrder(this.signer, command, idempotencyKey, signedAtMs);
      if (!this.stopped) this.send("sign_order_reply", { requestId, order });
    } catch {
      if (!this.stopped) this.send("sign_order_reply", { requestId, order: null });
    }
  }
}

let installed: AccumulateAppBridge | null = null;

export function installAccumulateBridge(bridge: AccumulateAppBridge | null): void {
  installed = bridge;
}

export const installedAccumulateBridge = (): AccumulateAppBridge | null => installed;

export function attachDesktopAccumulateBridge(port: AccumulatePortChannel, deps?: AccumulateAppBridgeDeps): () => void {
  const bridge = new AccumulateAppBridge(port, deps);
  installAccumulateBridge(bridge);
  bridge.start();
  return () => {
    if (installed === bridge) installAccumulateBridge(null);
    bridge.stop();
  };
}
