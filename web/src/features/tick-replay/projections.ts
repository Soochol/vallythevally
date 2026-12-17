import type { ReplayVenueScope } from "../../api/generated/ReplayVenueScope";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { ActiveTickReplayState } from "../../stores/replay";
import { REPLAY_REASON, type ReplayGap, type ReplayView } from "../book-replay/replay";
import type { TradesReplayView } from "../book-replay/tradesReplay";
import type { ProgramReplayView } from "../book-replay/useProgramReplay";
import { formatHistoryEdgeLine, type HistoryEdge } from "../../lib/historyEdge";
import type { BookLevel } from "../market-window/ladder";
import type { ProgramLine, ProgramRow } from "../program/program";
import type { ReplayEngineFrame } from "../../replay/replayEngine";
import { kstMidnightUnix, type ReplaySession } from "../../replay/replayModel";
import type { StrengthPoint } from "../../feed/strengthTrend";
import type { TradeRow } from "../../feed/tradeTape";

const MAX_BOOK_REPLAY_TRADES = 10;

const sameMoment = (a: ReplayEngineFrame, b: ReplayEngineFrame): boolean =>
  Math.floor(a.cursorMs / 1_000) === Math.floor(b.cursorMs / 1_000) && a.buffering === b.buffering && a.inGap === b.inGap;

export const sameBookFrame = (a: ReplayEngineFrame, b: ReplayEngineFrame): boolean =>
  sameMoment(a, b)
  && a.ladder === b.ladder
  && a.price === b.price
  && a.dayOpen === b.dayOpen
  && a.dayHigh === b.dayHigh
  && a.dayLow === b.dayLow
  && a.tradesVersion === b.tradesVersion;

export const sameTradesFrame = (a: ReplayEngineFrame, b: ReplayEngineFrame): boolean =>
  sameMoment(a, b) && a.tradesVersion === b.tradesVersion && a.cumVol === b.cumVol && a.strength === b.strength;

export const sameProgramFrame = (a: ReplayEngineFrame, b: ReplayEngineFrame): boolean =>
  sameMoment(a, b)
  && a.price === b.price
  && a.recentProgramRows === b.recentProgramRows
  && a.programTrend === b.programTrend
  && a.programNetQty === b.programNetQty
  && a.programNetAmtMillion === b.programNetAmtMillion
  && a.programBuyQty === b.programBuyQty
  && a.programSellQty === b.programSellQty;

type UnavailableReplay = {
  readonly kind: "none";
  readonly reason: string;
  readonly edge?: HistoryEdge;
};

const SECONDS_PER_MINUTE = 60;

function cursorAt(active: ActiveTickReplayState, frame: ReplayEngineFrame | null): UnixSeconds {
  const dayStart = active.session?.dayStartUnix ?? kstMidnightUnix(active.target.date);
  const second = frame === null ? active.control.activeSecond : Math.floor(frame.cursorMs / 1_000);
  return dayStart + second;
}

function gapAround(session: ReplaySession | null, second: number): ReplayGap | undefined {
  const window = session?.gapWindows.find((candidate) => second >= candidate.startSec && second < candidate.endSec);
  if (window === undefined) return undefined;
  return { startMinute: Math.floor(window.startSec / SECONDS_PER_MINUTE), endMinute: Math.ceil(window.endSec / SECONDS_PER_MINUTE) - 1 };
}

function timedNone(unavailable: UnavailableReplay, active: ActiveTickReplayState, frame: ReplayEngineFrame | null): ReplayView {
  const at = cursorAt(active, frame);
  const gap = frame !== null && frame.inGap ? gapAround(active.session, Math.floor(frame.cursorMs / 1_000)) : undefined;
  return { ...unavailable, at, ...(gap === undefined ? {} : { gap }) };
}

function unavailableView(
  active: ActiveTickReplayState,
  frame: ReplayEngineFrame | null,
  edgeKey: "edge" | "programEdge",
  loadingReason: string,
): UnavailableReplay | null {
  if (active.load.kind === "loading") return { kind: "none", reason: loadingReason };
  if (active.load.kind === "empty") {
    const edge = active.load[edgeKey];
    return { kind: "none", reason: formatHistoryEdgeLine(edge), edge };
  }
  if (active.load.kind === "error") return { kind: "none", reason: active.load.message };
  if (active.session === null || frame === null) return { kind: "none", reason: loadingReason };
  if (frame.buffering) return { kind: "none", reason: loadingReason };
  if (frame.inGap) return { kind: "none", reason: REPLAY_REASON.gap };
  return null;
}

function venueScopeOf(active: ActiveTickReplayState): ReplayVenueScope | undefined {
  return active.isArchive ? "krx_archive" : undefined;
}

function toBookTradeRow(tr: ReplayEngineFrame["recentTrades"][number]): TradeRow {
  return {
    kind: "trade",
    key: tr.key,
    origin: "history",
    secondOfDay: tr.secondOfDay,
    price: tr.price,
    quantity: tr.quantity,
    side: tr.side,
    venue: "combined",
    receivedAt: 0,
  };
}

export function projectTickReplayBook(
  active: ActiveTickReplayState,
  frame: ReplayEngineFrame | null,
): ReplayView {
  const unavailable = unavailableView(active, frame, "edge", REPLAY_REASON.loading);
  if (unavailable !== null) return timedNone(unavailable, active, frame);
  const session = active.session!;
  const currentFrame = frame!;
  const at = session.dayStartUnix + Math.floor(currentFrame.cursorMs / 1_000);

  const asks: BookLevel[] = [];
  const bids: BookLevel[] = [];
  for (const row of currentFrame.ladder.rows) {
    if (row.price === null) continue;
    const level: BookLevel = { price: row.price, quantity: row.quantity, change: row.delta };
    if (row.side === "ask") asks.push(level);
    else bids.push(level);
  }
  asks.sort((a, b) => a.price - b.price);
  bids.sort((a, b) => b.price - a.price);

  if (asks.length === 0 && bids.length === 0) {
    return { kind: "none", reason: REPLAY_REASON.beforeFirstCovered, at };
  }

  return {
    kind: "past",
    at,
    book: {
      t: at,
      asks,
      bids,
      totalAsk: currentFrame.ladder.totalAsk,
      totalBid: currentFrame.ladder.totalBid,
      expected: null,
    },
    lastPrice: currentFrame.price,
    previousClose: session.previousClose,
    dayPrices: { open: currentFrame.dayOpen, high: currentFrame.dayHigh, low: currentFrame.dayLow },
    venueScope: venueScopeOf(active),
    trades: currentFrame.recentTrades.slice(0, MAX_BOOK_REPLAY_TRADES).map(toBookTradeRow),
  };
}

function strengthTrendUntil(session: ReplaySession, frame: ReplayEngineFrame): readonly StrengthPoint[] {
  const cursorSecond = Math.floor(frame.cursorMs / 1_000);
  const trend: StrengthPoint[] = [];
  for (const point of session.minutes) {
    const minuteEnd = point.sec + SECONDS_PER_MINUTE;
    if (minuteEnd > cursorSecond) break;
    if (point.strength !== null) trend.push({ second: minuteEnd - 1, value: point.strength });
  }
  trend.push({ second: cursorSecond, value: frame.strength });
  return trend;
}

export function projectTickReplayTrades(
  active: ActiveTickReplayState,
  frame: ReplayEngineFrame | null,
  minWon: number,
): TradesReplayView {
  const unavailable = unavailableView(active, frame, "edge", REPLAY_REASON.tradesLoading);
  if (unavailable !== null) return unavailable;
  const session = active.session!;
  const currentFrame = frame!;
  const at = session.dayStartUnix + Math.floor(currentFrame.cursorMs / 1_000);
  const venue = active.isArchive ? "krx" : "combined";
  const entries: TradeRow[] = [];
  for (const tr of currentFrame.recentTrades) {
    if (tr.value < minWon) continue;
    entries.push({
      kind: "trade",
      key: tr.key,
      origin: "history",
      secondOfDay: tr.secondOfDay,
      price: tr.price,
      quantity: tr.quantity,
      side: tr.side,
      venue,
      receivedAt: 0,
    });
  }
  return {
    kind: "past",
    at,
    venue,
    venueScope: venueScopeOf(active),
    previousClose: session.previousClose,
    cumVolume: currentFrame.cumVol,
    strength: currentFrame.strength,
    strengthTrend: strengthTrendUntil(session, currentFrame),
    entries,
  };
}

export function projectTickReplayProgram(
  active: ActiveTickReplayState,
  frame: ReplayEngineFrame | null,
): ProgramReplayView {
  const unavailable = unavailableView(active, frame, "programEdge", REPLAY_REASON.programLoading);
  if (unavailable !== null) return unavailable;
  const session = active.session!;
  const currentFrame = frame!;
  const at = session.dayStartUnix + Math.floor(currentFrame.cursorMs / 1_000);

  const ascRows: ProgramRow[] = [];
  for (let i = currentFrame.recentProgramRows.length - 1; i >= 0; i--) {
    const row = currentFrame.recentProgramRows[i]!;
    ascRows.push({
      key: row.key,
      source: "history",
      time: row.time,
      price: row.price,
      netQty: row.netQty,
      netQtyChange: row.netQtyChange,
      netAmountMillionWon: row.netAmountMillionWon,
      buyQty: row.buyQty,
      sellQty: row.sellQty,
    });
  }

  const lines: ProgramLine[] = ascRows.map((row) => ({ kind: "row", row }));
  const latestFromRows = ascRows.at(-1);
  const latest: ProgramRow | undefined =
    currentFrame.programNetQty !== null
      ? {
          key: latestFromRows?.key ?? "tick-program-latest",
          source: "history",
          time: latestFromRows?.time ?? "",
          price: currentFrame.price ?? latestFromRows?.price ?? null,
          netQty: currentFrame.programNetQty,
          netQtyChange: latestFromRows?.netQtyChange ?? 0,
          netAmountMillionWon: currentFrame.programNetAmtMillion ?? latestFromRows?.netAmountMillionWon ?? 0,
          buyQty: currentFrame.programBuyQty ?? latestFromRows?.buyQty ?? Math.max(0, currentFrame.programNetQty),
          sellQty: currentFrame.programSellQty ?? latestFromRows?.sellQty ?? Math.max(0, -currentFrame.programNetQty),
        }
      : latestFromRows;

  return {
    kind: "past",
    at,
    previousClose: session.previousClose,
    venueScope: venueScopeOf(active),
    latest,
    lines,
    trend: currentFrame.programTrend,
    rowCount: ascRows.length > 0 ? ascRows.length : latest !== undefined ? 1 : 0,
  };
}
