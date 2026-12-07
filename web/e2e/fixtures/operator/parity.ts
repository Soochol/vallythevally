import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { Socket } from "node:net";
import { expect, type BrowserContext, type Page, type Request, type Route } from "@playwright/test";
import { boardOf, parseOrder } from "../../../dev/fakeHeatmapBoard";
import type { BacktestFromScreen } from "../../../src/api/generated/BacktestFromScreen";
import type { Fundamentals } from "../../../src/api/generated/Fundamentals";
import type { HeatmapThemes } from "../../../src/api/generated/HeatmapThemes";
import type { LayoutWindow } from "../../../src/api/generated/LayoutWindow";
import type { OrderBook } from "../../../src/api/generated/OrderBook";
import type { Screen } from "../../../src/api/generated/Screen";
import type { CatalogTheme } from "../../../src/api/generated/contract/CatalogTheme";
import type { FeedClientMessage } from "../../../src/api/generated/contract/FeedClientMessage";
import type { FeedFrame } from "../../../src/api/generated/contract/FeedFrame";
import type { FillDay } from "../../../src/api/generated/contract/FillDay";
import type { GatewayCall } from "../../../src/api/generated/contract/GatewayCall";
import type { GatewayOutcome } from "../../../src/api/generated/contract/GatewayOutcome";
import type { GatewayRequest } from "../../../src/api/generated/contract/GatewayRequest";
import type { HeatmapCatalog } from "../../../src/api/generated/contract/HeatmapCatalog";
import type { HeatmapCatalogPublish } from "../../../src/api/generated/contract/HeatmapCatalogPublish";
import { BROKERS } from "../../../src/features/system-settings/brokers";
import { WHALE_STREAM_SYMBOL } from "../../../src/feed/frame";
import type { StreamRef } from "../../../src/feed/protocol";
import { toBase64url } from "../../../src/vault/bytes";
import { DEFAULT_LAYOUT_ID } from "../../harness";
import { openSystemSettings } from "../../system-menu";
import { serveBacktest } from "../backtest-data";
import type { FakeFeedHub } from "../feed-hub";
import { HEATMAP_NAMES, HEATMAP_TABLE, heatmapQuote, QUOTED_AT, type HeatmapTable } from "../heatmap-data";
import type { Scenario } from "../scenario";
import { highResult, readyStatus, screenerScenario } from "../screener";
import { VAULT_ORIGIN, type SyntheticGateway } from "../vault";
import { PUBLIC_BASE_SESSION, setupPublicOpsSession } from "./opsData";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const KST_OFFSET_MS = 9 * 3_600_000;
const RAW_ACCOUNT = "5000000100";
const ACCOUNT_TARGET = { broker: "kiwoom", brokerAccount: RAW_ACCOUNT } as const;
const chartSettings = () => ({ v: 1 as const, style: "candle" as const, scale: "normal" as const, indicators: [], compare: [], panels: [] });

export const WHALE_STREAM: StreamRef = { channel: "whales", venue: "combined", symbol: WHALE_STREAM_SYMBOL };

const whaleSec = (clock: string): number => Math.floor(Date.parse(`2026-11-18T${clock}+09:00`) / 1000);

export const SAMPLE_WHALE_SNAPSHOT: FeedFrame["body"] = {
  channel: "whales",
  data: {
    reset: true,
    watchedCount: 2_650,
    events: [
      { id: 3, at: whaleSec("10:00:03"), code: "005930", side: "buy", price: 75_000, quantity: 3_000, amountWon: 225_000_000 },
      { id: 2, at: whaleSec("10:00:02"), code: "000660", side: "sell", price: 180_000, quantity: 1_000, amountWon: 180_000_000 },
      { id: 1, at: whaleSec("10:00:01"), code: "035420", side: "buy", price: 210_000, quantity: 700, amountWon: 147_000_000 },
    ],
    summaries: [
      { code: "005930", buyCount: 1, sellCount: 0, buyWon: 225_000_000, sellWon: 0, maxBuyWon: 225_000_000, maxSellWon: 0, lastPrice: 75_000, lastAt: whaleSec("10:00:03") },
      { code: "000660", buyCount: 0, sellCount: 1, buyWon: 0, sellWon: 180_000_000, maxBuyWon: 0, maxSellWon: 180_000_000, lastPrice: 180_000, lastAt: whaleSec("10:00:02") },
      { code: "035420", buyCount: 1, sellCount: 0, buyWon: 147_000_000, sellWon: 0, maxBuyWon: 147_000_000, maxSellWon: 0, lastPrice: 210_000, lastAt: whaleSec("10:00:01") },
    ],
  },
};

export function whaleLayout(scenario: Scenario): void {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: chartSettings() },
    { id: "whale", link: "a", kind: "whale" },
  ];
  const group = (id: string, tab: string) => ({ kind: "group" as const, id, tabs: [tab], active: tab });
  scenario.documents.saveLayout({
    ...layout,
    windows,
    placement: {
      v: 1,
      dock: {
        root: { kind: "split", dir: "row", ratio: 0.45, first: group("g1", "cell-0"), second: group("g2", "whale") },
        floats: [],
      },
      canvas: null,
    },
    revision: layout.revision + 1,
  });
}

export const whaleSubscribes = (hub: FakeFeedHub): Extract<FeedClientMessage, { type: "subscribe" }>[] =>
  hub
    .messages()
    .filter((message): message is Extract<FeedClientMessage, { type: "subscribe" }> =>
      message.type === "subscribe" && message.channel === "whales" && message.venue === "combined" && message.symbol === WHALE_STREAM_SYMBOL,
    );

export function previousWeekdayKst(nowMs = Date.now()): string {
  const todayIso = new Date(nowMs + KST_OFFSET_MS).toISOString().slice(0, 10);
  let ms = Date.parse(`${todayIso}T00:00:00Z`) - 86_400_000;
  while (new Date(ms).getUTCDay() === 0 || new Date(ms).getUTCDay() === 6) {
    ms -= 86_400_000;
  }
  return new Date(ms).toISOString().slice(0, 10);
}

export interface JournalSampleDay {
  readonly pastDayIso: string;
  readonly pastDayCompact: string;
  readonly pastMonth: string;
  readonly pastDayStartMs: number;
  readonly pastDayStartSec: number;
  readonly fillDays: readonly FillDay[];
  readonly bars: readonly { readonly t: number; readonly o: number; readonly h: number; readonly l: number; readonly c: number; readonly v: number }[];
  readonly programPoints: readonly {
    readonly t: number;
    readonly netBuyAmountMillionWon: number;
    readonly netBuyQty: number;
    readonly buyAmountMillionWon: number;
    readonly sellAmountMillionWon: number;
    readonly programSharePct: number;
  }[];
}

export function createJournalSampleDay(nowMs = Date.now()): JournalSampleDay {
  const pastDayIso = previousWeekdayKst(nowMs);
  const pastDayCompact = pastDayIso.replaceAll("-", "");
  const pastMonth = pastDayIso.slice(0, 7);
  const pastDayStartMs = Date.parse(`${pastDayIso}T09:00:00+09:00`);
  const pastDayStartSec = Math.floor(pastDayStartMs / 1000);
  return {
    pastDayIso,
    pastDayCompact,
    pastMonth,
    pastDayStartMs,
    pastDayStartSec,
    fillDays: [
      {
        day: pastDayCompact,
        items: [
          {
            orderNo: "B101",
            symbol: "005930",
            side: "buy",
            quantity: 20,
            price: 70_000,
            filledAtMs: pastDayStartMs + 5 * 60_000,
            venue: "krx",
          },
          {
            orderNo: "S101",
            symbol: "005930",
            side: "sell",
            quantity: 20,
            price: 72_000,
            filledAtMs: pastDayStartMs + 22 * 60_000,
            venue: "krx",
          },
        ],
      },
    ],
    bars: [
      { t: pastDayStartSec + 300, o: 70_000, h: 70_300, l: 69_650, c: 70_100, v: 1_200 },
      { t: pastDayStartSec + 360, o: 70_100, h: 71_400, l: 70_000, c: 71_200, v: 1_800 },
      { t: pastDayStartSec + 420, o: 71_200, h: 71_600, l: 70_900, c: 71_500, v: 1_400 },
      { t: pastDayStartSec + 1320, o: 71_500, h: 72_100, l: 71_400, c: 72_000, v: 2_000 },
    ],
    programPoints: [
      { t: pastDayStartSec + 240, netBuyAmountMillionWon: 80, netBuyQty: 1_000, buyAmountMillionWon: 120, sellAmountMillionWon: 40, programSharePct: 12 },
      { t: pastDayStartSec + 420, netBuyAmountMillionWon: 240, netBuyQty: 3_000, buyAmountMillionWon: 300, sellAmountMillionWon: 60, programSharePct: 18 },
    ],
  };
}

export function setupOperatorJournalRoutes(scenario: Scenario, day: JournalSampleDay): void {
  scenario.on((url) => url.pathname === "/api/bars/jump", (request) => {
    const url = new URL(request.url());
    const dateParam = url.searchParams.get("date") ?? "";
    const todayIso = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateParam) || dateParam >= todayIso) {
      return {
        status: 400,
        body: { error: { code: "bad_request", message: `기준일은 오늘보다 이른 날이어야 합니다: ${dateParam}` } },
      };
    }
    return {
      body: {
        symbol: url.searchParams.get("symbol") ?? "005930",
        venue: url.searchParams.get("venue") ?? "combined",
        period: url.searchParams.get("period") ?? "1m",
        date: dateParam,
        bars: dateParam === day.pastDayIso ? day.bars : [],
        nextBefore: null,
        unadjustedDays: [],
      },
    };
  });
  scenario.on((url) => url.pathname === "/api/symbols/005930", () => ({
    body: { code: "005930", name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: true },
  }));
  scenario.on((url) => url.pathname === "/api/symbols/005930/program-series", () => ({
    body: {
      symbol: "005930",
      period: "1m",
      state: "ready",
      points: day.programPoints,
    },
  }));
  scenario.on((url) => url.pathname === "/api/symbols/005930/micro-events", () => ({
    body: { symbol: "005930", date: day.pastDayCompact, source: "collected", events: [] },
  }));
}

export class OperatorJournalGateway {
  readonly calls: GatewayCall[] = [];
  readonly connections: Socket[] = [];
  private readonly issued: string[] = [];
  private boundKey: string | null = null;

  private constructor(
    private readonly server: Server,
    private readonly fillDays: readonly FillDay[],
  ) {}

  static async start(fillDays: readonly FillDay[]): Promise<OperatorJournalGateway> {
    const server = createServer((_, res) => {
      res.writeHead(404);
      res.end();
    });
    const gateway = new OperatorJournalGateway(server, fillDays);
    server.on("upgrade", (request, socket: Socket) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      const ticket = url.searchParams.get("ticket") ?? "";
      if (url.pathname !== "/v1/gateway" || !gateway.issued.includes(ticket)) {
        socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      const accept = createHash("sha1").update(`${request.headers["sec-websocket-key"]}${WS_GUID}`).digest("base64");
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      gateway.connections.push(socket);
      gateway.attach(socket);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return gateway;
  }

  get url(): string {
    const address = this.server.address();
    if (!address || typeof address === "string") throw new Error("합성 서버 주소가 없다");
    return `ws://127.0.0.1:${address.port}/v1/gateway`;
  }

  fillsRangeCalls(): Extract<GatewayCall, { type: "fills_range" }>[] {
    return this.calls.filter((call): call is Extract<GatewayCall, { type: "fills_range" }> => call.type === "fills_range");
  }

  async routeApi(context: BrowserContext): Promise<void> {
    const json = (route: Route, status: number, body: unknown) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    await context.route(/\/v1\/session$/, (route) => {
      if (route.request().method() !== "GET") return route.fulfill({ status: 204 });
      return json(route, 200, {
        account: "acct-op",
        provider: PUBLIC_BASE_SESSION.provider,
        createdAt: PUBLIC_BASE_SESSION.createdAt,
        deviceKeyBound: this.boundKey !== null,
        catalogEditor: true,
        roles: ["operator", "catalog_editor"],
      });
    });
    await context.route(/\/v1\/(device-key|tickets)$/, async (route) => {
      const request = route.request();
      const body = request.postDataJSON() as { publicKey?: string };
      if (request.url().endsWith("/v1/device-key")) {
        this.boundKey = body.publicKey ?? "bound";
        return json(route, 200, { provider: PUBLIC_BASE_SESSION.provider, createdAt: PUBLIC_BASE_SESSION.createdAt, deviceKeyBound: true });
      }
      if (this.boundKey === null) return json(route, 409, { code: "device_key_required", message: "" });
      const ticket = `journal-ticket-${this.issued.length + 1}`;
      this.issued.push(ticket);
      return json(route, 200, { ticket, audience: "gw", expiresAt: Math.floor(Date.now() / 1000) + 120, cell: "cell-a" });
    });
    await context.routeWebSocket((url) => url.href.startsWith(this.url), (ws) => {
      ws.connectToServer();
    });
  }

  async close(): Promise<void> {
    for (const socket of this.connections) {
      if (!socket.destroyed) socket.destroy();
    }
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private send(socket: Socket, message: unknown): void {
    if (socket.destroyed) return;
    const payload = Buffer.from(JSON.stringify(message));
    const len = payload.length;
    const head = len < 126 ? Buffer.from([0x81, len]) : Buffer.from([0x81, 126, len >> 8, len & 0xff]);
    socket.write(Buffer.concat([head, payload]));
  }

  private attach(socket: Socket): void {
    this.send(socket, { brokers: ["kiwoom"], orderSwitch: true, lease: "grace_period" });
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        if (buffer.length < 2) return;
        const opcode = buffer[0]! & 0x0f;
        let len = buffer[1]! & 0x7f;
        let at = 2;
        if (len === 126) {
          if (buffer.length < 4) return;
          len = buffer.readUInt16BE(2);
          at = 4;
        }
        if (buffer.length < at + 4 + len) return;
        const mask = buffer.subarray(at, at + 4);
        const payload = Buffer.from(buffer.subarray(at + 4, at + 4 + len).map((byte, i) => byte ^ mask[i % 4]!));
        buffer = buffer.subarray(at + 4 + len);
        if (opcode === 0x1) {
          const req = JSON.parse(payload.toString("utf8")) as GatewayRequest;
          this.calls.push(req.call);
          this.send(socket, { kind: "response", id: req.id, outcome: this.answer(req.call) });
        } else if (opcode === 0x8) {
          socket.end();
        }
      }
    });
  }

  private answer(call: GatewayCall): GatewayOutcome {
    switch (call.type) {
      case "accounts":
        return {
          status: "ok",
          reply: {
            type: "accounts",
            items: [{ target: ACCOUNT_TARGET, label: "주계좌", capabilities: BROKERS.kiwoom.trading }],
            orderSwitch: true,
          },
        };
      case "fills_range": {
        const matched = this.fillDays.filter((entry) => entry.day >= call.from && entry.day <= call.to);
        return { status: "ok", reply: { type: "fills_range", days: matched } };
      }
      case "fills":
        return { status: "ok", reply: { type: "fills", items: [] } };
      default:
        return { status: "ok", reply: { type: "done" } };
    }
  }
}

const INITIAL_OPERATOR_THEMES: HeatmapThemes = {
  revision: 100,
  themes: [
    { id: "mine-semi", name: "반도체", symbols: ["005930"] },
    { id: "mine-hold", name: "지주", symbols: ["028260"] },
  ],
};

const INITIAL_OPERATOR_CATALOG_THEMES: readonly CatalogTheme[] = [
  { id: "t-semi", name: "반도체", symbols: ["005930"] },
  { id: "t-hold", name: "지주", symbols: ["028260"] },
];

const INITIAL_OPERATOR_CATALOG: HeatmapCatalog = {
  version: 5,
  updatedAtMs: Date.parse("2026-12-03T12:00:00+09:00"),
  themes: [...INITIAL_OPERATOR_CATALOG_THEMES],
};

const OPERATOR_HEATMAP_TABLE: HeatmapTable = {
  ...HEATMAP_TABLE,
  "010140": { rate: 3, traded: 120_000 },
  "009540": { rate: 1, traded: 80_000 },
};

export function setupOperatorHeatmap(
  scenario: Scenario,
  initial: HeatmapThemes = INITIAL_OPERATOR_THEMES,
  catalog: HeatmapCatalog = INITIAL_OPERATOR_CATALOG,
) {
  setupPublicOpsSession(scenario, { roles: ["operator", "catalog_editor"] });
  scenario.documents.saveHeatmapThemes(initial);
  let currentCatalog = structuredClone(catalog);
  const publishedPayloads: HeatmapCatalogPublish[] = [];

  scenario.on("/v1/heatmap/catalog", (request) => {
    if (request.method() === "GET") return { body: currentCatalog };
    const payload = request.postDataJSON() as HeatmapCatalogPublish;
    publishedPayloads.push(payload);
    if (payload.baseVersion !== currentCatalog.version) {
      return { status: 409, body: { code: "version_conflict", latest: currentCatalog } };
    }
    currentCatalog = {
      version: currentCatalog.version + 1,
      updatedAtMs: Date.parse("2026-12-04T10:00:00+09:00"),
      themes: payload.themes,
    };
    return { body: currentCatalog };
  });

  scenario.on("/api/quotes", (request) => {
    const symbols = (new URL(request.url()).searchParams.get("symbols") ?? "").split(",");
    return { body: symbols.flatMap((symbol) => (OPERATOR_HEATMAP_TABLE[symbol] ? [heatmapQuote(symbol, OPERATOR_HEATMAP_TABLE[symbol])] : [])) };
  });

  scenario.on("/api/heatmap/board", (request) => {
    const order = parseOrder(new URL(request.url()).searchParams.get("order")) ?? "rate";
    const stored = (scenario.publicMode.documents.body("heatmap_themes", "main") as HeatmapThemes | undefined) ?? { themes: [], revision: 0 };
    const memberOf = (code: string) => {
      const row = OPERATOR_HEATMAP_TABLE[code];
      return row ? { symbol: code, name: HEATMAP_NAMES[code] ?? code, price: heatmapQuote(code, row).price, changeRate: row.rate, tradedMillionWon: row.traded } : null;
    };
    return { body: boardOf(stored, memberOf, order, QUOTED_AT) };
  });

  scenario.on("/api/symbols", (request) => {
    const url = new URL(request.url());
    const query = url.searchParams.get("q") ?? "";
    const market = url.searchParams.get("market");
    const kind = url.searchParams.get("kind");
    return { body: scenario.market.search(query, { market, kind }) };
  });

  return {
    publishedPayloads,
    getCatalog: () => currentCatalog,
  };
}

export const OPERATOR_SAMPLE_SCREEN: Screen = {
  id: "s-op-1",
  name: "신고가 돌파",
  markets: [],
  exclude: [],
  conditions: [{ kind: "new_high", period: "D", field: "close", n: 20, recentBars: 1 }],
};

export const OPERATOR_CONVERTED_SCREEN: BacktestFromScreen = {
  source: 'strategy("신고가 돌파", period="1D")\n\nc1 = close == highest(close, 20)\n\nbuy(when=c1)\ntime_stop(20)\n',
  conditions: 1,
  unsupported: [],
};

export function setupOperatorBacktest(scenario: Scenario) {
  setupPublicOpsSession(scenario, { roles: ["operator", "catalog_editor"] });
  const seenRuns = serveBacktest(scenario);
  scenario.documents.saveScreens({ revision: 1, screens: [OPERATOR_SAMPLE_SCREEN] });
  screenerScenario(scenario, { status: readyStatus(), result: highResult() });
  const fromScreenRequests: Screen[] = [];
  scenario.on("/api/backtest/from-screen", (request: Request) => {
    fromScreenRequests.push(request.postDataJSON() as Screen);
    return { body: OPERATOR_CONVERTED_SCREEN };
  });
  return { seenRuns, fromScreenRequests };
}

export const BIG_POWER = JSON.stringify({
  aplc_rt: "100.00",
  min_ord_alow_amt: "100000000",
  min_ord_alowq: "1000",
  entr: "100000000",
  uncla: "0",
  return_code: 0,
  return_msg: "정상",
});

export async function overlayOperatorDirectSession(
  context: BrowserContext,
  appOrigin: string,
  gateway: SyntheticGateway,
): Promise<void> {
  let deviceKeyBound = false;
  context.on("response", (response) => {
    if (response.url().endsWith("/v1/device-key") && response.status() === 200) {
      deviceKeyBound = true;
    }
  });
  await context.route(`${appOrigin}/v1/session`, (route) => {
    const origin = route.request().headers().origin;
    gateway.sessionOrigins.push(origin);
    const cors: Record<string, string> =
      origin === VAULT_ORIGIN
        ? { "access-control-allow-origin": VAULT_ORIGIN, "access-control-allow-credentials": "true", vary: "Origin" }
        : {};
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: cors,
      body: JSON.stringify({
        account: toBase64url(new Uint8Array(16).fill(1)),
        provider: PUBLIC_BASE_SESSION.provider,
        createdAt: PUBLIC_BASE_SESSION.createdAt,
        deviceKeyBound,
        catalogEditor: true,
        roles: ["operator", "catalog_editor"],
      }),
    });
  });
}

export async function enableDirectOrders(page: Page, tail: string): Promise<void> {
  await openSystemSettings(page);
  const dialog = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  const tab = dialog.getByRole("tab", { name: /^증권사 · 계좌/ });
  await expect(tab.or(page.getByTestId("key-connect")).first()).toBeVisible();
  if ((await tab.count()) > 0 && (await tab.getAttribute("aria-selected")) !== "true") await tab.click();
  const panel = page.getByTestId("gateway-orders");
  await expect(panel).toContainText(`****-**${tail}`);
  await panel.getByRole("textbox").fill(tail);
  await panel.getByRole("button", { name: "주문 켜기" }).click();
  await expect(panel.getByTestId("gateway-orders-state")).toContainText("주문 사용 켜짐");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
}

export function installOperatorContextRoutes(scenario: Scenario, account: string): void {
  setupPublicOpsSession(scenario, { roles: ["operator", "catalog_editor"], account });
  scenario.on("/api/book-replay/access", () => ({ body: { available: false } }));
  scenario.on("/v1/accumulate/lease", () => ({ status: 404, body: { code: "not_found", message: "임대가 없습니다" } }));
  scenario.on("/v1/accumulate/runs", () => ({ body: [] }));
  scenario.on("/v1/device-key", () => ({ body: {} }));
  scenario.on("/api/book-replay/catalog", () => ({ body: { items: [] } }));
  scenario.on((url) => /^\/api\/symbols\/[^/]+\/book-replay\/days$/.test(url.pathname), (request) => ({
    body: { symbol: decodeURIComponent(new URL(request.url()).pathname.split("/")[3] ?? ""), days: [] },
  }));
  scenario.on((url) => /^\/api\/symbols\/[^/]+\/trades\/older$/.test(url.pathname), (request) => {
    const url = new URL(request.url());
    return { body: { symbol: decodeURIComponent(url.pathname.split("/")[3] ?? ""), venue: url.searchParams.get("venue") ?? "combined", coverage: "day_not_collected", trades: [], nextUntilSec: null, gaps: [] } };
  });
  scenario.on((url) => /^\/api\/symbols\/[^/]+\/brokers\/days$/.test(url.pathname), (request) => ({
    body: { symbol: decodeURIComponent(new URL(request.url()).pathname.split("/")[3] ?? ""), days: [] },
  }));
  scenario.on((url) => /^\/api\/symbols\/[^/]+\/brokers$/.test(url.pathname), (request) => {
    const url = new URL(request.url());
    return { body: { symbol: decodeURIComponent(url.pathname.split("/")[3] ?? ""), date: url.searchParams.get("date") ?? "", source: "none", snapshots: [], gaps: [], live: false, cursor: "", reset: true } };
  });
  scenario.on((url) => /^\/api\/symbols\/[^/]+\/micro-events$/.test(url.pathname), (request) => {
    const url = new URL(request.url());
    return { body: { symbol: decodeURIComponent(url.pathname.split("/")[3] ?? ""), date: url.searchParams.get("date") ?? "", source: "none", events: [] } };
  });
  scenario.on((url) => /^\/api\/symbols\/[^/]+\/expected-history$/.test(url.pathname), (request) => ({
    body: { symbol: decodeURIComponent(new URL(request.url()).pathname.split("/")[3] ?? ""), day: "2026-11-18", asOf: 0, sessions: [] },
  }));
  scenario.on((url) => /^\/api\/symbols\/[^/]+\/premarket\/days$/.test(url.pathname), (request) => ({
    body: { symbol: decodeURIComponent(new URL(request.url()).pathname.split("/")[3] ?? ""), days: [] },
  }));
  scenario.on((url) => /^\/api\/symbols\/[^/]+\/premarket\/compare$/.test(url.pathname), (request) => ({
    body: { symbol: decodeURIComponent(new URL(request.url()).pathname.split("/")[3] ?? ""), series: [] },
  }));
  scenario.on((url) => url.pathname === "/api/premarket/snapshot", (request) => ({
    body: { date: new URL(request.url()).searchParams.get("date") ?? "", availableDates: [], source: "none", rows: [] },
  }));
  scenario.on((url) => /^\/api\/symbols\/[^/]+\/(tick-cvd|program-series|tape-velocity|foreign-broker-series)$/.test(url.pathname), (request) => {
    const url = new URL(request.url());
    return { body: { symbol: decodeURIComponent(url.pathname.split("/")[3] ?? ""), period: url.searchParams.get("period") ?? "1m", state: "disabled", points: [] } };
  });
  scenario.on((url) => /^\/api\/symbols\/[^/]+\/investor-net-shares$/.test(url.pathname), (request) => {
    const url = new URL(request.url());
    return { body: { symbol: decodeURIComponent(url.pathname.split("/")[3] ?? ""), from: url.searchParams.get("from") ?? "", to: url.searchParams.get("to") ?? "", coverage: { kind: "whole_range" }, days: [], source: "kiwoom", skippedDays: [], undatedRows: [] } };
  });
  scenario.on((url) => /^\/api\/symbols\/[^/]+\/order-book$/.test(url.pathname), (request) => {
    const symbol = decodeURIComponent(new URL(request.url()).pathname.split("/")[3] ?? "");
    const body: OrderBook = { symbol, asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0, afterHoursAskQuantity: null, afterHoursBidQuantity: null, bookTime: null, expected: null };
    return { body };
  });
  scenario.on((url) => /^\/api\/symbols\/[^/]+\/fundamentals$/.test(url.pathname), (request) => {
    const symbol = decodeURIComponent(new URL(request.url()).pathname.split("/")[3] ?? "");
    const body: Fundamentals = { symbol, marketCap: null, listedShares: null, per: null, pbr: null, roe: null, eps: null, bps: null, foreignExhaustionRate: null, creditRate: null, high52w: null, low52w: null, upperLimit: null, lowerLimit: null };
    return { body };
  });
  scenario.on((url) => url.pathname === "/api/watch/micro", () => ({ body: { state: "disabled", rows: [] } }));
}
