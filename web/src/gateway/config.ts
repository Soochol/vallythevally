export const GATEWAY_META = "tikk-gw";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function gatewaySocketUrl(content: string | null | undefined): string | null {
  if (!content) return null;
  let url: URL;
  try {
    url = new URL(content);
  } catch {
    return null;
  }
  const allowed = url.protocol === "wss:" || (url.protocol === "ws:" && LOOPBACK.has(url.hostname));
  if (!allowed || url.search !== "" || url.hash !== "") return null;
  return url.toString();
}

export function readGatewaySocketUrl(doc: Pick<Document, "querySelector"> | null = typeof document === "undefined" ? null : document): string | null {
  return gatewaySocketUrl(doc?.querySelector<HTMLMetaElement>(`meta[name="${GATEWAY_META}"]`)?.content);
}
