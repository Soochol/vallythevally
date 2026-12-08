/// <reference lib="dom" />
import type { AccumulateRunRecord } from "../api/generated/contract/AccumulateRunRecord";
import type { SignedAccumulateRule } from "../api/generated/contract/SignedAccumulateRule";
import type { SignedOrder } from "../api/generated/contract/SignedOrder";
import type { EngineReply, EngineSink, EngineState } from "../feed/enginePort";
import type { AccumulateHost } from "../vault/engine/accumulateHook";
import type { EngineKeyListing, EnginePlace } from "../vault/protocol";
import { AccumulateAppBridge, type AccumulatePortChannel } from "./appBridge";
import { AccumulateScheduler } from "./scheduler";

export const KST_2027_01_18_10_00 = Date.parse("2027-01-18T10:00:00+09:00");
export const KST_2027_01_18_15_20 = Date.parse("2027-01-18T15:20:00+09:00");
export const KST_2027_01_18_15_45 = Date.parse("2027-01-18T15:45:00+09:00");

export const SAMPLE_RULE: SignedAccumulateRule = {
  rule: {
    id: "rule-0001",
    target: { broker: "kiwoom", brokerAccount: "1234567890" },
    symbol: "005930",
    basis: { kind: "amount", won: 150_000 },
    cycle: { kind: "daily" },
    atMinute: 9 * 60 + 30,
    orderKind: "limit_current",
    priceCapWon: 80_000,
    expiresAtMs: Date.parse("2027-03-01T00:00:00+09:00"),
  },
  deviceKey: "A".repeat(43),
  signedAtMs: Date.parse("2027-01-17T10:00:00+09:00"),
  signature: "A".repeat(86),
};

export const KEY_ID = "K".repeat(43);

export function makeConnectedRig(options: {
  nowMs?: number;
  place?: EnginePlace;
  owned?: boolean;
  ownershipPending?: boolean;
  orderSwitchReady?: boolean;
  switchOn?: boolean;
  broker?: "kiwoom" | "kis";
  keyAccountNo?: string;
  accountOfBox?: { value: string | null };
  accountPendingBox?: { value: boolean };
  buyingPowerWon?: number;
  buyingPowerOutcome?: () => Promise<import("../api/generated/contract/GatewayOutcome").GatewayOutcome>;
  claimStatus?: number;
  runsStatus?: () => number;
  currentWon?: number | null;
  halted?: boolean;
  viActive?: boolean;
  rules?: readonly SignedAccumulateRule[];
  closedDays?: readonly string[];
  persistedBox?: { value: unknown };
  placeOrder?: (order: SignedOrder) => Promise<import("../vault/engine/accumulateHook").AccumulateOrderOutcome>;
  fillsQuery?: () => Promise<import("../api/generated/contract/GatewayOutcome").GatewayOutcome>;
  signFails?: () => boolean;
  loadFails?: () => boolean;
  recordFails?: () => number | "network" | null;
  claimFails?: () => boolean;
  marketFails?: () => boolean;
  extraKeys?: readonly EngineKeyListing[];
}) {
  let currentNow = options.nowMs ?? KST_2027_01_18_10_00;
  let place: EnginePlace = options.place ?? "app";
  let owned = options.owned ?? true;
  let ownershipPending = options.ownershipPending ?? false;
  let orderSwitchReady = options.orderSwitchReady ?? true;
  let switchOn = options.switchOn ?? true;
  const broker = options.broker ?? "kiwoom";
  const keyAccountNo = options.keyAccountNo ?? "1234567890";
  const buyingPowerWon = options.buyingPowerWon ?? 500_000;
  const claimStatus = options.claimStatus ?? 200;
  const persistedBox = options.persistedBox ?? { value: null };
  const fills: { orderNo: string; side: "buy" | "sell"; quantity: number; price: number }[] = [];
  const fetchLog: { url: string; method: string; body: unknown }[] = [];
  const placedOrders: SignedOrder[] = [];
  const toasts: string[] = [];
  const recordedServerRuns: AccumulateRunRecord[] = [];
  const timers = new Map<number, { readonly run: () => void; readonly ms: number }>();
  const bridgeTimers = new Map<number, { readonly run: () => void; readonly ms: number }>();
  let nextTimerId = 1;
  const sinks = new Set<EngineSink>();
  let scheduler!: AccumulateScheduler;

  const port: AccumulatePortChannel = {
    request: (message) => {
      if (message.type === "accumulate" && typeof message.action === "string") {
        void scheduler.onMessage(message.action, message.payload).then((payload) => {
          const reply: EngineReply = { type: "accumulate_result", id: 1, payload };
          for (const sink of [...sinks]) sink.reply?.(reply);
        });
      }
      return 1;
    },
    subscribe: (sink) => {
      sinks.add(sink);
      return () => sinks.delete(sink);
    },
  };

  const keys: readonly EngineKeyListing[] = [{ id: KEY_ID, broker, alias: "계좌1", disabled: false }, ...(options.extraKeys ?? [])];
  const host: AccumulateHost = {
    auditOrigin: "https://tikk.test",
    place: () => place,
    now: () => currentNow,
    setTimer: (run, ms) => {
      const id = nextTimerId++;
      timers.set(id, { run, ms });
      return id;
    },
    clearTimer: (handle) => {
      timers.delete(handle as number);
    },
    keys: () => keys,
    accountOf: (id) => (id === KEY_ID ? (options.accountOfBox ? options.accountOfBox.value : keyAccountNo) : null),
    isKeyOwned: (id) => id === KEY_ID && owned,
    isKeyOwnershipPending: (id) => id === KEY_ID && ownershipPending,
    isKeyAccountPending: (id) => (options.accountPendingBox ? options.accountPendingBox.value : broker === "kiwoom" && (id !== KEY_ID || owned)),
    isOrderSwitchReady: () => orderSwitchReady,
    orderSwitchOn: () => switchOn,
    query: async (_target, query) => {
      if (query.type === "buying_power") {
        if (options.buyingPowerOutcome) return options.buyingPowerOutcome();
        return {
          status: "ok",
          reply: {
            type: "buying_power",
            power: { cashWon: buyingPowerWon, cashQuantity: Math.floor(buyingPowerWon / query.price), depositWon: buyingPowerWon, unpaidWon: 0 },
          },
        };
      }
      if (query.type === "fills") {
        if (options.fillsQuery) return options.fillsQuery();
        return {
          status: "ok",
          reply: {
            type: "fills",
            items: fills.map((fill) => ({ orderNo: fill.orderNo, symbol: "005930", side: fill.side, quantity: fill.quantity, price: fill.price, filledAtMs: currentNow, venue: "krx" as const })),
          },
        };
      }
      return { status: "err", error: { code: "unsupported", manualActionRequired: false } };
    },
    placeOrder: async (order) => {
      placedOrders.push(order);
      if (options.placeOrder) return options.placeOrder(order);
      return { key: order.idempotencyKey, outcome: { status: "ok", reply: { type: "order_accepted", orderNo: "0000777", duplicate: false } } };
    },
    broadcast: (event) => {
      for (const sink of [...sinks]) sink.reply?.({ type: "accumulate_event", event });
    },
    loadState: async () => {
      if (options.loadFails?.()) throw new Error("state unavailable");
      return persistedBox.value === null ? null : structuredClone(persistedBox.value);
    },
    saveState: async (state) => {
      persistedBox.value = structuredClone(state);
    },
  };

  const fakeFetch: typeof fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    fetchLog.push({ url, method, body });
    if (url.endsWith("/v1/accumulate/runs") && method === "GET") {
      const status = options.runsStatus?.() ?? 200;
      if (status !== 200) return new Response("{}", { status });
      return new Response(JSON.stringify(recordedServerRuns), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.endsWith("/v1/accumulate/claims") && method === "POST") {
      if (options.claimFails?.()) throw new TypeError("network");
      if (claimStatus !== 200) {
        return new Response(JSON.stringify({ code: "already_claimed", message: "이미 선점됨" }), { status: claimStatus, headers: { "Content-Type": "application/json" } });
      }
      return new Response(
        JSON.stringify({ ruleId: body.ruleId, runDate: body.runDate, plan: body.plan, idempotencyKey: `acc-${body.ruleId}-${body.runDate}` }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/v1/accumulate/runs") && method === "POST") {
      const failure = options.recordFails?.() ?? null;
      if (failure === "network") throw new TypeError("network");
      if (failure !== null) return new Response("{}", { status: failure });
      const record: AccumulateRunRecord = { ruleId: body.ruleId, runDate: body.runDate, atMs: currentNow, reply: body.reply };
      recordedServerRuns.push(record);
      return new Response(JSON.stringify(record), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;

  scheduler = new AccumulateScheduler(host, { fetch: fakeFetch });
  const bridge = new AccumulateAppBridge(port, {
    fetchRules: async () => options.rules ?? [SAMPLE_RULE],
    fetchMarketContext: async () => {
      if (options.marketFails?.()) throw new Error("quote unavailable");
      return {
        currentWon: options.currentWon === undefined ? 71_000 : options.currentWon,
        bestAskWon: 71_100,
        halted: options.halted ?? false,
        viActive: options.viActive ?? false,
      };
    },
    signer: {
      publicKey: async () => new Uint8Array(65).fill(0),
      sign: async () => {
        if (options.signFails?.()) throw new Error("sign unavailable");
        return new Uint8Array(64).fill(0);
      },
    },
    bindDeviceKey: async () => undefined,
    readMarketClosedToday: () => false,
    readCalendar: () => ({ closedDays: options.closedDays ?? [], openOverrides: [] }),
    setTimer: (run, ms) => {
      const id = nextTimerId++;
      bridgeTimers.set(id, { run, ms });
      return id;
    },
    clearTimer: (handle) => {
      bridgeTimers.delete(handle as number);
    },
    now: () => currentNow,
    showToast: (message) => toasts.push(message),
  });

  const emitState = (state: EngineState) => {
    for (const sink of [...sinks]) sink.state?.(state);
  };

  return {
    scheduler,
    bridge,
    fetchLog,
    placedOrders,
    recordedServerRuns,
    toasts,
    fills,
    timers,
    bridgeTimers,
    emitState,
    setNow: (ms: number) => {
      currentNow = ms;
    },
    setPlace: (next: EnginePlace) => {
      place = next;
      scheduler.onPlaceChanged(next);
    },
    setOwned: (next: boolean) => {
      owned = next;
      ownershipPending = false;
      scheduler.onKeyOwnerChanged();
    },
    setSwitch: (next: boolean) => {
      switchOn = next;
      orderSwitchReady = true;
    },
  };
}

export async function flush(): Promise<void> {
  for (let i = 0; i < 40; i += 1) await Promise.resolve();
}
