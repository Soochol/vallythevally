import { createHash, createPublicKey, verify } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { Socket } from "node:net";
import type { BrowserContext, Route } from "@playwright/test";
import { BROKERS } from "../../src/features/system-settings/brokers";
import type { BrokerAccountRef } from "../../src/api/generated/contract/BrokerAccountRef";
import type { GatewayCall } from "../../src/api/generated/contract/GatewayCall";
import type { TradingCapabilities } from "../../src/api/generated/contract/profile/TradingCapabilities";
import type { GatewayEvent } from "../../src/api/generated/contract/GatewayEvent";
import type { GatewayOutcome } from "../../src/api/generated/contract/GatewayOutcome";
import type { GatewayRequest } from "../../src/api/generated/contract/GatewayRequest";
import type { BuyingPower } from "../../src/api/generated/contract/BuyingPower";
import type { Fill } from "../../src/api/generated/contract/Fill";
import type { FillDay } from "../../src/api/generated/contract/FillDay";
import type { GatewayBar } from "../../src/api/generated/contract/GatewayBar";
import type { OpenOrder } from "../../src/api/generated/contract/OpenOrder";
import type { SignedOrder } from "../../src/api/generated/contract/SignedOrder";
import { orderSigningInput, switchSigningInput } from "../../src/gateway/signing";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
export const GATEWAY_ACCOUNT = "1234567890";
export const GATEWAY_TARGET = { broker: "kiwoom", brokerAccount: GATEWAY_ACCOUNT } as const;

export interface SeenCall {
  readonly call: GatewayCall;
  readonly atMs: number;
}

class GatewayConnection {
  closed = false;
  private buffer = Buffer.alloc(0);

  constructor(
    private readonly socket: Socket,
    private readonly onRequest: (connection: GatewayConnection, request: GatewayRequest) => void,
  ) {
    socket.on("data", (chunk: Buffer) => this.read(chunk));
    socket.on("close", () => {
      this.closed = true;
    });
    socket.on("error", () => {
      this.closed = true;
    });
  }

  send(message: unknown): void {
    if (this.closed) return;
    const payload = Buffer.from(JSON.stringify(message));
    const length = payload.length;
    const head = length < 126 ? Buffer.from([0x81, length]) : Buffer.from([0x81, 126, length >> 8, length & 0xff]);
    this.socket.write(Buffer.concat([head, payload]));
  }

  close(code = 1000): void {
    if (this.closed) return;
    this.socket.write(Buffer.from([0x88, 2, (code >> 8) & 0xff, code & 0xff]));
    this.socket.end();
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
      }
      if (this.buffer.length < at + 4 + length) return;
      const mask = this.buffer.subarray(at, at + 4);
      const payload = Buffer.from(this.buffer.subarray(at + 4, at + 4 + length).map((byte, i) => byte ^ mask[i % 4]!));
      this.buffer = this.buffer.subarray(at + 4 + length);
      if (opcode === 0x1) this.onRequest(this, JSON.parse(payload.toString("utf8")) as GatewayRequest);
      else if (opcode === 0x8) this.close();
    }
  }
}

function fromBase64url(text: string): Buffer {
  return Buffer.from(text.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

function verifySignature(publicKey: string, message: string, signature: string): boolean {
  const raw = fromBase64url(publicKey);
  if (raw.length !== 65 || raw[0] !== 4) return false;
  const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33).toString("base64url") }, format: "jwk" });
  return verify("sha256", Buffer.from(message), { key, dsaEncoding: "ieee-p1363" }, fromBase64url(signature));
}

export class FakeGateway {
  readonly connections: GatewayConnection[] = [];
  readonly issued: string[] = [];
  readonly seen: SeenCall[] = [];
  readonly forged: SignedOrder[] = [];
  open: OpenOrder[] = [];
  fills: Fill[] = [];
  fillDays: readonly FillDay[] = [];
  bars: GatewayBar[] = [];
  buyingPower: BuyingPower = { cashWon: 100_000_000, cashQuantity: 1_000, depositWon: 100_000_000, unpaidWon: 0 };
  orderSwitch = true;
  accountTarget: BrokerAccountRef = GATEWAY_TARGET;
  accountLabel = "키움 합성";
  capabilities: TradingCapabilities = BROKERS.kiwoom.trading;
  rejectNoKeys = false;
  private boundKey: string | null = null;
  private readonly accepted = new Map<string, string>();

  private constructor(private readonly server: Server) {}

  static async start(): Promise<FakeGateway> {
    const server = createServer((_, res) => {
      res.writeHead(404);
      res.end();
    });
    const gateway = new FakeGateway(server);
    server.on("upgrade", (request, socket: Socket) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      const ticket = url.searchParams.get("ticket") ?? "";
      if (url.pathname !== "/v1/gateway" || !gateway.issued.includes(ticket)) {
        socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      const accept = createHash("sha1").update(`${request.headers["sec-websocket-key"]}${WS_GUID}`).digest("base64");
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      const connection = new GatewayConnection(socket, (from, message) => gateway.onRequest(from, message));
      gateway.connections.push(connection);
      if (gateway.rejectNoKeys) {
        connection.send({ code: "not_connected" });
        connection.close(4404);
      } else {
        connection.send({ brokers: ["kiwoom"], orderSwitch: gateway.orderSwitch, lease: "grace_period" });
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return gateway;
  }

  get url(): string {
    const address = this.server.address();
    if (!address || typeof address === "string") throw new Error("게이트웨이 주소가 없다");
    return `ws://127.0.0.1:${address.port}/v1/gateway`;
  }

  get deviceKeyBound(): boolean {
    return this.boundKey !== null;
  }

  live(): GatewayConnection[] {
    return this.connections.filter((connection) => !connection.closed);
  }

  calls<T extends GatewayCall["type"]>(type: T): Extract<GatewayCall, { type: T }>[] {
    return this.seen.flatMap((entry) => (entry.call.type === type ? [entry.call as Extract<GatewayCall, { type: T }>] : []));
  }

  push(event: GatewayEvent): void {
    for (const connection of this.live()) connection.send({ kind: "event", ...event });
  }

  dropConnections(code = 1000): void {
    for (const connection of this.live()) connection.close(code);
  }

  detachNoKeys(): void {
    this.rejectNoKeys = true;
    this.dropConnections(4404);
  }

  async close(): Promise<void> {
    for (const connection of this.live()) connection.close();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  async routeApi(context: BrowserContext): Promise<void> {
    const json = (route: Route, status: number, body: unknown) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    await context.route(/\/v1\/session$/, (route) => json(route, 200, { account: "AAAAAAAAAAAAAAAAAAAAAA", provider: "google", createdAt: 1, deviceKeyBound: this.boundKey !== null }));
    await context.route(/\/v1\/(device-key|tickets)$/, async (route) => {
      const request = route.request();
      const body = request.postDataJSON() as { publicKey?: string; audience?: string; signedAtMs: number; signature: string };
      if (request.url().endsWith("/v1/device-key")) {
        const publicKey = body.publicKey ?? "";
        if (!verifySignature(publicKey, `tikk-device-key-v1\n${publicKey}\n${body.signedAtMs}`, body.signature)) return json(route, 401, { code: "bad_signature", message: "" });
        this.boundKey = publicKey;
        return json(route, 200, { provider: "google", createdAt: 1, deviceKeyBound: true });
      }
      if (this.boundKey === null) return json(route, 409, { code: "device_key_required", message: "" });
      if (body.audience !== "gw" || !verifySignature(this.boundKey, `tikk-ticket-request-v1\ngw\n${body.signedAtMs}`, body.signature)) return json(route, 401, { code: "bad_signature", message: "" });
      const ticket = `gw-ticket-${this.issued.length + 1}`;
      this.issued.push(ticket);
      return json(route, 200, { ticket, audience: "gw", expiresAt: Math.floor(Date.now() / 1000) + 60, cell: "cell-a" });
    });
  }

  private answer(call: GatewayCall): GatewayOutcome {
    switch (call.type) {
      case "accounts":
        return { status: "ok", reply: { type: "accounts", items: [{ target: this.accountTarget, label: this.accountLabel, capabilities: this.capabilities }], orderSwitch: this.orderSwitch } };
      case "holdings":
        return { status: "ok", reply: { type: "holdings", items: [] } };
      case "balance":
        return { status: "ok", reply: { type: "balance", balance: { purchaseWon: 0, evaluationWon: 0, profitWon: 0 } } };
      case "open_orders":
        return { status: "ok", reply: { type: "open_orders", items: this.open } };
      case "fills":
        return { status: "ok", reply: { type: "fills", items: this.fills } };
      case "fills_range":
        return { status: "ok", reply: { type: "fills_range", days: this.fillDays.filter((entry) => entry.day >= call.from && entry.day <= call.to) } };
      case "bars": {
        const bars = this.bars.filter((bar) => call.cursor === null || bar.t < Number(call.cursor));
        return { status: "ok", reply: { type: "bars", bars, current: null, next: null, unknownSymbol: false } };
      }
      case "buying_power":
        return { status: "ok", reply: { type: "buying_power", power: this.buyingPower } };
      case "order": {
        const order = call.order;
        const signed = order.deviceKey === this.boundKey && verifySignature(order.deviceKey, orderSigningInput(order.command, order.idempotencyKey, order.signedAtMs), order.signature);
        if (!signed) {
          this.forged.push(order);
          return { status: "err", error: { code: "bad_signature", manualActionRequired: false } };
        }
        if (!this.orderSwitch) return { status: "err", error: { code: "order_switch_off", manualActionRequired: false } };
        const known = this.accepted.get(order.idempotencyKey);
        const orderNo = known ?? String(901 + this.accepted.size).padStart(7, "0");
        this.accepted.set(order.idempotencyKey, orderNo);
        return { status: "ok", reply: { type: "order_accepted", orderNo, duplicate: known !== undefined } };
      }
      case "order_switch": {
        const change = call.switch;
        if (change.deviceKey !== this.boundKey || !verifySignature(change.deviceKey, switchSigningInput(change.enabled, change.signedAtMs), change.signature)) return { status: "err", error: { code: "bad_signature", manualActionRequired: false } };
        this.orderSwitch = change.enabled;
        return { status: "ok", reply: { type: "order_switch", enabled: change.enabled } };
      }
      default:
        return { status: "ok", reply: { type: "done" } };
    }
  }

  private onRequest(connection: GatewayConnection, request: GatewayRequest): void {
    this.seen.push({ call: request.call, atMs: Date.now() });
    connection.send({ kind: "response", id: request.id, outcome: this.answer(request.call) });
  }
}

export async function showGatewayMeta(context: BrowserContext, url: string): Promise<void> {
  await context.addInitScript((gatewayUrl: string) => {
    const add = () => {
      if (!document.head) return false;
      if (document.querySelector('meta[name="tikk-gw"]')) return true;
      const meta = document.createElement("meta");
      meta.name = "tikk-gw";
      meta.content = gatewayUrl;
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

export async function showVaultMeta(context: BrowserContext): Promise<void> {
  const vaultUrl = "https://vault.invalid/vault.html";
  await context.route("https://vault.invalid/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>vault</title>" }));
  await context.addInitScript((url: string) => {
    const add = () => {
      if (!document.head) return false;
      if (document.querySelector('meta[name="tikk-vault"]')) return true;
      const meta = document.createElement("meta");
      meta.name = "tikk-vault";
      meta.content = url;
      document.head.append(meta);
      return true;
    };
    if (!add()) {
      const observer = new MutationObserver(() => {
        if (add()) observer.disconnect();
      });
      observer.observe(document, { childList: true, subtree: true });
    }
  }, vaultUrl);
}
