import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";

const WEBSOCKET_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export const TOSS_ACCOUNT_NO = "12345678901";
export const TOSS_ACCOUNT_SEQ = 3;

export interface TossRestRecord {
  readonly method: string;
  readonly path: string;
  readonly query: string;
  readonly accountSeq: string;
  readonly authorization: string;
  readonly ticket: string;
  readonly origin: string;
  readonly body: unknown;
}

export interface TossRestOverride {
  readonly status?: number;
  readonly body: string;
  readonly headers?: Record<string, string>;
}

export interface TossDeclaration {
  readonly type: string;
  readonly codes: readonly string[];
}

export interface TossOpenOrderState {
  orderId: string;
  symbol: string;
  side: "BUY" | "SELL";
  orderType: "LIMIT" | "MARKET";
  price: number;
  quantity: number;
  filledQuantity: number;
  orderedAt: string;
}

export interface TossPersonalOrderInput {
  readonly event: "PENDING" | "PARTIAL_FILL" | "FILL" | "CANCELED" | "REPLACED" | "REJECTED";
  readonly orderId: string;
  readonly symbol: string;
  readonly side: "BUY" | "SELL";
  readonly orderType?: "LIMIT" | "MARKET";
  readonly status?: string;
  readonly price: number;
  readonly quantity: number;
  readonly filledQuantity?: number;
  readonly averageFilledPrice?: number | null;
}

const CORS_HEADERS = (origin: string): Record<string, string> => ({
  "access-control-allow-origin": origin,
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type, accept, authorization, x-tossinvest-account, x-tikk-bridge-ticket",
  "access-control-allow-private-network": "true",
  vary: "Origin",
});

export class TossSyntheticSocket {
  readonly rawReceived: string[] = [];
  readonly declarations: TossDeclaration[][] = [];
  closed = false;
  private pending = Buffer.alloc(0);

  constructor(
    private readonly connection: Duplex,
    readonly index: number,
    readonly bearerToken: string,
    readonly echoedProtocol: string,
  ) {
    connection.on("data", (chunk: Buffer) => this.read(chunk));
    connection.on("close", () => {
      this.closed = true;
    });
    connection.on("error", () => undefined);
  }

  latestDeclaration(): readonly TossDeclaration[] {
    return this.declarations.at(-1) ?? [];
  }

  send(text: string): void {
    if (this.closed || this.connection.destroyed) return;
    const body = Buffer.from(text, "utf8");
    const head =
      body.length < 126
        ? Buffer.from([0x81, body.length])
        : body.length < 65_536
          ? Buffer.from([0x81, 126, body.length >> 8, body.length & 0xff])
          : Buffer.concat([Buffer.from([0x81, 127]), Buffer.alloc(8)]);
    if (body.length >= 65_536) head.writeBigUInt64BE(BigInt(body.length), 2);
    this.connection.write(Buffer.concat([head, body]));
  }

  sendPersonalOrder(input: TossPersonalOrderInput): void {
    const filled = input.filledQuantity ?? 0;
    const status =
      input.status ??
      (input.event === "FILL"
        ? "FILLED"
        : input.event === "PARTIAL_FILL"
          ? "PARTIAL_FILLED"
          : input.event === "CANCELED"
            ? "CANCELED"
            : input.event === "REJECTED"
              ? "REJECTED"
              : "PENDING");
    this.send(
      JSON.stringify({
        type: "message",
        topic: `personal:order:${TOSS_ACCOUNT_SEQ}`,
        data: {
          event: input.event,
          accountSeq: String(TOSS_ACCOUNT_SEQ),
          order: {
            orderId: input.orderId,
            symbol: input.symbol,
            side: input.side,
            orderType: input.orderType ?? "LIMIT",
            timeInForce: "DAY",
            status,
            price: String(input.price),
            quantity: String(input.quantity),
            orderAmount: null,
            currency: "KRW",
            orderedAt: "2026-11-09T09:30:05.000+09:00",
            canceledAt: null,
            execution: {
              filledQuantity: String(filled),
              averageFilledPrice: input.averageFilledPrice === undefined || input.averageFilledPrice === null ? null : String(input.averageFilledPrice),
              filledAmount: "0",
              commission: "0",
              tax: "0",
              settlementDate: null,
            },
          },
        },
      }),
    );
  }

  sendTrade(symbol: string, price: number, volume: number, timestamp = "2026-11-09T09:30:10.000+09:00"): void {
    this.send(
      JSON.stringify({
        type: "message",
        topic: `trade:kr:${symbol}`,
        data: {
          price: String(price),
          volume: String(volume),
          timestamp,
          currency: "KRW",
        },
      }),
    );
  }

  sendOrderbook(
    symbol: string,
    asks: readonly { readonly price: number; readonly volume: number }[],
    bids: readonly { readonly price: number; readonly volume: number }[],
    timestamp = "2026-11-09T09:30:10.000+09:00",
  ): void {
    this.send(
      JSON.stringify({
        type: "message",
        topic: `orderbook:kr:${symbol}`,
        data: {
          timestamp,
          currency: "KRW",
          asks: asks.map((level) => ({ price: String(level.price), volume: String(level.volume) })),
          bids: bids.map((level) => ({ price: String(level.price), volume: String(level.volume) })),
        },
      }),
    );
  }

  sendAuthRevoked(): void {
    this.send(
      JSON.stringify({
        type: "error",
        error: { code: "auth-revoked", message: "token is no longer valid" },
      }),
    );
  }

  close(): void {
    if (!this.closed) this.connection.end(Buffer.from([0x88, 0]));
  }

  private read(chunk: Buffer): void {
    this.pending = Buffer.concat([this.pending, chunk]);
    for (;;) {
      const buffer = this.pending;
      if (buffer.length < 2) return;
      const opcode = buffer[0]! & 0x0f;
      const masked = (buffer[1]! & 0x80) !== 0;
      let length = buffer[1]! & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (buffer.length < 4) return;
        length = buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (buffer.length < 10) return;
        length = Number(buffer.readBigUInt64BE(2));
        offset = 10;
      }
      const maskBytes = masked ? 4 : 0;
      if (buffer.length < offset + maskBytes + length) return;
      const mask = masked ? buffer.subarray(offset, offset + 4) : null;
      const payload = Buffer.from(buffer.subarray(offset + maskBytes, offset + maskBytes + length));
      if (mask) {
        for (let i = 0; i < payload.length; i += 1) payload[i] = payload[i]! ^ mask[i % 4]!;
      }
      this.pending = buffer.subarray(offset + maskBytes + length);
      if (opcode === 0x8) {
        this.close();
        return;
      }
      if (opcode === 0x9) {
        this.connection.write(Buffer.concat([Buffer.from([0x8a, payload.length]), payload]));
        continue;
      }
      if (opcode !== 0x1) continue;
      const text = payload.toString("utf8");
      this.rawReceived.push(text);
      if (text === "PING") {
        this.send(JSON.stringify({ type: "pong" }));
        continue;
      }
      const parsed = safeJson(text);
      if (Array.isArray(parsed)) {
        this.declarations.push(parsed as TossDeclaration[]);
      }
    }
  }
}

export class SyntheticTossBridge {
  readonly restRequests: TossRestRecord[] = [];
  readonly preflightPaths: string[] = [];
  readonly sockets: TossSyntheticSocket[] = [];
  readonly openOrders: TossOpenOrderState[] = [];
  restAnswer: (record: TossRestRecord) => TossRestOverride | undefined = () => undefined;

  private tokenSeq = 0;
  private orderSeq = 0;
  private readonly server: Server;

  private constructor(
    server: Server,
    readonly port: number,
    readonly ticket: string,
    private readonly allowedOrigin: string,
  ) {
    this.server = server;
  }

  static async start(allowedOrigin: string, ticket = "synth-toss-bridge-ticket-01"): Promise<SyntheticTossBridge> {
    let instance!: SyntheticTossBridge;
    const server = createServer((req, res) => {
      void instance.handleHttp(req, res);
    });
    server.on("upgrade", (req, socket) => instance.handleUpgrade(req, socket));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    instance = new SyntheticTossBridge(server, port, ticket, allowedOrigin);
    return instance;
  }

  async stop(): Promise<void> {
    for (const socket of this.sockets) socket.close();
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
      this.server.closeAllConnections();
    });
  }

  liveSocket(): TossSyntheticSocket | undefined {
    return [...this.sockets].reverse().find((socket) => !socket.closed);
  }

  private handleUpgrade(req: IncomingMessage, connection: Duplex): void {
    const key = req.headers["sec-websocket-key"];
    const origin = req.headers.origin ?? "";
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${this.port}`);
    const rawProto = req.headers["sec-websocket-protocol"] ?? "";
    const protos = rawProto.split(",").map((part) => part.trim());
    const expectedProtocol = `tikk-bridge.${this.ticket}`;
    const bearerProto = protos.find((part) => part.startsWith("tikk-bearer."));
    const bearerToken = bearerProto ? bearerProto.slice("tikk-bearer.".length) : "";
    if (
      typeof key !== "string" ||
      origin !== this.allowedOrigin ||
      url.pathname !== "/toss/ws" ||
      !protos.includes(expectedProtocol) ||
      bearerToken === ""
    ) {
      connection.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const accept = createHash("sha1").update(key + WEBSOCKET_GUID).digest("base64");
    connection.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: ${expectedProtocol}\r\n\r\n`,
    );
    const socket = new TossSyntheticSocket(connection, this.sockets.length, bearerToken, expectedProtocol);
    this.sockets.push(socket);
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const origin = req.headers.origin ?? "";
    const cors = CORS_HEADERS(this.allowedOrigin);
    if (origin !== this.allowedOrigin) {
      res.writeHead(403, { "content-type": "text/plain" });
      res.end("forbidden origin");
      return;
    }
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${this.port}`);
    if (req.method === "OPTIONS") {
      this.preflightPaths.push(url.pathname);
      res.writeHead(204, cors);
      res.end();
      return;
    }
    const ticket = String(req.headers["x-tikk-bridge-ticket"] ?? "");
    if (ticket !== this.ticket) {
      res.writeHead(403, { ...cors, "content-type": "text/plain" });
      res.end("forbidden ticket");
      return;
    }
    if (!url.pathname.startsWith("/toss/rest/")) {
      res.writeHead(404, cors);
      res.end();
      return;
    }
    const apiPath = url.pathname.slice("/toss/rest".length);
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    const parsedBody = raw === "" ? null : safeJson(raw);
    const record: TossRestRecord = {
      method: req.method ?? "GET",
      path: apiPath,
      query: url.searchParams.toString(),
      accountSeq: String(req.headers["x-tossinvest-account"] ?? ""),
      authorization: String(req.headers.authorization ?? ""),
      ticket,
      origin,
      body: parsedBody,
    };
    this.restRequests.push(record);
    const custom = this.restAnswer(record);
    const reply = custom ?? this.defaultReply(record, url.searchParams);
    res.writeHead(reply.status ?? 200, { ...cors, "content-type": "application/json", ...(reply.headers ?? {}) });
    res.end(reply.body);
  }

  private defaultReply(record: TossRestRecord, params: URLSearchParams): TossRestOverride {
    if (record.method === "POST" && record.path === "/oauth2/token") {
      this.tokenSeq += 1;
      return {
        body: JSON.stringify({
          access_token: `SYNTH-TOSS-TOKEN-${this.tokenSeq}`,
          token_type: "Bearer",
          expires_in: 86400,
        }),
      };
    }
    if (record.method === "GET" && record.path === "/api/v1/accounts") {
      return {
        body: JSON.stringify({
          result: [{ accountNo: TOSS_ACCOUNT_NO, accountSeq: TOSS_ACCOUNT_SEQ, accountType: "BROKERAGE" }],
        }),
      };
    }
    if (record.method === "GET" && record.path === "/api/v1/holdings") {
      return {
        body: JSON.stringify({
          result: {
            totalPurchaseAmount: { krw: "700000" },
            marketValue: { amount: { krw: "710000" } },
            profitLoss: { amount: { krw: "10000" }, rate: "0.0143" },
            items: [
              {
                symbol: "005930",
                name: "삼성전자",
                marketCountry: "KR",
                currency: "KRW",
                quantity: "10",
                lastPrice: "71000",
                averagePurchasePrice: "70000",
                marketValue: { amount: "710000" },
                profitLoss: { amount: "10000" },
              },
            ],
          },
        }),
      };
    }
    if (record.method === "GET" && record.path === "/api/v1/buying-power") {
      return {
        body: JSON.stringify({
          result: { currency: "KRW", cashBuyingPower: "10000000" },
        }),
      };
    }
    if (record.method === "GET" && record.path === "/api/v1/orders") {
      const status = params.get("status");
      if (status === "OPEN") {
        return {
          body: JSON.stringify({
            result: {
              orders: this.openOrders.map((order) => ({
                orderId: order.orderId,
                symbol: order.symbol,
                side: order.side,
                orderType: order.orderType,
                timeInForce: "DAY",
                status: "PENDING",
                price: String(order.price),
                quantity: String(order.quantity),
                orderAmount: null,
                currency: "KRW",
                orderedAt: order.orderedAt,
                canceledAt: null,
                execution: { filledQuantity: String(order.filledQuantity) },
              })),
              nextCursor: null,
              hasNext: false,
            },
          }),
        };
      }
      return {
        body: JSON.stringify({
          result: { orders: [], nextCursor: null, hasNext: false },
        }),
      };
    }
    if (record.method === "POST" && record.path === "/api/v1/orders") {
      const body = (record.body ?? {}) as {
        clientOrderId?: string;
        symbol?: string;
        side?: "BUY" | "SELL";
        orderType?: "LIMIT" | "MARKET";
        price?: string;
        quantity?: string;
      };
      this.orderSeq += 1;
      const orderId = `ord_toss_${String(this.orderSeq).padStart(4, "0")}`;
      if (body.orderType === "LIMIT") {
        this.openOrders.push({
          orderId,
          symbol: body.symbol ?? "005930",
          side: body.side ?? "BUY",
          orderType: "LIMIT",
          price: Number(body.price ?? 70_000),
          quantity: Number(body.quantity ?? 1),
          filledQuantity: 0,
          orderedAt: "2026-11-09T09:30:05.000+09:00",
        });
      }
      return {
        body: JSON.stringify({
          result: { orderId, clientOrderId: body.clientOrderId ?? "" },
        }),
      };
    }
    const modifyMatch = /^\/api\/v1\/orders\/([^/]+)\/modify$/.exec(record.path);
    if (record.method === "POST" && modifyMatch !== null) {
      const originalId = modifyMatch[1]!;
      const body = (record.body ?? {}) as { price?: string; quantity?: string };
      this.orderSeq += 1;
      const nextId = `ord_mod_${String(this.orderSeq).padStart(4, "0")}`;
      const existing = this.openOrders.find((order) => order.orderId === originalId);
      if (existing) {
        existing.orderId = nextId;
        if (body.price !== undefined) existing.price = Number(body.price);
        if (body.quantity !== undefined) existing.quantity = Number(body.quantity);
      }
      return { body: JSON.stringify({ result: { orderId: nextId } }) };
    }
    const cancelMatch = /^\/api\/v1\/orders\/([^/]+)\/cancel$/.exec(record.path);
    if (record.method === "POST" && cancelMatch !== null) {
      const originalId = cancelMatch[1]!;
      const index = this.openOrders.findIndex((order) => order.orderId === originalId);
      if (index !== -1) this.openOrders.splice(index, 1);
      this.orderSeq += 1;
      return { body: JSON.stringify({ result: { orderId: `ord_cxl_${String(this.orderSeq).padStart(4, "0")}` } }) };
    }
    return { status: 404, body: JSON.stringify({ error: { requestId: "req-404", code: "not-found", message: "not found" } }) };
  }
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}
