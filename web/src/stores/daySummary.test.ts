import { describe, expect, test } from "vitest";
import type { QuoteState } from "../api/generated/contract/QuoteState";
import type { SymbolDaySummary } from "../api/generated/SymbolDaySummary";
import type { HubEvent, StreamRef } from "../feed/protocol";
import { DAY_SUMMARY_AWAITING_TRADES_REFRESH_MS, DAY_SUMMARY_REFRESH_MS, daySummaryRefreshMs, type LiveDay, LiveDays, withLiveQuote } from "./daySummary";

const CODE = "005930";
const AT = Date.parse("2026-11-09T10:00:00+09:00") / 1000;
const MIDNIGHT = Date.parse("2026-11-10T00:00:00+09:00") / 1000;
const summaryOf = (over: Partial<SymbolDaySummary> = {}): SymbolDaySummary => ({ symbol: CODE, venue: "combined", price: 100, previousClose: 90, open: 95, high: 101, low: 94, volume: 10, tradeValueWon: 1_000, t: AT, ...over });
const quoteOf = (over: Partial<QuoteState> = {}): QuoteState => ({ atMs: (AT + 1) * 1000, price: 103, previousClose: 90, open: 95, high: 104, low: 93, volume: 15, tradedWon: 1_500, ...over });

describe("당일 요약에 실시간 시세 얹기", () => {
  test("더 늦은 실시간 값이 현재가·시가·고가·저가·거래량·거래대금을 모두 바꾼다", () => {
    expect(withLiveQuote(summaryOf(), quoteOf())).toEqual(summaryOf({ price: 103, high: 104, low: 93, volume: 15, tradeValueWon: 1_500, t: AT + 1 }));
  });

  test.each([
    ["더 이른 시각", quoteOf({ atMs: (AT - 1) * 1000 })],
    ["같은 초의 적은 거래량", quoteOf({ atMs: AT * 1000 + 900, volume: 9 })],
    ["전날", quoteOf({ atMs: (AT - 86_400) * 1000, volume: 999 })],
  ])("%s의 실시간 값은 늦게 온 조회 답을 되돌리지 않는다", (_label, quote) => {
    expect(withLiveQuote(summaryOf(), quote)).toEqual(summaryOf());
  });

  test("늦게 온 옛 조회 답은 이미 보인 실시간 값을 되돌리지 않는다", () => {
    const quote = quoteOf();
    expect(withLiveQuote(summaryOf({ t: AT - 30, price: 80, volume: 3 }), quote)).toMatchObject({ price: 103, volume: 15, t: AT + 1 });
  });

  test("같은 날 모르는 값 0은 조회 값으로 채운다", () => {
    expect(withLiveQuote(summaryOf(), quoteOf({ previousClose: 0, open: 0, high: 0, low: 0, tradedWon: 0 }))).toEqual(summaryOf({ price: 103, volume: 15, t: AT + 1 }));
  });

  test("날이 바뀌면 전날 값을 섞지 않고 모르는 값은 비운다", () => {
    const nextDay = quoteOf({ atMs: (AT + 86_400) * 1000, previousClose: 0, open: 102, high: 0, low: 0, volume: 2, tradedWon: 0 });
    expect(withLiveQuote(summaryOf(), nextDay)).toEqual(summaryOf({ price: 103, previousClose: null, open: 102, high: null, low: null, volume: 2, tradeValueWon: null, t: AT + 86_400 }));
  });

  test("거래소별 요약에는 통합 시세를 얹지 않는다", () => {
    expect(withLiveQuote(summaryOf({ venue: "krx" }), quoteOf())).toEqual(summaryOf({ venue: "krx" }));
  });
});

describe("당일 요약 조회 주기", () => {
  const live: LiveDay = { quote: quoteOf(), liveSinceMs: 5_000, caughtUp: true };
  const refreshMs = (day: LiveDay, data: SymbolDaySummary | undefined = summaryOf(), dataUpdatedAt = 1_000) => daySummaryRefreshMs({ data, dataUpdatedAt }, day, AT + 5);

  test("실시간이 이어지면 자정까지 묻지 않는다", () => {
    expect(refreshMs(live)).toBe((MIDNIGHT - AT - 5) * 1000);
  });

  test("실시간이 없거나 조회 답이 없으면 5초마다 묻는다", () => {
    expect(refreshMs({ ...live, liveSinceMs: null })).toBe(DAY_SUMMARY_REFRESH_MS);
    expect(daySummaryRefreshMs({ dataUpdatedAt: 0 }, live, AT)).toBe(DAY_SUMMARY_REFRESH_MS);
  });

  test("연결만 되고 시세가 아직 없으면 연결된 뒤의 조회 답을 한 번 받을 때까지 묻는다", () => {
    const quiet: LiveDay = { quote: null, liveSinceMs: 5_000, caughtUp: false };
    expect(refreshMs(quiet, summaryOf(), 4_999)).toBe(DAY_SUMMARY_REFRESH_MS);
    expect(refreshMs(quiet, summaryOf(), 5_000)).toBe((MIDNIGHT - AT - 5) * 1000);
  });

  test("오늘 체결이 아직 없으면 1분마다 묻는다", () => {
    const quiet: LiveDay = { quote: null, liveSinceMs: 0, caughtUp: false };
    expect(refreshMs(quiet, summaryOf({ t: AT - 86_400 }))).toBe(DAY_SUMMARY_AWAITING_TRADES_REFRESH_MS);
    expect(refreshMs(quiet, summaryOf({ t: null }))).toBe(DAY_SUMMARY_AWAITING_TRADES_REFRESH_MS);
  });
});

describe("종목별 실시간 시세 구독", () => {
  const ref: StreamRef = { channel: "quote", venue: "combined", symbol: CODE };
  const frame = (data: QuoteState, kind: "snapshot" | "cache" = "snapshot"): HubEvent => ({ type: "frame", stream: ref, frame: { kind, venue: "combined", symbol: 0, sequence: 1, body: { channel: "quote", data } } });
  const rig = () => {
    const subs: { ref: StreamRef; emit: (event: HubEvent) => void; stopped: boolean }[] = [];
    const source = {
      subscribe: (wanted: StreamRef, emit: (event: HubEvent) => void) => {
        const sub = { ref: wanted, emit, stopped: false };
        subs.push(sub);
        return () => void (sub.stopped = true);
      },
    };
    return { subs, source, days: new LiveDays(() => 7_000) };
  };

  test("여러 창이 봐도 구독은 하나이고 마지막 창이 닫히면 끊되 본 값은 남긴다", () => {
    const { subs, source, days } = rig();
    days.route(source);
    const stops = [days.watch(CODE, () => {}), days.watch(CODE, () => {})];
    expect(subs.map((sub) => sub.ref)).toEqual([ref]);
    subs[0]!.emit(frame(quoteOf()));
    expect(days.read(CODE)).toEqual({ quote: quoteOf(), liveSinceMs: 7_000, caughtUp: true });
    stops[0]!();
    expect(subs[0]!.stopped).toBe(false);
    stops[1]!();
    expect(subs[0]!.stopped).toBe(true);
    expect(days.read(CODE)).toEqual({ quote: quoteOf(), liveSinceMs: null, caughtUp: false });
  });

  test("끊기거나 거절되면 실시간이 아니고, 더 이른 값은 버린다", () => {
    const { subs, source, days } = rig();
    days.route(source);
    days.watch(CODE, () => {});
    const { emit } = subs[0]!;
    emit(frame(quoteOf()));
    emit(frame(quoteOf({ atMs: AT * 1000, price: 1 })));
    expect(days.read(CODE).quote).toEqual(quoteOf());
    emit({ type: "link", stream: ref, live: false, atMs: 0 });
    expect(days.read(CODE).liveSinceMs).toBeNull();
    emit({ type: "link", stream: ref, live: true, atMs: 0 });
    expect(days.read(CODE)).toMatchObject({ liveSinceMs: 7_000, caughtUp: false });
    emit({ type: "rejected", stream: ref, reason: "not_collected" });
    expect(days.read(CODE).liveSinceMs).toBeNull();
  });

  test("보관해 둔 값은 실시간으로 치지 않는다", () => {
    const { subs, source, days } = rig();
    days.route(source);
    days.watch(CODE, () => {});
    subs[0]!.emit(frame(quoteOf(), "cache"));
    expect(days.read(CODE)).toEqual({ quote: quoteOf(), liveSinceMs: null, caughtUp: false });
  });

  test("경로를 바꾸면 보던 종목을 새 경로로 옮긴다", () => {
    const { subs, source, days } = rig();
    days.watch(CODE, () => {});
    expect(subs).toEqual([]);
    days.route(source);
    expect(subs).toHaveLength(1);
    days.route(null);
    expect(subs[0]!.stopped).toBe(true);
  });
});
