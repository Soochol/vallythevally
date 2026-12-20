import { describe, expect, test } from "vitest";
import type { Bar } from "../api/generated/Bar";
import type { BookReplayDay } from "../api/generated/BookReplayDay";
import type { BookReplayMeta } from "../api/generated/BookReplayMeta";
import type { BookReplayMinuteCheckpoint } from "../api/generated/BookReplayMinuteCheckpoint";
import { projectTickReplayBars } from "./chartBars";
import type { ReplayEngineFrame } from "./replayEngine";
import { buildReplaySession, buildReplaySessionFromMeta, kstMidnightUnix, type ReplaySession } from "./replayModel";

const DATE = "20261125";
const MIDNIGHT = kstMidnightUnix(DATE);
const COVERED: [number, number][] = [[540, 549]];

const barAt = (minute: number, price: number, volume: number): Bar => ({
  t: MIDNIGHT + minute * 60,
  o: price,
  h: price + 100,
  l: price - 100,
  c: price,
  v: volume,
});

const checkpoint = (minute: number, trade: { price: number; volume: number } | null): BookReplayMinuteCheckpoint => ({
  minute,
  open: trade?.price ?? null,
  high: trade === null ? null : trade.price + 100,
  low: trade === null ? null : trade.price - 100,
  close: trade?.price ?? null,
  volume: trade?.volume ?? 0,
  cumVol: 0,
  cumVal: 0,
  cumBuyQty: 0,
  cumSellQty: 0,
  dayOpen: null,
  dayHigh: null,
  dayLow: null,
  totalAsk: 1_000,
  totalBid: 1_000,
  programNetQty: null,
  programNetAmtMillion: null,
  singlePrice: false,
});

function tickSession(minutes: BookReplayMinuteCheckpoint[], bars1m: readonly Bar[] = []): ReplaySession {
  const meta: BookReplayMeta = {
    symbol: "005930",
    date: DATE,
    coverage: "collected",
    resolution: "tick",
    spanMinutes: 5,
    previousClose: 70_000,
    covered: COVERED,
    gapsMs: [],
    spans: [{ startMinute: 540, bookRows: 10, tradeRows: 3, programRows: 0 }],
    minutes,
  };
  return buildReplaySessionFromMeta({ meta, bars1m, quoteTotals: [], programPoints: [], previousClose: 70_000, symbolKind: "common" });
}

function project(session: ReplaySession, second: number, resolution: "tick" | "minute_only", period: "1m" | "5m" = "1m") {
  const frame = { cursorMs: second * 1_000, resolution, formingBar: null } as ReplayEngineFrame;
  return projectTickReplayBars({ session, frame, period, priorBars: [], regularHoursOnly: false, isArchive: false });
}

describe("체결이 없던 분", () => {
  test("틱 복기의 1분봉은 호가만 들어온 분과 자료가 없는 분에 봉을 만들지 않는다", () => {
    const session = tickSession([
      checkpoint(540, { price: 71_000, volume: 100 }),
      checkpoint(541, null),
      checkpoint(544, { price: 71_500, volume: 50 }),
      checkpoint(545, null),
    ]);
    expect(project(session, 547 * 60, "tick")).toMatchObject({
      bars: [barAt(540, 71_000, 100), barAt(544, 71_500, 50)],
      current: null,
    });
  });

  test("틱 복기의 5분봉은 체결이 없던 분이 있어도 시가·고가·저가·종가·거래량이 같다", () => {
    const session = tickSession([
      checkpoint(540, { price: 71_000, volume: 100 }),
      checkpoint(541, null),
      checkpoint(544, { price: 71_500, volume: 50 }),
    ]);
    expect(project(session, 549 * 60, "tick", "5m")).toMatchObject({
      bars: [{ t: MIDNIGHT + 540 * 60, o: 71_000, h: 71_600, l: 70_900, c: 71_500, v: 150 }],
      current: null,
    });
  });

  test("수집 체결이 없고 분봉에만 거래가 있는 분은 그 분봉의 가격과 거래량을 함께 쓴다", () => {
    const session = tickSession([checkpoint(540, { price: 71_000, volume: 100 }), checkpoint(541, null)], [barAt(541, 71_200, 70)]);
    expect(project(session, 543 * 60, "tick").bars).toEqual([barAt(540, 71_000, 100), barAt(541, 71_200, 70)]);
  });

  test("분 단위 복기의 1분봉도 체결이 없던 분과 그 분의 끝에서 봉을 만들지 않는다", () => {
    const day: BookReplayDay = {
      symbol: "005930",
      date: DATE,
      coverage: "collected",
      previousClose: 70_000,
      covered: COVERED,
      books: [540, 541, 542].map((minute) => ({ minute, asks: [[71_100, 10]], bids: [[71_000, 10]], totalAsk: 10, totalBid: 10 })),
      trades: [[540, 540 * 60 + 5, 71_000, 100]],
    };
    const session = buildReplaySession({ day, bars1m: [], quoteTotals: [], programPoints: [], previousClose: 70_000, symbolKind: "common" });
    expect(project(session, 542 * 60 + 59, "minute_only")).toMatchObject({
      bars: [{ t: MIDNIGHT + 540 * 60, o: 71_000, h: 71_000, l: 71_000, c: 71_000, v: 100 }],
      current: null,
    });
  });
});
