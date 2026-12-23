import type { BrokerTransport, TransportRequest } from "./brokerTransport";
import type { EngineHttpCall } from "./types";

export const KIS_BRIDGE_TICKET_HEADER = "x-tikk-bridge-ticket";
export const KIS_BRIDGE_WS_PROTOCOL_PREFIX = "tikk-bridge.";
export const KIS_BRIDGE_PROBE_PATH = "/oauth2/tokenP";

const TICKET_PATTERN = /^[A-Za-z0-9._-]{1,256}$/;
const KIS_ORDER_PATHS: ReadonlySet<string> = new Set([
  "/uapi/domestic-stock/v1/trading/order-cash",
  "/uapi/domestic-stock/v1/trading/order-credit",
  "/uapi/domestic-stock/v1/trading/order-rvsecncl",
]);

export type KisBridgeEnv = "real" | "mock";

export interface KisBridgeConfig {
  readonly port: number;
  readonly ticket: string;
  readonly env?: KisBridgeEnv;
}

export interface KisWsTarget {
  readonly url: string;
  readonly protocols: readonly string[];
}

export function parseKisBridgeConfig(value: unknown): KisBridgeConfig | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { port, ticket, env } = value as { port?: unknown; ticket?: unknown; env?: unknown };
  if (typeof port !== "number" || !Number.isSafeInteger(port) || port < 1 || port > 65535) return null;
  if (typeof ticket !== "string" || !TICKET_PATTERN.test(ticket)) return null;
  if (env !== undefined && env !== "real" && env !== "mock") return null;
  return env === undefined ? { port, ticket } : { port, ticket, env };
}

export function kisBridgeRestUrl(config: KisBridgeConfig, path: string): string {
  const env = config.env ?? "real";
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return `http://127.0.0.1:${config.port}/kis/${env}/rest${normalized}`;
}

export function kisBridgeWsTarget(config: KisBridgeConfig): KisWsTarget {
  const env = config.env ?? "real";
  return {
    url: `ws://127.0.0.1:${config.port}/kis/${env}/ws`,
    protocols: [`${KIS_BRIDGE_WS_PROTOCOL_PREFIX}${config.ticket}`],
  };
}

export function kisBridgeProbeUrl(config: KisBridgeConfig): string {
  return kisBridgeRestUrl(config, KIS_BRIDGE_PROBE_PATH);
}

export function buildKisHttpRequest(config: KisBridgeConfig, call: EngineHttpCall): TransportRequest {
  const method = call.method === "GET" ? "GET" : "POST";
  const headers: Record<string, string> = {
    [KIS_BRIDGE_TICKET_HEADER]: config.ticket,
  };
  for (const header of call.headers ?? []) {
    headers[header.name] = header.value;
  }
  if (method === "POST" && !Object.keys(headers).some((name) => name.toLowerCase() === "content-type")) {
    headers["content-type"] = "application/json;charset=UTF-8";
  }
  return {
    url: kisBridgeRestUrl(config, call.path),
    method,
    headers,
    ...(method === "POST" ? { body: call.body } : {}),
  };
}

export function kisNextPageKey(headers: { get(name: string): string | null } | undefined): string | null {
  const value = headers?.get("tr_cont")?.trim();
  return value ? value : null;
}

export function isKisOrderPath(path: string): boolean {
  const pathname = path.split("?")[0] ?? path;
  return KIS_ORDER_PATHS.has(pathname);
}

export const kisTransport = (config: KisBridgeConfig): BrokerTransport => ({
  request: (call) => buildKisHttpRequest(config, call),
  socket: () => kisBridgeWsTarget(config),
  carriesOrder: isKisOrderPath,
  pagingOf: (headers) => {
    const nextKey = kisNextPageKey(headers);
    return nextKey === null ? {} : { nextKey };
  },
});
