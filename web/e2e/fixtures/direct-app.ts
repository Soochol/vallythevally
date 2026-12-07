import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { BrowserContext, Page, Route } from "@playwright/test";
import type { LayoutWindow } from "../../src/api/generated/LayoutWindow";
import { LEDGER_RESULT_KEYS_MAX } from "../../src/vault/engine/orderAudit";
import { DEFAULT_LAYOUT_ID, test as base, type Scenario } from "../harness";
import type { PublicSession } from "./public-mode-data";
import { FakeFeedHub, showFeedHubMeta } from "./feed-hub";
import { FakeGateway, showGatewayMeta } from "./gateway";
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

export type AuditPath = "intent" | "result" | "switch" | "ledger" | "send-started";

export interface AuditCall {
  readonly path: AuditPath;
  readonly method: string;
  readonly body: unknown;
  readonly origin?: string;
  readonly query: string;
}

interface LedgerRow {
  readonly key: string;
  readonly origin: string;
  readonly command: { readonly type: string; readonly target: { readonly broker: string; readonly brokerAccount: string } };
  readonly atMs: number;
  result: Record<string, unknown> | null;
  sendStarted: boolean;
}

const AUDIT_SCRATCH = path.resolve("test-results", "order-audit");

const sortedJson = (value: unknown): string => {
  const sorted = (item: unknown): unknown =>
    typeof item === "object" && item !== null && !Array.isArray(item)
      ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, sorted((item as Record<string, unknown>)[key])]))
      : item;
  return JSON.stringify(sorted(value));
};

const numbered = (result: Record<string, unknown>): boolean => result.result === "accepted" || (result.result === "resolved" && typeof result.orderNo === "string" && result.by !== "user");

const accountOf = (row: Pick<LedgerRow, "command">): string => `${row.command.target.broker}:${row.command.target.brokerAccount}`;

export class OrderAuditDesk {
  readonly calls: AuditCall[] = [];
  readonly sequence: string[] = [];
  readonly rows = new Map<string, LedgerRow>();
  overrides: Partial<Record<AuditPath, OwnerAnswer>> = {};
  version = 0;
  private server: Server | null = null;
  private dir: string | null = null;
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

  of(path: AuditPath): AuditCall[] {
    return this.calls.filter((call) => call.path === path);
  }

  snapshot(): { version: number; open: unknown[]; claimed: string[] } {
    const rows = [...this.rows.values()];
    const open = rows.filter((row) => row.result === null).map((row) => ({ origin: row.origin, idempotencyKey: row.key, command: row.command, atMs: row.atMs, sendStarted: row.sendStarted }));
    const claimed = [...new Set(rows.flatMap((row) => (typeof row.result?.orderNo === "string" ? [row.result.orderNo] : [])))];
    return { version: this.version, open, claimed };
  }

  open(key: string, command: LedgerRow["command"], origin = "web", atMs = Date.now(), sendStarted = origin === "gateway"): void {
    this.rows.set(key, { key, origin, command, atMs, result: null, sendStarted });
    this.version += 1;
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
    if (this.dir) {
      rmSync(this.dir, { recursive: true, force: true });
      this.dir = null;
    }
  }

  private answer(path: AuditPath, query: URLSearchParams, body: unknown): OwnerAnswer {
    const override = this.overrides[path];
    if (override !== undefined) return override;
    switch (path) {
      case "switch":
        return { status: 204 };
      case "ledger":
        if (new Set((query.get("results") ?? "").split(",").filter((key) => key !== "")).size > LEDGER_RESULT_KEYS_MAX) return { status: 400, body: { code: "invalid_request", message: "too many keys" } };
        return { status: 200, body: { ...this.snapshot(), results: this.resultsOf(query.get("results")) } };
      case "intent":
        return this.intent(body as { order: { idempotencyKey: string; command: LedgerRow["command"] }; origin?: string });
      case "result":
        return this.result(body as { idempotencyKey: string; result: Record<string, unknown> });
      case "send-started":
        return this.sendStarted(body as { idempotencyKey: string });
    }
  }

  private resultsOf(asked: string | null): unknown[] {
    if (asked === null || asked === "") return [];
    return asked.split(",").flatMap((key) => {
      const result = this.rows.get(key)?.result;
      return result === null || result === undefined ? [] : [{ idempotencyKey: key, result }];
    });
  }

  private intent(request: { order: { idempotencyKey: string; command: LedgerRow["command"] }; origin?: string }): OwnerAnswer {
    const { idempotencyKey: key, command } = request.order;
    const prior = this.rows.get(key);
    if (prior !== undefined) {
      if (sortedJson(prior.command) !== sortedJson(command)) return { status: 409, body: { code: "idempotency_conflict", message: "conflict", ledger: this.snapshot() } };
      return { status: 200, body: { state: "duplicate", ledger: this.snapshot(), ...(prior.result === null ? {} : { result: prior.result }) } };
    }
    const fenced = command.type === "place" && [...this.rows.values()].some((row) => row.result === null && row.command.type === "place" && accountOf(row) === accountOf({ command }));
    if (fenced) return { status: 409, body: { code: "unknown_pending", message: "pending", ledger: this.snapshot() } };
    this.open(key, command, request.origin ?? "web");
    return { status: 200, body: { state: "recorded", ledger: this.snapshot() } };
  }

  private sendStarted(request: { idempotencyKey: string }): OwnerAnswer {
    const row = this.rows.get(request.idempotencyKey);
    if (row === undefined) return { status: 404, body: { code: "order_intent_not_found", message: "not found" } };
    if (row.result !== null) return { status: 409, body: { code: "order_intent_closed", message: "closed" } };
    if (!row.sendStarted) {
      row.sendStarted = true;
      this.version += 1;
    }
    return { status: 204 };
  }

  private result(request: { idempotencyKey: string; result: Record<string, unknown> }): OwnerAnswer {
    const row = this.rows.get(request.idempotencyKey);
    if (row === undefined) return { status: 404, body: { code: "order_intent_not_found", message: "not found" } };
    const incoming = request.result;
    if (row.result === null) {
      if (!(incoming.result === "unknown" && row.command.type === "place")) {
        row.result = incoming;
        this.version += 1;
      }
      return { status: 200, body: { result: incoming, ledger: this.snapshot() } };
    }
    if (sortedJson(row.result) === sortedJson(incoming)) return { status: 200, body: { result: row.result, ledger: this.snapshot() } };
    if (row.result.result === "resolved" && row.result.orderNo === undefined && numbered(incoming)) {
      row.result = incoming;
      this.version += 1;
      return { status: 200, body: { result: incoming, ledger: this.snapshot() } };
    }
    return { status: 409, body: { code: "result_conflict", message: "conflict", result: row.result, ledger: this.snapshot() } };
  }

  private record(path: AuditPath, method: string, query: URLSearchParams, body: unknown, origin: string | undefined): OwnerAnswer {
    this.calls.push({ path, method, body, origin, query: query.toString() });
    this.sequence.push(path);
    return this.answer(path, query, body);
  }

  private async startServer(allowedOrigin: string): Promise<void> {
    mkdirSync(AUDIT_SCRATCH, { recursive: true });
    const dir = mkdtempSync(path.join(AUDIT_SCRATCH, "tls-"));
    const keyFile = path.join(dir, "key.pem");
    const certFile = path.join(dir, "cert.pem");
    execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", keyFile, "-out", certFile, "-days", "1", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"], { stdio: "ignore" });
    const server = createServer({ key: readFileSync(keyFile), cert: readFileSync(certFile) }, (request, response) => {
      void this.serveHttp(request, response, allowedOrigin);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    this.server = server;
    this.dir = dir;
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
    const answer = this.record(kind, request.method ?? "GET", url.searchParams, raw === "" ? null : JSON.parse(raw), request.headers.origin);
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
    const answer = this.record(kind, request.method(), url.searchParams, request.postData() === null ? null : request.postDataJSON(), request.headers().origin);
    if (answer.body === undefined) return route.fulfill({ status: answer.status });
    return route.fulfill({ status: answer.status, contentType: "application/json", body: JSON.stringify(answer.body) });
  }
}

const AUDIT_PATHS: ReadonlySet<string> = new Set<AuditPath>(["intent", "result", "switch", "ledger", "send-started"]);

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

export async function routeGatewayTickets(context: BrowserContext, gateway: FakeGateway): Promise<void> {
  await context.route(/\/v1\/tickets$/, async (route) => {
    const body = route.request().postDataJSON() as { audience?: string };
    if (body.audience !== "gw") return route.fallback();
    const ticket = `gw-ticket-${gateway.issued.length + 1}`;
    gateway.issued.push(ticket);
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ticket, audience: "gw", expiresAt: Math.floor(Date.now() / 1000) + 60, cell: "cell-a" }) });
  });
  await context.routeWebSocket((url) => url.href.startsWith(gateway.url), (ws) => {
    ws.connectToServer();
  });
}

export async function storeVaultKey(page: Page, key: { broker?: "kiwoom" | "kis"; label: string; appKey: string; appSecret: string; accountNo?: string }): Promise<void> {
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

export const todayKst = (): string => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
export const kstMs = (clock: string): number => Date.parse(`${todayKst()}T${clock}+09:00`);

export const timedTrade = (code: string, price: number, clock: string, quantity: number): string =>
  JSON.stringify({ trnm: "REAL", data: [{ type: "0B", item: `${code}_AL`, values: { "20": clock.replaceAll(":", ""), "10": `+${price}`, "15": `+${quantity}`, "13": "700", "11": "0", "9081": "KRX" } }] });

export const sendTo = (kiwoom: SyntheticKiwoom, appKey: string, text: string): SyntheticSocket => {
  const socket = ownerOf(kiwoom, appKey);
  socket.send(text);
  return socket;
};

export interface MarketLayout {
  readonly chart: { readonly symbol: string; readonly period: "D" | "1m" };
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
    if (period === "1m") {
      const start = kstMs("09:30:00");
      const history = Array.from({ length: layout.bars?.history ?? 5 }, (_, i) => ({ t: (start - (i + 1) * 60_000) / 1000, o: 70_000, h: 70_200, l: 69_900, c: 70_100, v: 100 })).reverse();
      const current = layout.bars?.current ? { t: start / 1000, ...layout.bars.current } : null;
      const asOf = layout.bars?.asOfClock ? kstMs(layout.bars.asOfClock) / 1000 : undefined;
      return { body: { symbol, venue: "combined", period, bars: history, current, nextBefore: null, seq: null, ...(asOf === undefined ? {} : { asOf }) } };
    }
    const day = (offset: number) => Date.parse(`2026-11-0${offset}T00:00:00+09:00`) / 1000;
    return { body: { symbol, venue: "combined", period, bars: [3, 4, 5, 6].map((d) => ({ t: day(d), o: 70_000, h: 70_500, l: 69_500, c: 70_000, v: 1_000 })), current: null, nextBefore: null, seq: null } };
  });
}

export const test = base.extend<{ kiwoom: SyntheticKiwoom; gateway: SyntheticGateway; hub: FakeFeedHub; owners: KeyOwnerDesk; audits: OrderAuditDesk; orderGateway: FakeGateway }>({
  kiwoom: async ({}, use) => {
    const kiwoom = await SyntheticKiwoom.start(VAULT_ORIGIN);
    await use(kiwoom);
    await kiwoom.stop();
  },
  gateway: async ({ context, scenario, kiwoom }, use) => {
    scenario.publicMode.enable(PUBLIC_SESSION);
    const gateway = await SyntheticGateway.install(context, APP_ORIGIN);
    gateway.brokerEndpoints = { restUrl: kiwoom.restUrl, wsUrl: kiwoom.wsUrl, connectSources: `${kiwoom.connectSources} https://api.ipify.org` };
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
      if (gateway.brokerEndpoints) gateway.brokerEndpoints = { ...gateway.brokerEndpoints, auditUrl: desk.url };
      await use(desk);
      await desk.stop();
    },
    { auto: true },
  ],
  orderGateway: async ({ context, gateway }, use) => {
    void gateway;
    const fake = await FakeGateway.start();
    fake.rejectNoKeys = true;
    await showGatewayMeta(context, fake.url);
    await routeGatewayTickets(context, fake);
    await use(fake);
    await fake.close();
  },
});
