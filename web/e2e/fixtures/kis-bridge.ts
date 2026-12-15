import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { SyntheticSocket } from "./kiwoom-direct/synthetic";

const WEBSOCKET_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export interface KisRestRecord {
  readonly method: string;
  readonly path: string;
  readonly query: string;
  readonly trId: string;
  readonly ticket: string;
  readonly origin: string;
  readonly body: unknown;
}

export interface KisRestOverride {
  readonly status?: number;
  readonly body: string;
  readonly headers?: Record<string, string>;
}

const DEFAULT_HOLDINGS = [
  {
    pdno: "005930",
    hldg_qty: "10",
    ord_psbl_qty: "10",
    pchs_avg_pric: "70000",
    prpr: "71000",
    evlu_pfls_amt: "10000",
    loan_amt: "0",
  },
];

const DEFAULT_SUMMARY = [
  {
    pchs_amt_smtl_amt: "700000",
    evlu_amt_smtl_amt: "710000",
    evlu_pfls_smtl_amt: "10000",
    nass_amt: "12710000",
    dnca_tot_amt: "12000000",
    nxdy_excc_amt: "12000000",
    prvs_rcdl_excc_amt: "12000000",
    tot_loan_amt: "0",
  },
];

const CORS_HEADERS = (origin: string): Record<string, string> => ({
  "access-control-allow-origin": origin,
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type, authorization, appkey, appsecret, tr_id, custtype, tr_cont, x-tikk-bridge-ticket",
  "access-control-allow-private-network": "true",
  vary: "Origin",
});

export class SyntheticKisBridge {
  readonly restRequests: KisRestRecord[] = [];
  readonly preflightPaths: string[] = [];
  readonly sockets: SyntheticSocket[] = [];
  restAnswer: (record: KisRestRecord) => KisRestOverride | undefined = () => undefined;

  private readonly server: Server;

  private constructor(
    server: Server,
    readonly port: number,
    readonly ticket: string,
    private readonly allowedOrigin: string,
  ) {
    this.server = server;
  }

  static async start(allowedOrigin: string, ticket = "synth-kis-bridge-ticket-01"): Promise<SyntheticKisBridge> {
    let instance!: SyntheticKisBridge;
    const server = createServer((req, res) => {
      void instance.handleHttp(req, res);
    });
    server.on("upgrade", (req, socket) => instance.handleUpgrade(req, socket));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    instance = new SyntheticKisBridge(server, port, ticket, allowedOrigin);
    return instance;
  }

  async stop(): Promise<void> {
    for (const socket of this.sockets) socket.close();
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
      this.server.closeAllConnections();
    });
  }

  private handleUpgrade(req: IncomingMessage, connection: Duplex): void {
    const key = req.headers["sec-websocket-key"];
    const origin = req.headers.origin ?? "";
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${this.port}`);
    const rawProto = req.headers["sec-websocket-protocol"] ?? "";
    const protos = rawProto.split(",").map((part) => part.trim());
    const expectedProtocol = `tikk-bridge.${this.ticket}`;
    if (typeof key !== "string" || origin !== this.allowedOrigin || url.pathname !== "/kis/real/ws" || !protos.includes(expectedProtocol)) {
      connection.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const accept = createHash("sha1").update(key + WEBSOCKET_GUID).digest("base64");
    connection.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: ${expectedProtocol}\r\n\r\n`,
    );
    const socket = new SyntheticSocket(connection, this.sockets.length, (sock, message) => this.answerSocket(sock, message));
    this.sockets.push(socket);
  }

  private answerSocket(socket: SyntheticSocket, message: Record<string, unknown>): void {
    const body = message.body as { input?: { tr_id?: string; tr_key?: string } } | undefined;
    const input = body?.input;
    if (input?.tr_id === "H0STCNI0" && input.tr_key) {
      socket.send(
        JSON.stringify({
          header: { tr_id: "H0STCNI0", tr_key: input.tr_key },
          body: {
            rt_cd: "0",
            msg_cd: "OPSP0000",
            output: { key: "SYNTH-NOTICE-KEY-0123456789abcdef", iv: "SYNTH-NOTICE-IV-0" },
          },
        }),
      );
    }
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
    if (!url.pathname.startsWith("/kis/real/rest/")) {
      res.writeHead(404, cors);
      res.end();
      return;
    }
    const apiPath = url.pathname.slice("/kis/real/rest".length);
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    const parsedBody = raw === "" ? null : safeJson(raw);
    const record: KisRestRecord = {
      method: req.method ?? "GET",
      path: apiPath,
      query: url.searchParams.toString(),
      trId: String(req.headers["tr_id"] ?? ""),
      ticket,
      origin,
      body: parsedBody,
    };
    this.restRequests.push(record);
    const custom = this.restAnswer(record);
    const reply = custom ?? defaultKisReply(apiPath);
    res.writeHead(reply.status ?? 200, { ...cors, "content-type": "application/json", ...(reply.headers ?? {}) });
    res.end(reply.body);
  }
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function defaultKisReply(apiPath: string): KisRestOverride {
  switch (apiPath) {
    case "/oauth2/tokenP":
      return { body: JSON.stringify({ access_token: "SYNTH-KIS-TOKEN-01", expires_in: 3600 }) };
    case "/oauth2/Approval":
      return { body: JSON.stringify({ approval_key: "SYNTH-KIS-APPROVAL-01" }) };
    case "/uapi/domestic-stock/v1/trading/inquire-balance":
      return {
        body: JSON.stringify({
          rt_cd: "0",
          msg_cd: "KIOK0510",
          msg1: "정상",
          output1: DEFAULT_HOLDINGS,
          output2: DEFAULT_SUMMARY,
          ctx_area_fk100: "",
          ctx_area_nk100: "",
        }),
      };
    case "/uapi/domestic-stock/v1/trading/inquire-psbl-rvsecncl":
      return {
        body: JSON.stringify({
          rt_cd: "0",
          msg_cd: "KIOK0510",
          msg1: "정상",
          output: [],
          ctx_area_fk100: "",
          ctx_area_nk100: "",
        }),
      };
    case "/uapi/domestic-stock/v1/trading/inquire-psbl-order":
      return {
        body: JSON.stringify({
          rt_cd: "0",
          msg_cd: "KIOK0510",
          msg1: "정상",
          output: {
            ord_psbl_cash: "10000000",
            nrcvb_buy_amt: "10000000",
            nrcvb_buy_qty: "140",
            max_buy_amt: "10000000",
            max_buy_qty: "140",
          },
        }),
      };
    case "/uapi/domestic-stock/v1/trading/inquire-credit-psamount":
      return {
        body: JSON.stringify({
          rt_cd: "0",
          msg_cd: "KIOK0510",
          msg1: "정상",
          output: {
            ord_psbl_cash: "10000000",
            max_buy_amt: "22000000",
            max_buy_qty: "300",
          },
        }),
      };
    case "/uapi/domestic-stock/v1/trading/inquire-daily-ccld":
      return {
        body: JSON.stringify({
          rt_cd: "0",
          msg_cd: "KIOK0510",
          msg1: "정상",
          output1: [],
          ctx_area_fk100: "",
          ctx_area_nk100: "",
        }),
      };
    case "/uapi/domestic-stock/v1/trading/order-cash":
      return {
        body: JSON.stringify({
          rt_cd: "0",
          msg_cd: "APBK0013",
          msg1: "정상",
          output: { ODNO: "0000901" },
        }),
      };
    case "/uapi/domestic-stock/v1/trading/order-credit":
      return {
        body: JSON.stringify({
          rt_cd: "0",
          msg_cd: "APBK0013",
          msg1: "정상",
          output: { ODNO: "0000902" },
        }),
      };
    default:
      return { status: 404, body: JSON.stringify({ rt_cd: "1", msg_cd: "404", msg1: "not found" }) };
  }
}
