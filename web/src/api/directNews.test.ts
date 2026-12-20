import { afterEach, describe, expect, test, vi } from "vitest";
import { DirectMarketClient, type MarketEngineChannel } from "../feed/direct/marketClient";
import type { EngineReply, EngineSink } from "../feed/enginePort";
import { FakeClock } from "../vault/engine/testkit";
import { fetchNewsArticle, fetchNewsList, newsArticlePath, newsListPath } from "./directNews";
import { installDirectMarketRoute, resetApiSession } from "./http";
import type { NewsArticle } from "./generated/NewsArticle";
import type { NewsPage } from "./generated/NewsPage";
import { useServerModeStore } from "./serverMode";

const SAMPLE_PAGE: NewsPage = {
  items: [
    {
      id: "20261109:0001:01:10",
      date: "2026-11-09",
      time: "09:30:00",
      seq: "0001",
      pressCode: "01",
      categoryCode: "10",
      pressName: "합성언론",
      title: "합성 프론트도어 뉴스",
      symbols: ["005930"],
      symbolName: "가람전자",
    },
  ],
  nextCursor: "next:2",
};

const SAMPLE_ARTICLE: NewsArticle = {
  id: "20261109:0001:01:10",
  pressName: "합성언론",
  title: "합성 프론트도어 뉴스",
  bodyHtml: "<p>합성 본문</p>",
};

class FakeChannel implements MarketEngineChannel {
  private readonly sinks = new Set<EngineSink>();
  private nextId = 1;
  readonly sent: { readonly id: number; readonly message: Record<string, unknown> }[] = [];

  request(message: Record<string, unknown>): number | null {
    const id = this.nextId++;
    this.sent.push({ id, message });
    return id;
  }

  cancelMarketQuery(): void {}

  subscribe(sink: EngineSink): () => void {
    this.sinks.add(sink);
    return () => this.sinks.delete(sink);
  }

  emitReply(reply: EngineReply): void {
    for (const sink of [...this.sinks]) sink.reply?.(reply);
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("directNews", () => {
  afterEach(() => {
    installDirectMarketRoute(null);
    resetApiSession();
    useServerModeStore.setState({ kind: "local", marketClosedToday: null });
    vi.restoreAllMocks();
  });

  test("builds encoded news list and article URLs", () => {
    expect(newsListPath({ date: "2026-11-09", symbol: null, cursor: null })).toBe("/api/news?date=2026-11-09");
    expect(newsListPath({ date: "2026-11-09", symbol: "005930", cursor: null })).toBe("/api/news?date=2026-11-09&symbol=005930");
    expect(newsListPath({ date: "2026-11-09", symbol: "005930", cursor: "p1:a+b" })).toBe(
      "/api/news?date=2026-11-09&symbol=005930&cursor=p1%3Aa%2Bb",
    );
    expect(newsArticlePath({ date: "2026-11-09", seq: "0001", pressCode: "01", categoryCode: "10" })).toBe(
      "/api/news/article?date=2026-11-09&seq=0001&pressCode=01&categoryCode=10",
    );
  });

  test("always fetches news list and article via front-door HTTP even when direct client is usable", async () => {
    const channel = new FakeChannel();
    const clock = new FakeClock();
    const client = new DirectMarketClient(channel, {
      usable: () => true,
      nowSec: () => 1_794_214_800,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    installDirectMarketRoute(client);
    const seenUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      seenUrls.push(url);
      if (url.startsWith("/api/news/article")) return jsonResponse(SAMPLE_ARTICLE);
      return jsonResponse(SAMPLE_PAGE);
    });

    await expect(fetchNewsList({ date: "2026-11-09", symbol: "005930", cursor: "p1" })).resolves.toEqual({
      ok: true,
      data: SAMPLE_PAGE,
    });
    await expect(
      fetchNewsArticle({ date: "2026-11-09", seq: "0001", pressCode: "01", categoryCode: "10" }),
    ).resolves.toEqual({
      ok: true,
      data: SAMPLE_ARTICLE,
    });

    expect(seenUrls).toEqual([
      "/api/news?date=2026-11-09&symbol=005930&cursor=p1",
      "/api/news/article?date=2026-11-09&seq=0001&pressCode=01&categoryCode=10",
    ]);
    expect(channel.sent).toHaveLength(0);
    client.dispose();
  });

  test("rejects malformed payloads and maps HTTP errors and aborts", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    fetchSpy.mockResolvedValueOnce(jsonResponse({ items: "bad", nextCursor: null }));
    await expect(fetchNewsList({ date: "2026-11-09", symbol: null, cursor: null })).resolves.toEqual({
      ok: false,
      cancelled: false,
    });

    fetchSpy.mockResolvedValueOnce(jsonResponse({ id: 123, bodyHtml: "<p>bad</p>" }));
    await expect(
      fetchNewsArticle({ date: "2026-11-09", seq: "1", pressCode: "01", categoryCode: "10" }),
    ).resolves.toEqual({
      ok: false,
      cancelled: false,
    });

    fetchSpy.mockResolvedValueOnce(jsonResponse({ error: { code: "collector_unavailable", message: "down" } }, 503));
    await expect(fetchNewsList({ date: "2026-11-09", symbol: null, cursor: null })).resolves.toEqual({
      ok: false,
      cancelled: false,
    });

    const preAborted = new AbortController();
    preAborted.abort();
    await expect(fetchNewsList({ date: "2026-11-09", symbol: null, cursor: null }, preAborted.signal)).resolves.toEqual({
      ok: false,
      cancelled: true,
    });

    const controller = new AbortController();
    fetchSpy.mockImplementationOnce(async () => {
      controller.abort();
      throw new DOMException("Aborted", "AbortError");
    });
    await expect(fetchNewsList({ date: "2026-11-09", symbol: null, cursor: null }, controller.signal)).resolves.toEqual({
      ok: false,
      cancelled: true,
    });
  });
});
