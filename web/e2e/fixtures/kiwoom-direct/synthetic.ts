import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { localTlsCredentials } from "../local-tls";

const WEBSOCKET_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export const TOKEN_OK = (token: string) => JSON.stringify({ expires_dt: "20991231235959", token_type: "bearer", token, return_code: 0, return_msg: "정상적으로 처리되었습니다" });
export const IP_REJECTED = JSON.stringify({ return_code: 3, return_msg: "지정단말기 인증에 실패했습니다[8050:지정단말기 인증실패]" });

export interface TokenRequest {
  readonly appKey: string;
  readonly origin: string | undefined;
  readonly apiId: string | undefined;
  readonly authorization: string | undefined;
}

export interface ApiRequest {
  readonly path: string;
  readonly apiId: string;
  readonly appKey: string;
  readonly body: Record<string, string>;
  readonly continueKey: string | undefined;
  readonly continueFlag: string | undefined;
}

export type ApiAnswer = { readonly status?: number; readonly body: string; readonly continueKey?: string } | "hang" | "reset";

const MARKET_REST_API_IDS: ReadonlySet<string> = new Set(["ka10080", "ka20005", "ka10003", "ka10004", "ka10095", "ka10001", "ka90008", "ka10081", "ka10082", "ka10083", "ka10094", "ka20006", "ka20007", "ka20008", "ka20019", "ka10059", "ka10008", "ka90001", "ka90002"]);
const MARKET_REST_UNAVAILABLE: ApiAnswer = { status: 503, body: JSON.stringify({ return_code: 1, return_msg: "합성 키움은 이 시세 조회에 답하지 않습니다" }) };

export const ACK_OK = (orderNo: string) => JSON.stringify({ ord_no: orderNo, return_code: 0, return_msg: "주문이 완료되었습니다" });
export const NXT_UNORDERABLE = JSON.stringify({ return_code: 20, return_msg: "NXT 주문 불가 종목입니다. 종목코드=005930[1904:NXT 주문 불가 종목입니다. 종목코드=005930]" });
export const OPEN_ROW = (orderNo: string, quantity: number, remaining: number, stex = "1", time = "090002") => ({ ord_no: orderNo, stk_cd: "005930", ord_qty: String(quantity), ord_pric: "70000", oso_qty: String(remaining), io_tp_nm: "-매수", trde_tp: "보통", tm: time, stex_tp: stex });
export const OPEN_PAGE = (rows: object[]) => JSON.stringify({ oso: rows, return_code: 0, return_msg: "정상" });
export const BALANCE_PAGE = JSON.stringify({
  tot_pur_amt: "1000000",
  tot_evlt_amt: "1200000",
  tot_evlt_pl: "200000",
  acnt_evlt_remn_indv_tot: [{ stk_cd: "A005930", stk_nm: "x", evltv_prft: "5000", prft_rt: "1.00", pur_pric: "70000", rmnd_qty: "10", trde_able_qty: "10", cur_prc: "70500", crd_tp: "00" }],
  return_code: 0,
  return_msg: "정상",
});
export const BUYING_POWER = JSON.stringify({ aplc_rt: "100.00", min_ord_alow_amt: "213000", min_ord_alowq: "3", entr: "213000", uncla: "0", return_code: 0, return_msg: "정상" });
export const CREDIT_BUYING_POWER = JSON.stringify({ stk_assr_rt: "B", stk_assr_rt_nm: "45%", min_amt: "10000000", min_qty: "140", out_alowa: "10000000", out_pos_qty: "140", return_code: 0, return_msg: "정상" });
export const CREDIT_ELIGIBLE = JSON.stringify({ crd_alow_yn: "< A군 신용융자 가능 >", return_code: 0, return_msg: "정상" });
export const FUNDS = JSON.stringify({ entr: "213000", d1_entra: "213000", d2_entra: "213000", pymn_alow_amt: "213000", loan_sum: "0", crd_grnt_rt: "0.00", return_code: 0, return_msg: "정상" });
export const NO_FILLS = JSON.stringify({ acnt_ord_cntr_prps_dtl: [], return_code: 0, return_msg: "정상" });

export class SyntheticSocket {
  readonly received: Record<string, unknown>[] = [];
  closed = false;
  private pending = Buffer.alloc(0);

  constructor(
    private readonly connection: Duplex,
    readonly index: number,
    private readonly onMessage: (socket: SyntheticSocket, message: Record<string, unknown>) => void,
  ) {
    connection.on("data", (chunk: Buffer) => this.read(chunk));
    connection.on("close", () => {
      this.closed = true;
    });
    connection.on("error", () => undefined);
  }

  send(text: string): void {
    if (this.closed || this.connection.destroyed) return;
    const body = Buffer.from(text, "utf8");
    const head = body.length < 126 ? Buffer.from([0x81, body.length]) : body.length < 65_536 ? Buffer.from([0x81, 126, body.length >> 8, body.length & 0xff]) : Buffer.concat([Buffer.from([0x81, 127]), Buffer.alloc(8)]);
    if (body.length >= 65_536) head.writeBigUInt64BE(BigInt(body.length), 2);
    this.connection.write(Buffer.concat([head, body]));
  }

  close(): void {
    if (!this.closed) this.connection.end(Buffer.from([0x88, 0]));
  }

  trnm(name: string): Record<string, unknown>[] {
    return this.received.filter((message) => message.trnm === name);
  }

  private read(chunk: Buffer): void {
    this.pending = Buffer.concat([this.pending, chunk]);
    for (;;) {
      const buffer = this.pending;
      if (buffer.length < 2) return;
      const opcode = buffer[0]! & 0x0f;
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
      const masked = (buffer[1]! & 0x80) !== 0;
      const total = offset + (masked ? 4 : 0) + length;
      if (buffer.length < total) return;
      const mask = masked ? buffer.subarray(offset, offset + 4) : null;
      const payload = Buffer.from(buffer.subarray(offset + (masked ? 4 : 0), total));
      if (mask) for (let i = 0; i < payload.length; i += 1) payload[i] = payload[i]! ^ mask[i % 4]!;
      this.pending = buffer.subarray(total);
      if (opcode === 8) {
        this.close();
        return;
      }
      if (opcode === 1) {
        const message = JSON.parse(payload.toString("utf8")) as Record<string, unknown>;
        this.received.push(message);
        this.onMessage(this, message);
      }
    }
  }
}

export class SyntheticKiwoom {
  readonly tokenRequests: TokenRequest[] = [];
  readonly sockets: SyntheticSocket[] = [];
  readonly apiRequests: ApiRequest[] = [];
  accounts: Record<string, string> = {};
  apiAnswer: (request: ApiRequest) => ApiAnswer | Promise<ApiAnswer | undefined> | undefined = () => undefined;
  onWsMessage?: (message: Record<string, unknown>) => void;
  tokenBody: (appKey: string, attempt: number) => string = (appKey, attempt) => TOKEN_OK(`SYNTH-TOKEN-${appKey}-${attempt}`);
  private readonly attempts = new Map<string, number>();
  private stopped = false;

  private constructor(
    private readonly server: Server,
    readonly port: number,
    private readonly allowedOrigin: string,
    private readonly connections: Set<Duplex>,
  ) {}

  static async start(allowedOrigin: string): Promise<SyntheticKiwoom> {
    const connections = new Set<Duplex>();
    let instance: SyntheticKiwoom | null = null;
    const server = createServer(localTlsCredentials(), (request, response) => {
      void instance!.rest(request, response).catch((error) => {
        if (!instance?.stopped) throw error;
      });
    });
    server.on("connection", (connection) => {
      connections.add(connection);
      connection.once("close", () => {
        connections.delete(connection);
      });
    });
    server.on("upgrade", (request, connection) => instance!.upgrade(request, connection));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    instance = new SyntheticKiwoom(server, (server.address() as AddressInfo).port, allowedOrigin, connections);
    return instance;
  }

  get restUrl(): string {
    return `https://127.0.0.1:${this.port}`;
  }

  get wsUrl(): string {
    return `wss://127.0.0.1:${this.port}/api/dostk/websocket`;
  }

  get connectSources(): string {
    return `${this.restUrl} wss://127.0.0.1:${this.port}`;
  }

  liveSockets(): SyntheticSocket[] {
    return this.sockets.filter((socket) => !socket.closed);
  }

  registered(socket: SyntheticSocket): string[] {
    return socket.trnm("REG").flatMap((message) => ((message.data as { type: string[]; item: string[] }[]) ?? []).flatMap((entry) => entry.item.map((item) => `${entry.type[0]}:${item}`))).filter((entry) => !entry.endsWith(":"));
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const socket of this.sockets) socket.close();
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
      this.server.closeAllConnections();
      for (const connection of this.connections) connection.destroy();
    });
  }

  private cors(): Record<string, string> {
    return { "access-control-allow-origin": this.allowedOrigin, "access-control-allow-headers": "api-id, authorization, content-type, cont-yn, next-key", "access-control-expose-headers": "cont-yn, next-key", "access-control-allow-methods": "POST", "access-control-allow-private-network": "true", vary: "Origin" };
  }

  private async rest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.method === "OPTIONS") {
      response.writeHead(204, this.cors());
      response.end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    if (this.stopped || response.destroyed) return;
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { appkey?: string };
    if (request.url !== "/oauth2/token") return this.api(request, response, body as Record<string, string>);
    const appKey = body.appkey ?? "";
    const attempt = (this.attempts.get(appKey) ?? 0) + 1;
    this.attempts.set(appKey, attempt);
    this.tokenRequests.push({ appKey, origin: request.headers.origin, apiId: request.headers["api-id"] as string | undefined, authorization: request.headers.authorization });
    response.writeHead(200, { ...this.cors(), "content-type": "application/json" });
    response.end(this.tokenBody(appKey, attempt));
  }

  private async api(request: IncomingMessage, response: ServerResponse, body: Record<string, string>): Promise<void> {
    const bearer = /^Bearer SYNTH-TOKEN-(.+)-\d+$/.exec(request.headers.authorization ?? "");
    const call: ApiRequest = {
      path: request.url ?? "",
      apiId: String(request.headers["api-id"] ?? ""),
      appKey: bearer?.[1] ?? "",
      body,
      continueKey: request.headers["next-key"] as string | undefined,
      continueFlag: request.headers["cont-yn"] as string | undefined,
    };
    this.apiRequests.push(call);
    const answer = (await this.apiAnswer(call)) ?? this.defaultAnswer(call);
    if (this.stopped || response.destroyed) return;
    if (answer === "hang") return;
    if (answer === "reset") {
      request.socket.destroy();
      return;
    }
    const headers: Record<string, string> = { ...this.cors(), "content-type": "application/json" };
    if (answer.continueKey) {
      headers["cont-yn"] = "Y";
      headers["next-key"] = answer.continueKey;
    }
    response.writeHead(answer.status ?? 200, headers);
    response.end(answer.body);
  }

  private defaultAnswer(call: ApiRequest): ApiAnswer {
    switch (call.apiId) {
      case "ka00001":
        return { body: JSON.stringify({ acctNo: this.accounts[call.appKey] ?? "", return_code: 0, return_msg: "정상" }) };
      case "ka10075":
        return { body: OPEN_PAGE([]) };
      case "kt00007":
        return { body: NO_FILLS };
      case "kt00018":
        return { body: BALANCE_PAGE };
      case "kt00001":
        return { body: FUNDS };
      case "kt00011":
        return { body: BUYING_POWER };
      case "kt00012":
        return { body: CREDIT_BUYING_POWER };
      case "kt20017":
        return { body: CREDIT_ELIGIBLE };
      case "kt10006":
      case "kt10007":
      case "kt10008":
      case "kt10009":
        return { body: ACK_OK("0000999") };
      default:
        return MARKET_REST_API_IDS.has(call.apiId) ? MARKET_REST_UNAVAILABLE : { body: ACK_OK("0000999") };
    }
  }

  private upgrade(request: IncomingMessage, connection: Duplex): void {
    const key = request.headers["sec-websocket-key"];
    if (typeof key !== "string" || request.url !== "/api/dostk/websocket" || request.headers.origin !== this.allowedOrigin) {
      connection.end("HTTP/1.1 400 Bad Request\r\n\r\n");
      return;
    }
    const accept = createHash("sha1").update(key + WEBSOCKET_GUID).digest("base64");
    connection.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    this.sockets.push(new SyntheticSocket(connection, this.sockets.length, (socket, message) => this.answer(socket, message)));
  }

  private answer(socket: SyntheticSocket, message: Record<string, unknown>): void {
    this.onWsMessage?.(message);
    const name = message.trnm;
    if (name === "LOGIN" || name === "REG" || name === "REMOVE") socket.send(JSON.stringify({ trnm: name, return_code: 0, return_msg: "" }));
  }
}

export const tradeFrame = (code: string, price: number, extras: Record<string, string> = {}) => JSON.stringify({ trnm: "REAL", data: [{ type: "0B", item: `${code}_AL`, values: { "20": "093001", "10": `+${price}`, "15": "+7", "13": "700", "11": "0", "9081": "KRX", ...extras } }] });

export const indexFrame = (code: string, level: string, change: string, volume = "250000", hhmmss = "093001") =>
  JSON.stringify({ trnm: "REAL", data: [{ type: "0J", item: code.replace(/^IDX:/, ""), values: { "20": hhmmss, "10": level, "11": change, "12": "+0.50", "15": "+1000", "13": volume } }] });

export const afterHoursFrame = (code: string, hhmmss: string, askQty: number, bidQty: number): string =>
  JSON.stringify({ trnm: "REAL", data: [{ type: "0E", item: `${code}_AL`, values: { "21": hhmmss, "131": String(askQty), "135": String(bidQty) } }] });

export function bookFrame(code: string, midPrice: number): string {
  const values: Record<string, string> = { "21": "093001", "23": "71150", "24": "300", "121": "5100", "125": "4200" };
  for (let depth = 1; depth <= 10; depth += 1) {
    values[String(40 + depth)] = `+${midPrice + depth * 100}`;
    values[String(50 + depth)] = `-${midPrice - (depth - 1) * 100}`;
    values[String(60 + depth)] = String(100 * depth);
    values[String(70 + depth)] = String(10 * depth);
  }
  return JSON.stringify({ trnm: "REAL", data: [{ type: "0D", item: `${code}_AL`, values }] });
}

export interface ExchangeQuantity {
  readonly ask: number;
  readonly bid: number;
}

export interface BookDepthLevel {
  readonly price: number;
  readonly quantity: number;
}

export interface DirectVenueBookOptions {
  readonly item: string;
  readonly asks: readonly BookDepthLevel[];
  readonly bids: readonly BookDepthLevel[];
  readonly totalAsk: number;
  readonly totalBid: number;
  readonly hhmmss?: string;
}

export function directVenueBookFrame({ item, asks, bids, totalAsk, totalBid, hhmmss = "100005" }: DirectVenueBookOptions): string {
  const values: Record<string, string> = {
    "21": hhmmss,
    "23": "0",
    "24": "0",
    "121": String(totalAsk),
    "125": String(totalBid),
  };
  asks.slice(0, 10).forEach((level, index) => {
    const depth = index + 1;
    values[String(40 + depth)] = String(level.price);
    values[String(60 + depth)] = String(level.quantity);
  });
  bids.slice(0, 10).forEach((level, index) => {
    const depth = index + 1;
    values[String(50 + depth)] = String(level.price);
    values[String(70 + depth)] = String(level.quantity);
  });
  return JSON.stringify({ trnm: "REAL", data: [{ type: "0D", item, values }] });
}

export interface SplitExchangeLevel {
  readonly price: number;
  readonly krx: number;
  readonly nxt: number;
}

export interface SplitExchangeBookOptions {
  readonly code: string;
  readonly asks: readonly SplitExchangeLevel[];
  readonly bids: readonly SplitExchangeLevel[];
  readonly totalKrxAsk?: number;
  readonly totalKrxBid?: number;
  readonly totalNxtAsk?: number;
  readonly totalNxtBid?: number;
  readonly hhmmss?: string;
}

export function splitExchangeBookFrame({
  code,
  asks,
  bids,
  totalKrxAsk,
  totalKrxBid,
  totalNxtAsk,
  totalNxtBid,
  hhmmss = "100005",
}: SplitExchangeBookOptions): string {
  const values: Record<string, string> = { "21": hhmmss, "23": "0", "24": "0" };
  const sides = [
    {
      levels: asks.slice(0, 10),
      price: 40,
      combined: 60,
      krx: 6043,
      nxt: 6065,
      totals: ["121", "6064", "6086"] as const,
      explicitKrxTotal: totalKrxAsk,
      explicitNxtTotal: totalNxtAsk,
    },
    {
      levels: bids.slice(0, 10),
      price: 50,
      combined: 70,
      krx: 6053,
      nxt: 6075,
      totals: ["125", "6065", "6087"] as const,
      explicitKrxTotal: totalKrxBid,
      explicitNxtTotal: totalNxtBid,
    },
  ];
  for (const side of sides) {
    let krxSum = 0;
    let nxtSum = 0;
    side.levels.forEach((level, index) => {
      const depth = index + 1;
      values[String(side.price + depth)] = String(level.price);
      values[String(side.combined + depth)] = String(level.krx + level.nxt);
      values[String(side.krx + depth)] = String(level.krx);
      values[String(side.nxt + depth)] = String(level.nxt);
      krxSum += level.krx;
      nxtSum += level.nxt;
    });
    const krxTotal = side.explicitKrxTotal ?? krxSum;
    const nxtTotal = side.explicitNxtTotal ?? nxtSum;
    const [combinedTotalFid, krxTotalFid, nxtTotalFid] = side.totals;
    values[combinedTotalFid] = String(krxTotal + nxtTotal);
    values[krxTotalFid] = String(krxTotal);
    values[nxtTotalFid] = String(nxtTotal);
  }
  return JSON.stringify({ trnm: "REAL", data: [{ type: "0D", item: `${code}_AL`, values }] });
}

export function exchangeBookFrame(code: string, midPrice: number, krx: ExchangeQuantity, nxt: ExchangeQuantity): string {
  const values: Record<string, string> = { "21": "100005", "23": "0", "24": "0" };
  const sides = [
    { price: 40, step: 100, combined: 60, krx: 6043, nxt: 6065, krxQuantity: krx.ask, nxtQuantity: nxt.ask, totals: ["121", "6064", "6086"] },
    { price: 50, step: -100, combined: 70, krx: 6053, nxt: 6075, krxQuantity: krx.bid, nxtQuantity: nxt.bid, totals: ["125", "6065", "6087"] },
  ] as const;
  for (const side of sides) {
    for (let depth = 1; depth <= 10; depth += 1) {
      values[String(side.price + depth)] = String(midPrice + side.step * depth);
      values[String(side.combined + depth)] = String(side.krxQuantity + side.nxtQuantity);
      values[String(side.krx + depth)] = String(side.krxQuantity);
      values[String(side.nxt + depth)] = String(side.nxtQuantity);
    }
    const [combinedTotal, krxTotal, nxtTotal] = side.totals;
    values[combinedTotal] = String(10 * (side.krxQuantity + side.nxtQuantity));
    values[krxTotal] = String(10 * side.krxQuantity);
    values[nxtTotal] = String(10 * side.nxtQuantity);
  }
  return JSON.stringify({ trnm: "REAL", data: [{ type: "0D", item: `${code}_AL`, values }] });
}
