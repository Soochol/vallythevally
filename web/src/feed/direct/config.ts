export const DIRECT_META = "tikk-direct";

export function readDirectEnabled(doc: Pick<Document, "querySelector"> | null = typeof document === "undefined" ? null : document): boolean {
  return doc?.querySelector<HTMLMetaElement>(`meta[name="${DIRECT_META}"]`)?.content === "on";
}
