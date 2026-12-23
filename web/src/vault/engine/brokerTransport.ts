import type { Broker } from "../../api/generated/contract/Broker";
import type { EngineEndpoints } from "./endpoints";
import { kisTransport } from "./kisBridge";
import { kiwoomTransport } from "./kiwoomTransport";
import type { ShellBridges } from "./shellBridges";
import { tossTransport } from "./tossBridge";
import type { EngineHttpCall } from "./types";

export interface TransportRequest {
  readonly url: string;
  readonly method: "GET" | "POST";
  readonly headers: Record<string, string>;
  readonly body?: string;
}

export interface TransportSocket {
  readonly url: string;
  readonly protocols?: readonly string[];
}

export interface AnswerPaging {
  readonly nextKey?: string;
  readonly continuesWithoutKey?: true;
}

export type AnswerHeaders = { get(name: string): string | null } | undefined;

export interface BrokerTransport {
  request(call: EngineHttpCall): TransportRequest;
  socket(token: string | undefined): TransportSocket | null;
  carriesOrder(path: string): boolean;
  pagingOf(headers: AnswerHeaders): AnswerPaging;
}

export type BrokerTransports = Readonly<Record<Broker, BrokerTransport | null>>;

export const brokerTransports = (endpoints: EngineEndpoints, { kis, toss }: ShellBridges): BrokerTransports => ({
  kiwoom: kiwoomTransport(endpoints),
  kis: kis === null ? null : kisTransport(kis),
  toss: toss === null ? null : tossTransport(toss),
});
