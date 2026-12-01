export const FEED_HUB_META = "tikk-rt-feed";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function feedHubUrl(content: string | null | undefined): string | null {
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

export function readFeedHubUrl(doc: Pick<Document, "querySelector"> | null = typeof document === "undefined" ? null : document): string | null {
  return feedHubUrl(doc?.querySelector<HTMLMetaElement>(`meta[name="${FEED_HUB_META}"]`)?.content);
}
