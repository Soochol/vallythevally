import type { BrokerTransport, TransportRequest } from "./brokerTransport";
import type { EngineHttpCall } from "./types";

export const TOSS_BRIDGE_TICKET_HEADER = "x-tikk-bridge-ticket";
export const TOSS_BRIDGE_WS_PROTOCOL_PREFIX = "tikk-bridge.";
export const TOSS_BRIDGE_WS_BEARER_PREFIX = "tikk-bearer.";
export const TOSS_BRIDGE_PROBE_PATH = "/oauth2/token";

const TICKET_PATTERN = /^[A-Za-z0-9._-]{1,256}$/;
const TOSS_ORDER_CHANGE_PATH = /^\/api\/v1\/orders\/[^/]+\/(?:modify|cancel)$/;

export interface TossBridgeConfig {
  readonly port: number;
  readonly ticket: string;
}

export interface TossWsTarget {
  readonly url: string;
  readonly protocols: readonly string[];
}

export function parseTossBridgeConfig(value: unknown): TossBridgeConfig | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { port, ticket } = value as { port?: unknown; ticket?: unknown };
  if (typeof port !== "number" || !Number.isSafeInteger(port) || port < 1 || port > 65535) return null;
  if (typeof ticket !== "string" || !TICKET_PATTERN.test(ticket)) return null;
  return { port, ticket };
}

export function tossBridgeRestUrl(config: TossBridgeConfig, path: string): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return `http://127.0.0.1:${config.port}/toss/rest${normalized}`;
}

export function tossBridgeProbeUrl(config: TossBridgeConfig): string {
  return tossBridgeRestUrl(config, TOSS_BRIDGE_PROBE_PATH);
}

export function tossBridgeWsTarget(config: TossBridgeConfig, token: string): TossWsTarget {
  return {
    url: `ws://127.0.0.1:${config.port}/toss/ws`,
    protocols: [
      `${TOSS_BRIDGE_WS_PROTOCOL_PREFIX}${config.ticket}`,
      `${TOSS_BRIDGE_WS_BEARER_PREFIX}${token}`,
    ],
  };
}

export function buildTossHttpRequest(config: TossBridgeConfig, call: EngineHttpCall): TransportRequest {
  const method = call.method === "GET" ? "GET" : "POST";
  const headers: Record<string, string> = {
    [TOSS_BRIDGE_TICKET_HEADER]: config.ticket,
  };
  for (const header of call.headers ?? []) {
    headers[header.name] = header.value;
  }
  if (method === "POST" && !Object.keys(headers).some((name) => name.toLowerCase() === "content-type")) {
    headers["content-type"] = "application/json";
  }
  return {
    url: tossBridgeRestUrl(config, call.path),
    method,
    headers,
    ...(method === "POST" ? { body: call.body } : {}),
  };
}

export function isTossOrderPath(path: string): boolean {
  const pathname = path.split("?")[0] ?? path;
  return pathname === "/api/v1/orders" || TOSS_ORDER_CHANGE_PATH.test(pathname);
}

export const tossTransport = (config: TossBridgeConfig): BrokerTransport => ({
  request: (call) => buildTossHttpRequest(config, call),
  socket: (token) => (token ? tossBridgeWsTarget(config, token) : null),
  carriesOrder: isTossOrderPath,
  pagingOf: () => ({}),
});
