export const KIWOOM_REST_URL = "https://api.kiwoom.com";
export const KIWOOM_WS_URL = "wss://api.kiwoom.com:10000/api/dostk/websocket";

export interface EngineEndpoints {
  readonly restUrl: string;
  readonly wsUrl: string;
}

export const DEFAULT_ENDPOINTS: EngineEndpoints = { restUrl: KIWOOM_REST_URL, wsUrl: KIWOOM_WS_URL };

export function overrideEndpoints(restUrl: string | undefined, wsUrl: string | undefined): EngineEndpoints {
  return { restUrl: (restUrl ?? KIWOOM_REST_URL).replace(/\/+$/, ""), wsUrl: wsUrl ?? KIWOOM_WS_URL };
}

export function isSecureUrl(value: unknown, protocol: "https:" | "wss:"): value is string {
  if (typeof value !== "string") return false;
  try {
    return new URL(value).protocol === protocol;
  } catch {
    return false;
  }
}

export function parseEndpoints(value: unknown): EngineEndpoints | null {
  if (typeof value !== "object" || value === null) return null;
  const { restUrl, wsUrl } = value as Record<string, unknown>;
  return isSecureUrl(restUrl, "https:") && isSecureUrl(wsUrl, "wss:") ? { restUrl: restUrl.replace(/\/+$/, ""), wsUrl } : null;
}
