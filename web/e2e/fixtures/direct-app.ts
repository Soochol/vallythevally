import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import type { BrowserContext, Page, Route } from "@playwright/test";
import type { Broker } from "../../src/api/generated/contract/Broker";
import type { OrderAuditOrigin } from "../../src/api/generated/contract/OrderAuditOrigin";
import type { OrderCommand } from "../../src/api/generated/contract/OrderCommand";
import type { LayoutWindow } from "../../src/api/generated/LayoutWindow";
import { answerLedgerHttp, FakeLedgerServer, type FakeHttpPath } from "../../src/vault/engine/orderAuditFake";
import { DEFAULT_LAYOUT_ID, test as base, type Scenario } from "../harness";
import type { PublicSession } from "./public-mode-data";
import { FakeFeedHub, showFeedHubMeta } from "./feed-hub";
import { localTlsCredentials } from "./local-tls";
import { SyntheticKiwoom, type SyntheticSocket } from "./kiwoom-direct/synthetic";
import { SyntheticGateway, VAULT_ORIGIN } from "./vault";
import { BROKER_BROWSER_ARGS, mountVault, ownerOf, saveVaultKey } from "./vault-engine";

export { BROKER_BROWSER_ARGS };

export const APP_ORIGIN = new URL(process.env.VALLY_E2E_BASE_URL ?? `http://127.0.0.1:${process.env.VALLY_E2E_PORT ?? "4173"}`).origin;
export const CODE = "005930";
export const ACCOUNT_NUMBER = "5000000100";
export const OTHER = "000660";
export const CHART_SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
export const PUBLIC_SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };

export interface OwnerCall {
  readonly path: "claim" | "beat" | "release";
  readonly body: Record<string, unknown>;
}

export interface OwnerAnswer {
  readonly status: number;
  readonly body?: unknown;
}

export class KeyOwnerDesk {
  readonly calls: OwnerCall[] = [];
  orderVersion: () => number = () => 0;
  answers: Record<OwnerCall["path"], OwnerAnswer> = {
    claim: { status: 200, body: { state: "owned", beatEveryMs: 30_000, staleAfterMs: 90_000 } },
    beat: { status: 200 },
    release: { status: 204 },
  };

  static async install(context: BrowserContext): Promise<KeyOwnerDesk> {
    const desk = new KeyOwnerDesk();
    await context.route(`${APP_ORIGIN}/v1/key-owners/*`, (route) => desk.serve(route));
    return desk;
  }

  of(path: OwnerCall["path"]): OwnerCall[] {
    return this.calls.filter((call) => call.path === path);
  }

  private async serve(route: Route): Promise<void> {
    const path = new URL(route.request().url()).pathname.split("/").pop() as OwnerCall["path"];
    this.calls.push({ path, body: (route.request().postDataJSON() ?? {}) as Record<string, unknown> });
    const answer = path === "beat" && this.answers.beat.status === 200 && this.answers.beat.body === undefined ? { status: 200, body: { orderVersion: this.orderVersion() } } : this.answers[path];
    if (answer.body === undefined) return route.fulfill({ status: answer.status });
    return route.fulfill({ status: answer.status, contentType: "application/json", body: JSON.stringify(answer.body) });
  }
}

export type AuditPath = FakeHttpPath;

export interface AuditCall {
  readonly path: AuditPath;
  readonly method: string;
  readonly body: unknown;
  readonly origin?: string;
  readonly query: string;
}

export interface HeldAuditCall {
  readonly received: Promise<void>;
  release(answer?: OwnerAnswer): void;
}

interface PendingAuditHold {
  resolveReceived(): void;
  readonly replyPromise: Promise<OwnerAnswer>;
  resolveReply(answer: OwnerAnswer): void;
}

export class OrderAuditDesk {
  readonly calls: AuditCall[] = [];
  readonly sequence: string[] = [];
  overrides: Partial<Record<AuditPath, OwnerAnswer>> = {};
  clockOffsetMs = 0;
  private readonly heldIntents: PendingAuditHold[] = [];
  private readonly ledger = new FakeLedgerServer();
  private server: Server | null = null;
  private port = 0;

  static async install(context: BrowserContext, allowedOrigin = VAULT_ORIGIN): Promise<OrderAuditDesk> {
    const desk = new OrderAuditDesk();
    await desk.startServer(allowedOrigin);
    await context.route(`${APP_ORIGIN}/v1/orders/*`, (route) => desk.serve(route));
    return desk;
  }

  get url(): string {
    return `https://127.0.0.1:${this.port}`;
  }

  get rows(): FakeLedgerServer["rows"] {
    return this.ledger.rows;
  }

  get version(): number {
    return this.ledger.version;
  }

  of(path: AuditPath): AuditCall[] {
    return this.calls.filter((call) => call.path === path);
  }

  open(key: string, command: OrderCommand, origin: OrderAuditOrigin = "web", atMs = this.nowMs(), sendStarted = origin === "gateway"): void {
    this.ledger.nowMs = atMs;
    this.ledger.open(key, command, origin);
    const row = this.ledger.rows.get(key);
    if (row !== undefined && sendStarted) row.sendStartedAtMs = atMs;
  }

  private nowMs(): number {
    return Date.now() + this.clockOffsetMs;
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (server) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
  }

  holdIntent(): HeldAuditCall {
    let resolveReceived!: () => void;
    let resolveReply!: (answer: OwnerAnswer) => void;
    const received = new Promise<void>((resolve) => {
      resolveReceived = resolve;
    });
    const replyPromise = new Promise<OwnerAnswer>((resolve) => {
      resolveReply = resolve;
    });
    this.heldIntents.push({ resolveReceived, replyPromise, resolveReply });
    return {
      received,
      release(answer = { status: 503, body: {} }) {
        resolveReply(answer);
      },
    };
  }

  private record(path: AuditPath, method: string, query: URLSearchParams, body: unknown, origin: string | undefined): Promise<OwnerAnswer> {
    const single = path === "intents" ? "intent" : path === "results" ? "result" : null;
    const recorded = single === null ? path : single;
    for (const item of single === null ? [body] : (body as readonly unknown[])) {
      this.calls.push({ path: recorded, method, body: item, origin, query: query.toString() });
      this.sequence.push(recorded);
    }
    if (recorded === "intent") {
      const held = this.heldIntents.shift();
      if (held) {
        held.resolveReceived();
        return held.replyPromise;
      }
    }
    const override = this.overrides[recorded];
    if (override !== undefined) return Promise.resolve(override);
    this.ledger.nowMs = this.nowMs();
    return answerLedgerHttp(this.ledger, path, query, body);
  }

  private async startServer(allowedOrigin: string): Promise<void> {
    const server = createServer(localTlsCredentials(), (request, response) => {
      void this.serveHttp(request, response, allowedOrigin);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    this.server = server;
    this.port = (server.address() as AddressInfo).port;
  }

  private async serveHttp(request: IncomingMessage, response: ServerResponse, allowedOrigin: string): Promise<void> {
    const cors: Record<string, string> = {
      "access-control-allow-origin": allowedOrigin,
      "access-control-allow-credentials": "true",
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "content-type",
      vary: "Origin",
    };
    if (request.method === "OPTIONS") {
      response.writeHead(204, cors);
      response.end();
      return;
    }
    const url = new URL(request.url ?? "/", this.url);
    const kind = url.pathname.split("/").pop() as AuditPath;
    if (!AUDIT_PATHS.has(kind)) {
      response.writeHead(404, cors);
      response.end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    const answer = await this.record(kind, request.method ?? "GET", url.searchParams, raw === "" ? null : JSON.parse(raw), request.headers.origin);
    if (answer.body === undefined) {
      response.writeHead(answer.status, cors);
      response.end();
      return;
    }
    response.writeHead(answer.status, { ...cors, "content-type": "application/json" });
    response.end(JSON.stringify(answer.body));
  }

  private async serve(route: Route): Promise<void> {
    const request = route.request();
    const url = new URL(request.url());
    const kind = url.pathname.split("/").pop() as AuditPath;
    if (!AUDIT_PATHS.has(kind)) return route.fulfill({ status: 404 });
    const answer = await this.record(kind, request.method(), url.searchParams, request.postData() === null ? null : request.postDataJSON(), request.headers().origin);
    if (answer.body === undefined) return route.fulfill({ status: answer.status });
    return route.fulfill({ status: answer.status, contentType: "application/json", body: JSON.stringify(answer.body) });
  }
}

const AUDIT_PATHS: ReadonlySet<string> = new Set<AuditPath>(["intent", "result", "intents", "results", "ledger", "send-started", "diagnostic"]);

export async function showDirectMeta(context: BrowserContext, gateway?: SyntheticGateway): Promise<void> {
  if (gateway) gateway.direct = true;
  await context.addInitScript((vaultOrigin) => {
    window.addEventListener("message", (event) => {
      if (event.origin === vaultOrigin && event.data && typeof event.data === "object" && (event.data as { type?: string }).type === "engine_port" && event.ports[0]) {
        (window as unknown as { __e2eEnginePort?: MessagePort }).__e2eEnginePort = event.ports[0];
      }
    });
    const add = () => {
      if (!document.head) return false;
      if (document.querySelector('meta[name="tikk-direct"]')) return true;
      const meta = document.createElement("meta");
      meta.name = "tikk-direct";
      meta.content = "on";
      document.head.append(meta);
      return true;
    };
    if (!add()) {
      const observer = new MutationObserver(() => {
        if (add()) observer.disconnect();
      });
      observer.observe(document, { childList: true, subtree: true });
    }
  }, VAULT_ORIGIN);
}

export async function routeHubTickets(context: BrowserContext, hub: FakeFeedHub): Promise<void> {
  await context.route(/\/v1\/tickets$/, async (route) => {
    const body = route.request().postDataJSON() as { audience?: string };
    if (body.audience !== "rt") return route.fallback();
    const ticket = `rt-ticket-${hub.issued.length + 1}`;
    hub.issued.push(ticket);
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ticket, audience: "rt", expiresAt: Math.floor(Date.now() / 1000) + 60, cell: null }) });
  });
}

export interface VaultSeedKey {
  readonly broker?: Broker;
  readonly label: string;
  readonly appKey: string;
  readonly appSecret: string;
  readonly htsId?: string;
  readonly accountNo?: string;
}

const APP_SEED_URL = `${APP_ORIGIN}/__e2e_seed__`;
const VAULT_SEED_URL = `${VAULT_ORIGIN}/__e2e_seed_vault__`;
const APP_SEED_HTML = `<!doctype html><html><head></head><body><iframe src="${VAULT_SEED_URL}"></iframe></body></html>`;
const VAULT_SEED_HTML = "<!doctype html><html><head></head><body></body></html>";

export async function seedVaultKeys(target: Page | BrowserContext, keys: readonly VaultSeedKey[]): Promise<void> {
  if (keys.length === 0) return;
  const reusePage = "goto" in target && (target.url() === "about:blank" || target.url() === APP_SEED_URL);
  const page = reusePage ? target : await ("context" in target ? target.context() : target).newPage();
  const appRoute = (route: Route) => route.fulfill({ status: 200, contentType: "text/html", body: APP_SEED_HTML });
  const vaultRoute = (route: Route) => route.fulfill({ status: 200, contentType: "text/html", body: VAULT_SEED_HTML });
  await page.route(APP_SEED_URL, appRoute);
  await page.route(VAULT_SEED_URL, vaultRoute);
  try {
    await page.goto(APP_SEED_URL);
    const frame = page.frames().find((entry) => entry.url() === VAULT_SEED_URL);
    if (!frame) throw new Error("vault seed frame did not load");
    await frame.evaluate(
      async ({ entries }) => {
        const req = <T>(r: IDBRequest<T>) =>
          new Promise<T>((resolve, reject) => {
            r.onsuccess = () => resolve(r.result);
            r.onerror = () => reject(r.error);
          });
        const opening = indexedDB.open("tikk-vault", 1);
        opening.onupgradeneeded = () => {
          if (!opening.result.objectStoreNames.contains("vault")) {
            opening.result.createObjectStore("vault");
          }
        };
        const db = await req(opening);
        try {
          let wrap = (await req(db.transaction("vault", "readonly").objectStore("vault").get("wrap"))) as CryptoKey | undefined;
          if (!wrap) {
            wrap = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
            await req(db.transaction("vault", "readwrite").objectStore("vault").put(wrap, "wrap"));
          }
          let existing: { broker: string; label: string; appKey: string; appSecret: string; htsId?: string; accountNo?: string }[] = [];
          const sealed = (await req(db.transaction("vault", "readonly").objectStore("vault").get("keys"))) as
            | { iv: Uint8Array; data: Uint8Array }
            | undefined;
          if (sealed) {
            const plain = new Uint8Array(
              await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.iv as BufferSource }, wrap, sealed.data as BufferSource),
            );
            existing = JSON.parse(new TextDecoder().decode(plain));
            plain.fill(0);
          }
          const normalized = entries.map((entry) => ({
            broker: entry.broker ?? "kiwoom",
            label: entry.label,
            appKey: entry.appKey,
            appSecret: entry.appSecret,
            ...(entry.htsId ? { htsId: entry.htsId } : {}),
            ...(entry.accountNo ? { accountNo: entry.accountNo } : {}),
          }));
          const replaced = new Set(normalized.map((entry) => `${entry.broker}|${entry.appKey}`));
          const merged = [...existing.filter((stored) => !replaced.has(`${stored.broker}|${stored.appKey}`)), ...normalized];
          const iv = crypto.getRandomValues(new Uint8Array(12));
          const plain = new TextEncoder().encode(JSON.stringify(merged));
          const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, wrap, plain));
          plain.fill(0);
          await req(db.transaction("vault", "readwrite").objectStore("vault").put({ iv, data }, "keys"));
        } finally {
          db.close();
        }
      },
      { entries: keys },
    );
  } finally {
    await page.unroute(VAULT_SEED_URL, vaultRoute);
    await page.unroute(APP_SEED_URL, appRoute);
    if (!reusePage) await page.close();
  }
}

export async function storeVaultKey(page: Page, key: VaultSeedKey): Promise<void> {
  await mountVault(page);
  await saveVaultKey(page, key);
  await page.evaluate(() => document.querySelector('iframe[title="엔진 시험 금고"]')?.remove());
}

export const appFrameCount = (page: Page): Promise<number> => page.locator("iframe[hidden]").count();

export async function postToEngine(page: Page, message: Record<string, unknown>): Promise<void> {
  await page.evaluate((body) => {
    const port = (window as unknown as { __e2eEnginePort?: MessagePort }).__e2eEnginePort;
    if (!port) throw new Error("enginePort not attached");
    port.postMessage(body);
  }, message);
}

export const registeredSymbols = (kiwoom: SyntheticKiwoom): Set<string> => {
  const live = new Set<string>();
  for (const socket of kiwoom.liveSockets()) {
    for (const message of socket.received) {
      if (message.trnm !== "REG" && message.trnm !== "REMOVE") continue;
      for (const entry of (message.data as { type: string[]; item: string[] }[]) ?? []) {
        for (const item of entry.item) {
          if (item === "") continue;
          const symbol = item.replace("_AL", "");
          if (message.trnm === "REG") live.add(symbol);
          else live.delete(symbol);
        }
      }
    }
  }
  return live;
};

export const hubStreams = (hub: FakeFeedHub): string[] => hub.open().flatMap((connection) => [...connection.streams]);

const TRADING_DAY = "2026-11-10";
const TRADING_CLOCK = /^\d{2}:\d{2}:\d{2}$/;
const parseTradingClock = (clock: string): string => {
  if (!TRADING_CLOCK.test(clock)) throw new Error(`trading clock must be HH:MM:SS: ${clock}`);
  return clock;
};
export const tradingStamp = (clock: string): string => `${TRADING_DAY}${parseTradingClock(clock)}`.replace(/[-:]/g, "");
export const tradingMs = (clock: string): number => Date.parse(`${TRADING_DAY}T${parseTradingClock(clock)}+09:00`);
const todayKst = (): string => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
export const kstMs = (clock: string): number => Date.parse(`${todayKst()}T${clock}+09:00`);

export const timedTrade = (code: string, price: number, clock: string, quantity: number): string =>
  JSON.stringify({ trnm: "REAL", data: [{ type: "0B", item: `${code}_AL`, values: { "20": clock.replaceAll(":", ""), "10": `+${price}`, "15": `+${quantity}`, "13": "700", "11": "0", "9081": "KRX" } }] });

export const sendTo = (kiwoom: SyntheticKiwoom, appKey: string, text: string): SyntheticSocket => {
  const socket = ownerOf(kiwoom, appKey);
  socket.send(text);
  return socket;
};

export interface MarketLayout {
  readonly chart: { readonly symbol: string; readonly period: "D" | "1m" | "60m" };
  readonly bars?: { readonly history: number; readonly current?: { o: number; h: number; l: number; c: number; v: number }; readonly asOfClock?: string };
}

export function marketLayout(scenario: Scenario, layout: MarketLayout): void {
  const saved = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: null, kind: "chart", symbol: layout.chart.symbol, venue: "combined", period: layout.chart.period, chartSettings: CHART_SETTINGS },
    ...saved.windows.filter((w) => w.kind !== "chart" && w.kind !== "trades" && w.kind !== "book"),
    { id: "trades", link: null, kind: "trades", symbol: CODE },
    { id: "book", link: null, kind: "book", symbol: CODE },
  ];
  scenario.documents.saveLayout({ ...saved, windows, placement: {}, revision: saved.revision + 1 });
  scenario.on((url) => url.pathname === `/api/symbols/${CODE}/trades`, () => ({ body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 } }));
  const fundamentals = { marketCap: null, listedShares: null, per: null, pbr: null, roe: null, eps: null, bps: null, foreignExhaustionRate: null, high52w: null, low52w: null };
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, { body: { symbol: CODE, upperLimit: 91_000, lowerLimit: 49_000, ...fundamentals } });
  const levels = (from: number, step: number, quantity: number) => Array.from({ length: 10 }, (_, i) => ({ price: from + step * i, quantity }));
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: { symbol: CODE, asks: levels(71_500, 100, 10), bids: levels(71_400, -100, 20), totalAskQuantity: 1_000, totalBidQuantity: 3_000, afterHoursAskQuantity: null, afterHoursBidQuantity: null, bookTime: null, expected: null } });
  scenario.on((url) => url.pathname === "/api/bars", (request) => {
    const query = new URL(request.url()).searchParams;
    const period = query.get("period") ?? "D";
    const symbol = query.get("symbol") ?? CODE;
    const asOf = layout.bars?.asOfClock ? { asOf: kstMs(layout.bars.asOfClock) / 1000 } : {};
    if (period === "1m") {
      const start = kstMs("09:30:00");
      const history = Array.from({ length: layout.bars?.history ?? 5 }, (_, i) => ({ t: (start - (i + 1) * 60_000) / 1000, o: 70_000, h: 70_200, l: 69_900, c: 70_100, v: 100 })).reverse();
      const current = layout.bars?.current ? { t: start / 1000, ...layout.bars.current } : null;
      return { body: { symbol, venue: query.get("venue") ?? "combined", period, bars: history, current, nextBefore: null, seq: null, ...asOf } };
    }
    if (period === "60m") {
      const start = kstMs("09:00:00") / 1000;
      const bar = { o: 70_000, h: 70_200, l: 69_900, c: 70_100 };
      const { history = 5, current: minute } = layout.bars ?? {};
      return { body: { symbol, venue: query.get("venue") ?? "combined", period, bars: [{ t: start - 3_600, ...bar, v: 6_000 }], current: { t: start, ...bar, v: history * 100 + (minute?.v ?? 0) }, nextBefore: null, seq: null, ...asOf } };
    }
    const day = (offset: number) => Date.parse(`2026-11-0${offset}T00:00:00+09:00`) / 1000;
    return { body: { symbol, venue: query.get("venue") ?? "combined", period, bars: [3, 4, 5, 6].map((d) => ({ t: day(d), o: 70_000, h: 70_500, l: 69_500, c: 70_000, v: 1_000 })), current: null, nextBefore: null, seq: null } };
  });
}

export const test = base.extend<{ kiwoom: SyntheticKiwoom; gateway: SyntheticGateway; hub: FakeFeedHub; owners: KeyOwnerDesk; audits: OrderAuditDesk }>({
  kiwoom: async ({}, use) => {
    const kiwoom = await SyntheticKiwoom.start(VAULT_ORIGIN);
    await use(kiwoom);
    await kiwoom.stop();
  },
  gateway: async ({ context, scenario, clockStart, kiwoom }, use) => {
    scenario.publicMode.enable(PUBLIC_SESSION);
    const gateway = await SyntheticGateway.install(context, APP_ORIGIN);
    gateway.brokerEndpoints = { restUrl: kiwoom.restUrl, wsUrl: kiwoom.wsUrl, connectSources: `${kiwoom.connectSources} https://api.ipify.org` };
    if (clockStart !== null) {
      if (!Number.isFinite(scenario.now)) throw new Error(`invalid clockStart: ${clockStart}`);
      gateway.engineClockOffsetMs = scenario.now - Date.now();
    }
    await use(gateway);
  },
  hub: async ({ context, gateway }, use) => {
    void gateway;
    const hub = await FakeFeedHub.start();
    await showFeedHubMeta(context, hub.url);
    await routeHubTickets(context, hub);
    await use(hub);
    await hub.close();
  },
  owners: [
    async ({ context, gateway, audits }, use) => {
      void gateway;
      const desk = await KeyOwnerDesk.install(context);
      desk.orderVersion = () => audits.version;
      await use(desk);
    },
    { auto: true },
  ],
  audits: [
    async ({ context, gateway }, use) => {
      const desk = await OrderAuditDesk.install(context);
      desk.clockOffsetMs = gateway.engineClockOffsetMs;
      if (gateway.brokerEndpoints) gateway.brokerEndpoints = { ...gateway.brokerEndpoints, auditUrl: desk.url };
      await use(desk);
      await desk.stop();
    },
    { auto: true },
  ],
});
