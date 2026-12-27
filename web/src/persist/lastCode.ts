export type LastCode =
  | { readonly kind: "mine"; readonly indicatorId: string }
  | { readonly kind: "builtin"; readonly configId: string; readonly indicator: string };

export const LAST_CODE_KEY = "vally.lastCode";

export function parseLastCode(raw: string | null | undefined): LastCode | null {
  try {
    const { kind, indicatorId, configId, indicator } = (JSON.parse(raw ?? "null") ?? {}) as Record<string, unknown>;
    if (kind === "mine" && typeof indicatorId === "string") return { kind, indicatorId };
    if (kind === "builtin" && typeof configId === "string" && typeof indicator === "string") return { kind, configId, indicator };
    return null;
  } catch {
    return null;
  }
}

export function readLastCode(): LastCode | null {
  try {
    return parseLastCode(globalThis.localStorage?.getItem(LAST_CODE_KEY));
  } catch {
    return null;
  }
}

export function keepLastCode(last: LastCode): void {
  try {
    globalThis.localStorage?.setItem(LAST_CODE_KEY, JSON.stringify(last));
  } catch {
    return;
  }
}
