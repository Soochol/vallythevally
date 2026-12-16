import type { SymbolCode } from "../api/generated/SymbolCode";
import type { HubFeed } from "../feed/client";
import type { ExpectedOpening } from "../lib/krxOpening";

export class OpeningExpectedBook {
  private readonly latest = new Map<SymbolCode, ExpectedOpening>();

  constructor(private readonly directFeed: () => Pick<HubFeed, "subscribe"> | null) {}

  get(code: SymbolCode): ExpectedOpening | null {
    return this.latest.get(code) ?? null;
  }

  subscribe(code: SymbolCode, listener: () => void): () => void {
    const feed = this.directFeed();
    if (feed === null) return () => {};
    return feed.subscribe({ channel: "book", venue: "combined", symbol: code }, (event) => {
      if (event.type !== "frame" || event.frame.body.channel !== "book") return;
      const { atMs, expected } = event.frame.body.data;
      if (expected === null || expected.price <= 0) return;
      const t = Math.floor(atMs / 1000);
      const known = this.latest.get(code);
      if (known?.t !== t || known.price !== expected.price) this.latest.set(code, { price: expected.price, t });
      listener();
    });
  }
}
