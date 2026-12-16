import { isSecureUrl } from "./engine/endpoints";

export interface VaultConfig {
  readonly direct: true;
  readonly appOrigin: string;
  readonly kiwoomRestUrl?: string;
  readonly kiwoomWsUrl?: string;
  readonly auditUrl?: string;
}

export function parseConfig(value: unknown): VaultConfig | null {
  if (typeof value !== "object" || value === null) return null;
  const { appOrigin, direct, kiwoomRestUrl, kiwoomWsUrl, auditUrl } = value as Record<string, unknown>;
  if (direct !== true || typeof appOrigin !== "string") return null;
  try {
    if (new URL(appOrigin).origin !== appOrigin) return null;
  } catch {
    return null;
  }
  if (
    (kiwoomRestUrl !== undefined && !isSecureUrl(kiwoomRestUrl, "https:")) ||
    (kiwoomWsUrl !== undefined && !isSecureUrl(kiwoomWsUrl, "wss:")) ||
    (auditUrl !== undefined && !isSecureUrl(auditUrl, "https:"))
  ) {
    return null;
  }
  return {
    direct: true,
    appOrigin,
    ...(kiwoomRestUrl === undefined ? {} : { kiwoomRestUrl }),
    ...(kiwoomWsUrl === undefined ? {} : { kiwoomWsUrl }),
    ...(auditUrl === undefined ? {} : { auditUrl: auditUrl.replace(/\/+$/, "") }),
  };
}

export type VaultAccountId = string & { readonly __brand: "VaultAccountId" };

function isVaultAccountId(value: string): value is VaultAccountId {
  return value.length > 0 && value.trim() === value;
}

export function parseVaultAccountId(value: unknown): VaultAccountId | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return isVaultAccountId(trimmed) ? trimmed : null;
}

export async function sessionAccount(config: Pick<VaultConfig, "appOrigin">, fetcher: typeof fetch): Promise<VaultAccountId | null> {
  try {
    const response = await fetcher(`${config.appOrigin}/v1/session`, {
      credentials: "include",
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) return null;
    const view = (await response.json()) as { account?: unknown };
    return parseVaultAccountId(view.account);
  } catch {
    return null;
  }
}
