// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as barsApi from "../../api/bars";
import { ApiRequestError } from "../../api/http";
import type { EngineMarketQuery } from "../../api/directMarketRoute";
import { installDirectMarketCaller } from "../../api/directNews";
import type { NewsArticle } from "../../api/generated/NewsArticle";
import type { NewsItem } from "../../api/generated/NewsItem";
import type { NewsPage } from "../../api/generated/NewsPage";
import { windowId } from "../../layout/kinds";
import { useGroupDateStore } from "../../stores/groupDate";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import type { EngineMarketQueryOutcome } from "../../vault/engine/types";
import { WindowVisibleProvider } from "../workspace/windowVisibility";
import { NewsWindow } from "./NewsWindow";

const NEWS_ID = windowId("news-1");
const CHART_ID = windowId("cell-0");

function makeItem(id: string, title: string, date = "2026-12-18", time = "09:30:00", seq = "0001"): NewsItem {
  return {
    id,
    date,
    time,
    seq,
    pressCode: "01",
    categoryCode: "10",
    pressName: "합성언론",
    title,
    symbols: ["005930"],
    symbolName: "가람전자",
  };
}

function okPage(items: NewsItem[], nextCursor: string | null = null): EngineMarketQueryOutcome {
  const page: NewsPage = { items, nextCursor };
  return { status: "ok", json: JSON.stringify(page) };
}

function okArticle(id: string, bodyHtml: string, pressName: string | null = "합성언론"): EngineMarketQueryOutcome {
  const article: NewsArticle = { id, pressName, title: null, bodyHtml };
  return { status: "ok", json: JSON.stringify(article) };
}

function setKiwoomReady(ready: boolean): void {
  useKeyPresenceStore.setState({
    engine: ready ? "ready" : "off",
    pool: ready ? { type: "running" } : null,
    keys: ready
      ? [
          {
            id: "k1",
            broker: "kiwoom",
            alias: "kw",
            view: { type: "ready" },
            owner: "owned",
            ownerDetail: null,
            account: "1",
            disabled: false,
          },
        ]
      : [],
  });
}

function setupLayout(symbol = "005930", scope?: "symbol" | "all"): void {
  useLayoutStore.getState().load({
    ...DEFAULT_LAYOUT,
    windows: [
      { ...DEFAULT_LAYOUT.windows[0]!, id: CHART_ID, kind: "chart", symbol, period: "D", link: "a" } as (typeof DEFAULT_LAYOUT.windows)[0],
      { id: NEWS_ID, kind: "news", link: "a", ...(scope ? { scope } : {}) },
    ],
  });
  useSelectionStore.setState({ activeCell: CHART_ID });
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("NewsWindow", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  let barsSpy: ReturnType<typeof vi.spyOn>;
  let visibilityState: DocumentVisibilityState = "visible";

  beforeEach(() => {
    installDomShims();
    vi.useFakeTimers({ shouldAdvanceTime: false });
    vi.setSystemTime(new Date("2026-12-18T01:00:00Z"));
    if (typeof HTMLElement.prototype.scrollTo !== "function") {
      HTMLElement.prototype.scrollTo = () => {};
    }
    visibilityState = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibilityState);
    fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected fetch"));
    barsSpy = vi.spyOn(barsApi, "fetchBarsPage").mockResolvedValue({
      symbol: "005930",
      venue: "combined",
      period: "D",
      bars: [],
      current: null,
      nextBefore: null,
      seq: null,
    });
    useGroupDateStore.setState({ dates: {} });
    setKiwoomReady(false);
    setupLayout();
  });

  resetDomAfterEach();

  afterEach(() => {
    installDirectMarketCaller(null);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test("shows key connection prompt when key is absent and makes zero fetch calls", async () => {
    const caller = vi.fn<(_q: EngineMarketQuery) => Promise<EngineMarketQueryOutcome>>();
    installDirectMarketCaller(caller);

    render(<NewsWindow id={NEWS_ID} />);
    await flush();

    expect(screen.getByText("키움 키를 연결하면 뉴스를 볼 수 있습니다")).toBeTruthy();
    expect(screen.getByRole("button", { name: "키 연결" })).toBeTruthy();
    expect(caller).not.toHaveBeenCalled();
    expect(barsSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("shows retry on failure without calling fetch and succeeds on retry", async () => {
    setKiwoomReady(true);
    let attempt = 0;
    installDirectMarketCaller(async () => {
      attempt += 1;
      if (attempt === 1) return { status: "err", reason: "broker_unavailable" };
      return okPage([makeItem("1", "재시도 성공 합성 기사")]);
    });

    render(<NewsWindow id={NEWS_ID} />);
    await flush();

    expect(screen.getByText("뉴스를 불러오지 못했습니다")).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await flush();

    expect(screen.getByText("재시도 성공 합성 기사")).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("ignores stale out-of-order response on symbol switch and preserves selected date", async () => {
    setKiwoomReady(true);
    const first = deferred<EngineMarketQueryOutcome>();
    const second = deferred<EngineMarketQueryOutcome>();
    const past = deferred<EngineMarketQueryOutcome>();
    const seen: EngineMarketQuery[] = [];

    installDirectMarketCaller((query) => {
      seen.push(query);
      if (query.type !== "news_list") return Promise.resolve({ status: "err", reason: "invalid_request" });
      if (query.date === "2026-12-18" && query.symbol === "005930") return first.promise;
      if (query.date === "2026-12-15" && query.symbol === "005930") return past.promise;
      return second.promise;
    });

    render(<NewsWindow id={NEWS_ID} />);
    await flush();

    await act(async () => {
      useGroupDateStore.getState().publishGroupDate("a", "2026-12-15");
    });
    await flush();
    expect(screen.getByTestId("news-date-btn").textContent).toBe("12/15");

    await act(async () => {
      useLayoutStore.getState().setSymbol(CHART_ID, { code: "000660" });
    });
    await flush();
    expect(screen.getByTestId("news-date-btn").textContent).toBe("12/15");

    second.resolve(okPage([makeItem("new-1", "새 종목 합성 기사", "2026-12-15")]));
    await flush();
    expect(screen.getByText("새 종목 합성 기사")).toBeTruthy();

    past.resolve(okPage([makeItem("old-1", "이전 종목 늦은 응답", "2026-12-15")]));
    first.resolve(okPage([makeItem("old-0", "초기 늦은 응답", "2026-12-18")]));
    await flush();

    expect(screen.getByText("새 종목 합성 기사")).toBeTruthy();
    expect(screen.queryByText("이전 종목 늦은 응답")).toBeNull();
    expect(screen.queryByText("초기 늦은 응답")).toBeNull();
    expect(seen.at(-1)).toEqual({ type: "news_list", date: "2026-12-15", symbol: "000660", cursor: null });
  });

  test("fetches article body once and reuses in-memory cache on re-expand", async () => {
    setKiwoomReady(true);
    let articleCalls = 0;
    const item = makeItem("20261218:0001:01:10", "본문 캐시 시험 기사");

    installDirectMarketCaller(async (query) => {
      if (query.type === "news_list") return okPage([item]);
      if (query.type === "news_article") {
        articleCalls += 1;
        return okArticle(item.id, "<p>캐시된 합성 본문</p>");
      }
      return { status: "err", reason: "invalid_request" };
    });

    render(<NewsWindow id={NEWS_ID} />);
    await flush();

    const row = screen.getByRole("button", { name: /본문 캐시 시험 기사/ });
    fireEvent.click(row);
    await flush();
    expect(screen.getByText("캐시된 합성 본문")).toBeTruthy();
    expect(articleCalls).toBe(1);

    fireEvent.click(row);
    expect(screen.queryByText("캐시된 합성 본문")).toBeNull();

    fireEvent.click(row);
    expect(screen.getByText("캐시된 합성 본문")).toBeTruthy();
    expect(articleCalls).toBe(1);
  });

  test("load more passes nextCursor and deduplicates overlapping items", async () => {
    setKiwoomReady(true);
    const cursors: (string | null)[] = [];

    installDirectMarketCaller(async (query) => {
      if (query.type !== "news_list") return { status: "err", reason: "invalid_request" };
      cursors.push(query.cursor);
      if (query.cursor === null) {
        return okPage([makeItem("1", "첫째 기사", "2026-12-18", "10:00:00", "0002")], "k1:cursor-2");
      }
      return okPage([
        makeItem("1", "첫째 기사", "2026-12-18", "10:00:00", "0002"),
        makeItem("2", "둘째 기사", "2026-12-18", "09:00:00", "0001"),
      ]);
    });

    render(<NewsWindow id={NEWS_ID} />);
    await flush();

    fireEvent.click(screen.getByTestId("news-load-more"));
    await flush();

    expect(cursors).toEqual([null, "k1:cursor-2"]);
    expect(screen.getAllByText("첫째 기사")).toHaveLength(1);
    expect(screen.getByText("둘째 기사")).toBeTruthy();
    expect(screen.queryByTestId("news-load-more")).toBeNull();
  });

  test("polls every 30s only when today and visible, and adjusts scrollTop when prepending", async () => {
    setKiwoomReady(true);
    let listCalls = 0;

    installDirectMarketCaller(async (query) => {
      if (query.type !== "news_list") return { status: "err", reason: "invalid_request" };
      listCalls += 1;
      if (listCalls === 1) {
        return okPage([makeItem("1", "기존 합성 기사", "2026-12-18", "09:00:00", "0001")]);
      }
      return okPage([
        makeItem("2", "새로 온 합성 기사", "2026-12-18", "10:00:00", "0002"),
        makeItem("1", "기존 합성 기사", "2026-12-18", "09:00:00", "0001"),
      ]);
    });

    const { rerender } = render(
      <WindowVisibleProvider value={true}>
        <NewsWindow id={NEWS_ID} />
      </WindowVisibleProvider>,
    );
    await flush();
    expect(listCalls).toBe(1);

    const scrollEl = screen.getByTestId("news-scroll");
    let scrollTopValue = 120;
    Object.defineProperty(scrollEl, "scrollTop", {
      configurable: true,
      get: () => scrollTopValue,
      set: (value: number) => {
        scrollTopValue = value;
      },
    });
    Object.defineProperty(scrollEl, "scrollHeight", {
      configurable: true,
      get: () => (scrollEl.textContent?.includes("새로 온 합성 기사") ? 480 : 400),
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    await flush();
    expect(listCalls).toBe(2);
    expect(screen.getByText("새로 온 합성 기사")).toBeTruthy();
    expect(scrollTopValue).toBe(200);

    rerender(
      <WindowVisibleProvider value={false}>
        <NewsWindow id={NEWS_ID} />
      </WindowVisibleProvider>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(listCalls).toBe(2);

    rerender(
      <WindowVisibleProvider value={true}>
        <NewsWindow id={NEWS_ID} />
      </WindowVisibleProvider>,
    );
    visibilityState = "hidden";
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(listCalls).toBe(2);

    visibilityState = "visible";
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      useGroupDateStore.getState().publishGroupDate("a", "2026-12-15");
    });
    await flush();
    const afterPastJump = listCalls;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(listCalls).toBe(afterPastJump);
  });

  test("retries daily bars fetch on 429 retryAt and renders return rate without error", async () => {
    setKiwoomReady(true);
    installDirectMarketCaller(async () => okPage([makeItem("1", "등락률 기사", "2026-12-18")]));
    const limited = () => new ApiRequestError("rate_limited", "한도 초과", { reason: "rate_limited", retryAt: Math.ceil(Date.now() / 1000) + 1 });
    let barCalls = 0;
    barsSpy.mockImplementation(async () => {
      barCalls += 1;
      if (barCalls === 1) throw limited();
      return {
        symbol: "005930",
        venue: "combined",
        period: "D",
        bars: [
          { t: Math.floor(Date.parse("2026-12-17T00:00:00+09:00") / 1000), o: 100, h: 100, l: 100, c: 100, v: 10 },
          { t: Math.floor(Date.parse("2026-12-18T00:00:00+09:00") / 1000), o: 100, h: 110, l: 100, c: 110, v: 10 },
        ],
        current: null,
        nextBefore: null,
        seq: null,
      };
    });

    render(
      <WindowVisibleProvider value={true}>
        <NewsWindow id={NEWS_ID} />
      </WindowVisibleProvider>,
    );
    await flush();
    expect(barCalls).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_500);
    });
    expect(barCalls).toBe(2);
    expect(screen.getByText("+10.00%")).toBeTruthy();
  });
});
