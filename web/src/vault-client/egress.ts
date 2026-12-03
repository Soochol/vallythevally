import { readGatewaySocketUrl } from "../gateway/config";
import type { IpToRegister } from "../features/key-wizard/flow";

export interface GatewayEgressInfo {
  readonly ips: readonly string[];
  readonly assignment: "register_all";
}

export function gatewayHttpOrigin(socketUrl: string | null): string | null {
  if (!socketUrl) return null;
  try {
    const url = new URL(socketUrl);
    if (url.protocol === "wss:") return `https://${url.host}`;
    if (url.protocol === "ws:") return `http://${url.host}`;
    return null;
  } catch {
    return null;
  }
}

export function parseGatewayEgress(value: unknown): GatewayEgressInfo | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (record.assignment !== "register_all" || !Array.isArray(record.ips)) return null;
  const ips: string[] = [];
  for (const item of record.ips) {
    if (typeof item !== "string") return null;
    const trimmed = item.trim();
    if (trimmed === "") return null;
    ips.push(trimmed);
  }
  if (ips.length === 0) return null;
  return { ips, assignment: "register_all" };
}

export function readGatewayHttpOrigin(doc?: Pick<Document, "querySelector"> | null): string | null {
  return gatewayHttpOrigin(readGatewaySocketUrl(doc));
}

export async function fetchGatewayEgress(
  gatewayOrigin: string | null = readGatewayHttpOrigin(),
  fetcher: typeof fetch = fetch,
): Promise<IpToRegister> {
  if (!gatewayOrigin) return { kind: "gateway_unavailable" };
  try {
    const response = await fetcher(`${gatewayOrigin}/v1/gateway-egress`, {
      credentials: "omit",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) return { kind: "gateway_unavailable" };
    const parsed = parseGatewayEgress(await response.json());
    if (!parsed) return { kind: "gateway_unavailable" };
    return { kind: "gateway", ips: parsed.ips, assignment: parsed.assignment };
  } catch {
    return { kind: "gateway_unavailable" };
  }
}
