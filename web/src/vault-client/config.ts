import { readDirectEnabled } from "../feed/direct/config";
import { resolveVaultUrl, type ShellHost } from "../shell";

export const VAULT_META = "tikk-vault";

export interface VaultLocation {
  readonly url: string;
  readonly origin: string;
}

export function vaultLocation(content: string | null | undefined, host?: ShellHost | null, directEnabled: boolean = readDirectEnabled()): VaultLocation | null {
  if (!content) return null;
  try {
    const url = new URL(content);
    const local = url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname);
    if (url.protocol !== "https:" && !local) return null;
    const resolved = new URL(resolveVaultUrl(url.toString(), host, directEnabled));
    return { url: resolved.toString(), origin: resolved.origin };
  } catch {
    return null;
  }
}

export function readVaultLocation(
  doc: Pick<Document, "querySelector"> | null = typeof document === "undefined" ? null : document,
  host?: ShellHost | null,
): VaultLocation | null {
  return vaultLocation(doc?.querySelector<HTMLMetaElement>(`meta[name="${VAULT_META}"]`)?.content, host, readDirectEnabled(doc));
}

export const brokerMenuAvailable = (): boolean => readDirectEnabled() && readVaultLocation() !== null;
