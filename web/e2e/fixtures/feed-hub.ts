import { createHash, createPublicKey, verify } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { Socket } from "node:net";
import type { BrowserContext, Route } from "@playwright/test";
import type { FeedClientMessage } from "../../src/api/generated/contract/FeedClientMessage";
import type { FeedFrame } from "../../src/api/generated/contract/FeedFrame";
import type { FeedRejectReason } from "../../src/api/generated/contract/FeedRejectReason";
import type { FeedServerMessage } from "../../src/api/generated/contract/FeedServerMessage";
import type { ViRow } from "../../src/api/generated/contract/ViRow";
import { encodeFeedFrame } from "../../src/feed/frame";
import type { StreamRef } from "../../src/feed/protocol";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export class HubConnection {
  readonly received: FeedClientMessage[] = [];
  readonly streams = new Set<string>();
  closed = false;
  private buffer = Buffer.alloc(0);

  constructor(
    readonly ticket: string,
    private readonly socket: Socket,
    private readonly onMessage: (connection: HubConnection, message: FeedClientMessage) => void,
  ) {
    socket.on("data", (chunk: Buffer) => this.read(chunk));
    socket.on("close", () => {
      this.closed = true;
    });
    socket.on("error", () => {
      this.closed = true;
    });
  }

  sendText(message: FeedServerMessage): void {
    this.write(0x1, Buffer.from(JSON.stringify(message)));
  }

  sendFrame(frame: FeedFrame): void {
    this.write(0x2, Buffer.from(encodeFeedFrame(frame)));
  }

  close(code = 1000, reason = ""): void {
    const text = Buffer.from(reason, "utf8");
    const payload = Buffer.alloc(2 + text.length);
    payload.writeUInt16BE(code, 0);
    text.copy(payload, 2);
    this.write(0x8, payload);
    this.socket.end();
  }

  private write(opcode: number, payload: Buffer): void {
    if (this.closed) return;
    const length = payload.length;
    const head = length < 126 ? Buffer.from([0x80 | opcode, length]) : length < 65_536 ? Buffer.from([0x80 | opcode, 126, length >> 8, length & 0xff]) : Buffer.concat([Buffer.from([0x80 | opcode, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(length)); return b; })()]);
    this.socket.write(Buffer.concat([head, payload]));
  }

  private read(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      if (this.buffer.length < 2) return;
      const opcode = this.buffer[0]! & 0x0f;
      let length = this.buffer[1]! & 0x7f;
      let at = 2;
      if (length === 126) {
        if (this.buffer.length < 4) return;
        length = this.buffer.readUInt16BE(2);
        at = 4;
      } else if (length === 127) {
        if (this.buffer.length < 10) return;
        length = Number(this.buffer.readBigUInt64BE(2));
        at = 10;
      }
      if (this.buffer.length < at + 4 + length) return;
      const mask = this.buffer.subarray(at, at + 4);
      const payload = Buffer.from(this.buffer.subarray(at + 4, at + 4 + length).map((byte, i) => byte ^ mask[i % 4]!));
      this.buffer = this.buffer.subarray(at + 4 + length);
      if (opcode === 0x1) this.onMessage(this, JSON.parse(payload.toString("utf8")) as FeedClientMessage);
      else if (opcode === 0x8) this.close();
      else if (opcode === 0x9) this.write(0xa, payload);
    }
  }
}

const VISITOR_CLOSED_CHANNELS: ReadonlySet<StreamRef["channel"]> = new Set<StreamRef["channel"]>(["brokers", "whales"]);

export class FakeFeedHub {
  readonly connections: HubConnection[] = [];
  readonly issued: string[] = [];
  readonly bindings: string[] = [];
  epoch = 41;
  readonly rejects = new Map<string, FeedRejectReason>();
  rejectConnectionLimit = false;
  visitorSymbolLimit: number | null = 100;
  onClientMessage?: (message: FeedClientMessage) => void;
  private readonly symbolIds = new Map<string, number>();
  private readonly rings = new Map<string, FeedFrame[]>();

  private constructor(private readonly server: Server) {}

  static async start(): Promise<FakeFeedHub> {
    const server = createServer((_, res) => {
      res.writeHead(404);
      res.end();
    });
    const hub = new FakeFeedHub(server);
    server.on("upgrade", (request, socket: Socket) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      const ticket = url.searchParams.get("ticket") ?? "";
      if (url.pathname !== "/v1/feed" || !hub.issued.includes(ticket)) {
        socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      const accept = createHash("sha1").update(`${request.headers["sec-websocket-key"]}${WS_GUID}`).digest("base64");
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      const connection = new HubConnection(ticket, socket, (conn, message) => hub.onMessage(conn, message));
      hub.connections.push(connection);
      if (hub.rejectConnectionLimit) {
        connection.close(4029, "connection_limit");
      } else if (ticket.startsWith("visitor-ticket") && hub.visitorSymbolLimit !== null) {
        connection.sendText({ type: "symbol_limit", symbols: hub.visitorSymbolLimit });
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return hub;
  }

  get url(): string {
    const address = this.server.address();
    if (!address || typeof address === "string") throw new Error("허브 주소가 없다");
    return `ws://127.0.0.1:${address.port}/v1/feed`;
  }

  open(): HubConnection[] {
    return this.connections.filter((connection) => !connection.closed);
  }

  messages(): FeedClientMessage[] {
    return this.connections.flatMap((connection) => connection.received);
  }

  symbolId(symbol: string): number {
    const known = this.symbolIds.get(symbol);
    if (known !== undefined) return known;
    const id = this.symbolIds.size + 1;
    this.symbolIds.set(symbol, id);
    return id;
  }

  push(stream: StreamRef, body: FeedFrame["body"]): void {
    const key = keyOf(stream);
    const ring = this.rings.get(key) ?? [];
    this.rings.set(key, ring);
    const frame: FeedFrame = { kind: "delta", venue: stream.venue, symbol: this.symbolId(stream.symbol), sequence: ring.length + 1, body };
    ring.push(frame);
    for (const connection of this.open()) if (connection.streams.has(key)) connection.sendFrame(frame);
  }

  pushSnapshot(stream: StreamRef, body: FeedFrame["body"]): void {
    const key = keyOf(stream);
    const ring = this.rings.get(key) ?? [];
    this.rings.set(key, ring);
    const frame: FeedFrame = { kind: "snapshot", venue: stream.venue, symbol: this.symbolId(stream.symbol), sequence: ring.length + 1, body };
    ring.push(frame);
    for (const connection of this.open()) if (connection.streams.has(key)) connection.sendFrame(frame);
  }

  sendSource(stream: StreamRef, state: "interrupted" | "restored"): void {
    const key = keyOf(stream);
    const symbolId = this.symbolId(stream.symbol);
    for (const connection of this.open()) {
      if (connection.streams.has(key)) {
        connection.sendText({ type: "source", channel: stream.channel, venue: stream.venue, symbolId, state });
      }
    }
  }

  async close(): Promise<void> {
    for (const connection of this.open()) connection.close();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  async routeApi(context: BrowserContext): Promise<void> {
    let boundKey: string | null = null;
    const json = (route: Route, status: number, body: unknown) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    await context.route(/\/v1\/visitor-tickets$/, async (route) => {
      const request = route.request();
      if (request.method() !== "POST" || request.headers()["content-type"] !== "application/json" || request.postData() !== "{}") return json(route, 400, { code: "bad_request", message: "" });
      const ticket = `visitor-ticket-${this.issued.length + 1}`;
      this.issued.push(ticket);
      return json(route, 200, { ticket, audience: "rt", expiresAt: Math.floor(Date.now() / 1000) + 60, cell: null });
    });
    await context.route(/\/v1\/(device-key|tickets)$/, async (route) => {
      const request = route.request();
      const body = request.postDataJSON() as { publicKey?: string; audience?: string; signedAtMs: number; signature: string };
      if (request.method() !== "POST" || request.headers()["content-type"] !== "application/json") return json(route, 400, { code: "bad_request", message: "" });
      if (request.url().endsWith("/v1/device-key")) {
        const publicKey = body.publicKey ?? "";
        if (!verifySignature(publicKey, `tikk-device-key-v1\n${publicKey}\n${body.signedAtMs}`, body.signature)) return json(route, 401, { code: "bad_signature", message: "" });
        boundKey = publicKey;
        this.bindings.push(publicKey);
        return json(route, 200, { provider: "google", createdAt: 1, deviceKeyBound: true });
      }
      if (boundKey === null) return json(route, 409, { code: "device_key_required", message: "" });
      if (body.audience !== "rt" || !verifySignature(boundKey, `tikk-ticket-request-v1\nrt\n${body.signedAtMs}`, body.signature)) return json(route, 401, { code: "bad_signature", message: "" });
      const ticket = `rt-ticket-${this.issued.length + 1}`;
      this.issued.push(ticket);
      return json(route, 200, { ticket, audience: "rt", expiresAt: Math.floor(Date.now() / 1000) + 60, cell: null });
    });
    await context.routeWebSocket((url) => url.href.startsWith(this.url), (ws) => {
      ws.connectToServer();
    });
  }

  private onMessage(connection: HubConnection, message: FeedClientMessage): void {
    connection.received.push(message);
    this.onClientMessage?.(message);
    const key = keyOf(message);
    if (message.type === "unsubscribe") {
      connection.streams.delete(key);
      return;
    }
    const closedToVisitor = connection.ticket.startsWith("visitor-ticket") && VISITOR_CLOSED_CHANNELS.has(message.channel);
    const rejectReason = closedToVisitor ? "unsupported_stream" : this.rejects.get(message.symbol);
    if (rejectReason !== undefined) {
      connection.sendText({ type: "rejected", channel: message.channel, venue: message.venue, symbol: message.symbol, reason: rejectReason });
      return;
    }
    connection.streams.add(key);
    const ring = this.rings.get(key) ?? [];
    const symbolId = this.symbolId(message.symbol);
    connection.sendText({ type: "subscribed", channel: message.channel, venue: message.venue, symbol: message.symbol, symbolId, epoch: this.epoch });
    const last = ring.at(-1);
    if (!last) return;
    const after = message.resumeAfter;
    if (after !== undefined && message.resumeEpoch === this.epoch && after <= last.sequence) {
      for (const frame of ring.slice(after)) connection.sendFrame(frame);
      return;
    }
    const body = snapshotBody(last.body, ring);
    connection.sendFrame({ ...last, kind: "snapshot", body });
  }
}

function snapshotBody(last: FeedFrame["body"], ring: readonly FeedFrame[]): FeedFrame["body"] {
  if (last.channel === "trades") return { channel: "trades", data: ring.flatMap((frame) => (frame.body.channel === "trades" ? frame.body.data : [])) };
  if (last.channel === "program") return { channel: "program", data: ring.flatMap((frame) => (frame.body.channel === "program" ? frame.body.data : [])) };
  if (last.channel === "vi") {
    const byKey = new Map<string, ViRow>();
    for (const frame of ring) {
      if (frame.body.channel !== "vi") continue;
      if (frame.body.data.reset) byKey.clear();
      for (const row of frame.body.data.rows) byKey.set(`${row.code}|${row.market}`, row);
    }
    return { channel: "vi", data: { reset: true, rows: [...byKey.values()] } };
  }
  return last;
}

const keyOf = (stream: StreamRef) => `${stream.channel}|${stream.venue}|${stream.symbol}`;

function fromBase64url(text: string): Buffer {
  return Buffer.from(text.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

function verifySignature(publicKey: string, message: string, signature: string): boolean {
  const raw = fromBase64url(publicKey);
  if (raw.length !== 65 || raw[0] !== 4) return false;
  const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33).toString("base64url") }, format: "jwk" });
  return verify("sha256", Buffer.from(message), { key, dsaEncoding: "ieee-p1363" }, fromBase64url(signature));
}

export async function showFeedHubMeta(context: BrowserContext, url: string): Promise<void> {
  await context.addInitScript((hubUrl: string) => {
    const add = () => {
      if (!document.head) return false;
      if (document.querySelector('meta[name="tikk-rt-feed"]')) return true;
      const meta = document.createElement("meta");
      meta.name = "tikk-rt-feed";
      meta.content = hubUrl;
      document.head.append(meta);
      return true;
    };
    if (!add()) {
      const observer = new MutationObserver(() => {
        if (add()) observer.disconnect();
      });
      observer.observe(document, { childList: true, subtree: true });
    }
  }, url);
}

export async function disableSharedWorker(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    Object.defineProperty(globalThis, "SharedWorker", { value: undefined, configurable: true });
  });
}

export async function setVisible(page: { evaluate<T>(fn: (visible: boolean) => T, arg: boolean): Promise<T> }, visible: boolean): Promise<void> {
  await page.evaluate((shown) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (shown ? "visible" : "hidden") });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => !shown });
    document.dispatchEvent(new Event("visibilitychange"));
  }, visible);
}
