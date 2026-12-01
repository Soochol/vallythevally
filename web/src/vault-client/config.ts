export const VAULT_META = "tikk-vault";

export interface VaultLocation {
  readonly url: string;
  readonly origin: string;
}

export function vaultLocation(content: string | null | undefined): VaultLocation | null {
  if (!content) return null;
  try {
    const url = new URL(content);
    const local = url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname);
    if (url.protocol !== "https:" && !local) return null;
    return { url: url.toString(), origin: url.origin };
  } catch {
    return null;
  }
}

export function readVaultLocation(doc: Pick<Document, "querySelector"> | null = typeof document === "undefined" ? null : document): VaultLocation | null {
  return vaultLocation(doc?.querySelector<HTMLMetaElement>(`meta[name="${VAULT_META}"]`)?.content);
}
