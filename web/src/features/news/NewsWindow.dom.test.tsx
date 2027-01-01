// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as barsApi from "../../api/bars";
import { ApiRequestError, installDirectMarketRoute } from "../../api/http";
import type { NewsArticle } from "../../api/generated/NewsArticle";
import type { NewsItem } from "../../api/generated/NewsItem";
import type { NewsScope } from "../../api/generated/NewsScope";
import type { NewsPage } from "../../api/generated/NewsPage";
import { windowId } from "../../layout/kinds";
import { useGroupDateStore } from "../../stores/groupDate";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function pageResponse(items: NewsItem[], nextCursor: string | null = null): Response {
  const page: NewsPage = { items, nextCursor };
  return jsonResponse(page);
}

function articleResponse(id: string, bodyHtml: string, pressName: string | null = "합성언론"): Response {
  const article: NewsArticle = { id, pressName, title: null, bodyHtml };
  return jsonResponse(article);
}

function setKiwoomReady(ready: boolean): void {
  useKeyPresenceStore.setState({
    vault: ready ? { type: "keys", count: 1 } : { type: "unknown" },
    engine: ready ? "ready" : "off",
    pool: ready ? { type: "running" } : null,
    appOnlyAccounts: [],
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

function setupLayout(symbol = "005930", scope?: NewsScope): void {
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
    installDirectMarketRoute(null);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test("loads list, pagination, symbol switch, and sanitized article via front door", async () => {
    setupLayout("005930", "related");
    const seenUrls: string[] = [];
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
      const rawUrl = String(input);
      seenUrls.push(rawUrl);
      const url = new URL(rawUrl, "http://local.invalid");
      if (url.pathname === "/api/news/article") {
        return articleResponse(
          "20261218:0001:01:10",
          '<script>alert(1)</script><img src="https://evil.example/x.png" onerror="alert(2)"><a href="https://ad.example">광고</a><style>.x{color:red}</style><p>안전 본문</p><table><tr><td>셀1</td></tr></table>',
          "합성통신",
        );
      }
      if (url.searchParams.get("symbol") === "000660") {
        return pageResponse([makeItem("other-1", "다른 종목 프론트도어 기사", "2026-12-18", "11:00:00", "0003")]);
      }
      if (url.searchParams.get("cursor") === "fd:cursor-2") {
        return pageResponse([
          makeItem("20261218:0001:01:10", "프론트도어 첫 기사", "2026-12-18", "10:00:00", "0001"),
          makeItem("20261218:0002:01:10", "프론트도어 둘째 기사", "2026-12-18", "09:00:00", "0002"),
        ]);
      }
      return pageResponse(
        [makeItem("20261218:0001:01:10", "프론트도어 첫 기사", "2026-12-18", "10:00:00", "0001")],
        "fd:cursor-2",
      );
    });

    render(<NewsWindow id={NEWS_ID} />);
    await flush();

    expect(screen.getByText("프론트도어 첫 기사")).toBeTruthy();

    fireEvent.click(screen.getByTestId("news-load-more"));
    await flush();
    expect(screen.getAllByText("프론트도어 첫 기사")).toHaveLength(1);
    expect(screen.getByText("프론트도어 둘째 기사")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /프론트도어 첫 기사/ }));
    await flush();
    const body = document.querySelector(".news-body");
    expect(body?.textContent).toContain("안전 본문");
    expect(body?.querySelector("table td")?.textContent).toBe("셀1");
    expect(body?.querySelectorAll("script, img, a, style")).toHaveLength(0);

    await act(async () => {
      useLayoutStore.getState().setSymbol(CHART_ID, { code: "000660" });
    });
    await flush();
    expect(screen.getByText("다른 종목 프론트도어 기사")).toBeTruthy();

    expect(seenUrls).toEqual([
      "/api/news?date=2026-12-18&symbol=005930",
      "/api/news?date=2026-12-18&symbol=005930&cursor=fd%3Acursor-2",
      "/api/news/article?date=2026-12-18&seq=0001&pressCode=01&categoryCode=10",
      "/api/news?date=2026-12-18&symbol=000660",
    ]);
  });

  test("fetches news from front door even when Kiwoom key is ready", async () => {
    setKiwoomReady(true);
    const directSpy = vi.fn(async () => null);
    installDirectMarketRoute({ tryFetch: directSpy });
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://local.invalid");
      if (url.pathname === "/api/news/article") return articleResponse("k1", "<p>공용 본문</p>");
      return pageResponse([makeItem("k1", "키움 사용자도 공용 뉴스")]);
    });

    render(<NewsWindow id={NEWS_ID} />);
    await flush();

    expect(screen.getByText("키움 사용자도 공용 뉴스")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /키움 사용자도 공용 뉴스/ }));
    await flush();
    expect(screen.getByText("공용 본문")).toBeTruthy();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  test("shows retry on failure and succeeds on retry", async () => {
    let attempt = 0;
    fetchSpy.mockImplementation(async () => {
      attempt += 1;
      if (attempt === 1) return jsonResponse({ error: { code: "kiwoom_unavailable", message: "down" } }, 503);
      return pageResponse([makeItem("1", "재시도 성공 합성 기사")]);
    });

    render(<NewsWindow id={NEWS_ID} />);
    await flush();

    expect(screen.getByText("뉴스를 불러오지 못했습니다")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await flush();

    expect(screen.getByText("재시도 성공 합성 기사")).toBeTruthy();
    expect(attempt).toBe(2);
  });

  test("ignores stale out-of-order response on symbol switch and preserves selected date", async () => {
    const first = deferred<Response>();
    const second = deferred<Response>();
    const past = deferred<Response>();
    const seen: string[] = [];

    fetchSpy.mockImplementation((input: RequestInfo | URL) => {
      const rawUrl = String(input);
      seen.push(rawUrl);
      const url = new URL(rawUrl, "http://local.invalid");
      if (url.searchParams.get("date") === "2026-12-18" && url.searchParams.get("symbol") === "005930") return first.promise;
      if (url.searchParams.get("date") === "2026-12-15" && url.searchParams.get("symbol") === "005930") return past.promise;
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

    second.resolve(pageResponse([makeItem("new-1", "새 종목 합성 기사", "2026-12-15")]));
    await flush();
    expect(screen.getByText("새 종목 합성 기사")).toBeTruthy();

    past.resolve(pageResponse([makeItem("old-1", "이전 종목 늦은 응답", "2026-12-15")]));
    first.resolve(pageResponse([makeItem("old-0", "초기 늦은 응답", "2026-12-18")]));
    await flush();

    expect(screen.getByText("새 종목 합성 기사")).toBeTruthy();
    expect(screen.queryByText("이전 종목 늦은 응답")).toBeNull();
    expect(screen.queryByText("초기 늦은 응답")).toBeNull();
    expect(seen.at(-1)).toBe("/api/news?date=2026-12-15&symbol=000660");
  });

  test("fetches article body once and reuses in-memory cache on re-expand", async () => {
    let articleCalls = 0;
    const item = makeItem("20261218:0001:01:10", "본문 캐시 시험 기사");

    fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://local.invalid");
      if (url.pathname === "/api/news/article") {
        articleCalls += 1;
        return articleResponse(item.id, "<p>캐시된 합성 본문</p>");
      }
      return pageResponse([item]);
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
    const cursors: (string | null)[] = [];

    fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://local.invalid");
      const cursor = url.searchParams.get("cursor");
      cursors.push(cursor);
      if (cursor === null) {
        return pageResponse([makeItem("1", "첫째 기사", "2026-12-18", "10:00:00", "0002")], "0:cursor-2");
      }
      return pageResponse([
        makeItem("1", "첫째 기사", "2026-12-18", "10:00:00", "0002"),
        makeItem("2", "둘째 기사", "2026-12-18", "09:00:00", "0001"),
      ]);
    });

    render(<NewsWindow id={NEWS_ID} />);
    await flush();

    fireEvent.click(screen.getByTestId("news-load-more"));
    await flush();

    expect(cursors).toEqual([null, "0:cursor-2"]);
    expect(screen.getAllByText("첫째 기사")).toHaveLength(1);
    expect(screen.getByText("둘째 기사")).toBeTruthy();
    expect(screen.queryByTestId("news-load-more")).toBeNull();
  });

  test("polls every 30s only when today and visible, and adjusts scrollTop when prepending", async () => {
    let listCalls = 0;

    fetchSpy.mockImplementation(async () => {
      listCalls += 1;
      if (listCalls === 1) {
        return pageResponse([makeItem("1", "기존 합성 기사", "2026-12-18", "09:00:00", "0001")]);
      }
      return pageResponse([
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
    fetchSpy.mockImplementation(async () => pageResponse([makeItem("1", "등락률 기사", "2026-12-18")]));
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

  test("종목 범위는 순위표를 빼고 같은 소식을 묶으며, 관련 범위는 받은 그대로 보인다", async () => {
    fetchSpy.mockImplementation(async () =>
      pageResponse([
        makeItem("4", "코스닥 상승률 상위 50종목", "2026-12-18", "12:00:00", "0004"),
        makeItem("3", "가람전자, 양자내성암호 웹 보안 기술 특허 등록", "2026-12-18", "11:00:00", "0003"),
        makeItem("2", "가람전자, 배당 확대 검토", "2026-12-18", "10:00:00", "0002"),
        makeItem("1", "가람전자, 양자내성암호 웹 암호화 기술 특허 등록", "2026-12-18", "09:00:00", "0001"),
      ]),
    );
    render(<NewsWindow id={NEWS_ID} />);
    await flush();
    const titles = () => [...document.querySelectorAll(".news-row-title")].map((title) => title.textContent);
    expect(titles()).toEqual(["가람전자, 배당 확대 검토", "가람전자, 양자내성암호 웹 암호화 기술 특허 등록"]);
    expect(screen.getByText("합성언론 외 1건")).toBeTruthy();

    await act(async () => {
      useLayoutStore.getState().setNewsScope(NEWS_ID, "related");
    });
    expect(titles()).toHaveLength(4);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  test("걸러서 몇 줄 남지 않으면 이전 뉴스를 두 쪽까지만 더 받는다", async () => {
    let calls = 0;
    fetchSpy.mockImplementation(async () => {
      calls += 1;
      const from = calls * 100;
      return pageResponse(Array.from({ length: 20 }, (_, index) => makeItem(String(from + index), "인기검색 20종목", "2026-12-18", "09:00:00", String(from + index))), `c:${calls}`);
    });
    render(<NewsWindow id={NEWS_ID} />);
    for (let step = 0; step < 6; step += 1) await flush();
    expect(calls).toBe(3);
    expect(screen.getByText(/만 다룬 기사가 없습니다/)).toBeTruthy();
  });
});
