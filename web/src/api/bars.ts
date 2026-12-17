import type { BarsPage } from "./generated/BarsPage";
import type { JumpBarsPage } from "./generated/JumpBarsPage";
import type { KstDate } from "./generated/KstDate";
import type { Period } from "./generated/Period";
import type { SymbolCode } from "./generated/SymbolCode";
import type { UnixSeconds } from "./generated/UnixSeconds";
import type { Venue } from "./generated/Venue";
import { effectiveRegularHours } from "./directMarketRoute";
import { originOf, withoutCurrent } from "./savedSource";
import { useOutageStore } from "./outage/outageStore";
import { serverSecondsNow } from "./outage/upstreamOutage";
import { getJson } from "./http";

export { effectiveRegularHours };

/** 칸 하나가 그리는 봉 열. 이것이 바뀌면 시리즈 세대를 올린다(D1). */
export interface SeriesKey {
  symbol: SymbolCode;
  /** 지수면 null이고 요청에 넣지 않는다. 주식은 언제나 보낸다. */
  venue: Venue | null;
  period: Period;
  regularHours?: boolean;
}

export function seriesKeyId(key: SeriesKey): string {
  return `${key.symbol}|${key.venue}|${key.period}|${effectiveRegularHours(key.venue, Boolean(key.regularHours)) ? "R" : "A"}`;
}

export interface BarsQuery extends SeriesKey {
  /** 없으면 최신 페이지. */
  before?: UnixSeconds;
  limit?: number;
}

function noteServed(page: BarsPage): BarsPage {
  const outage = useOutageStore.getState();
  if (originOf(page) === "saved") {
    outage.reportOutage(serverSecondsNow(), null, true);
    return withoutCurrent(page);
  }
  outage.clearOutage();
  outage.noteRecovery();
  return page;
}

type LatestBarsObserver = (q: BarsQuery, page: Promise<BarsPage>) => void;

let latestBarsObserver: LatestBarsObserver | null = null;

export function observeLatestBars(observer: LatestBarsObserver): void {
  latestBarsObserver = observer;
}

/** `GET /api/bars`. 봉은 React Query가 아니라 칸의 컨트롤러가 갖는다(frontend.md §5.2). */
export function fetchBarsPage(q: BarsQuery, signal?: AbortSignal): Promise<BarsPage> {
  const page = requestBarsPage(q, signal);
  if (q.before === undefined) latestBarsObserver?.(q, page);
  return page;
}

async function requestBarsPage(q: BarsQuery, signal?: AbortSignal): Promise<BarsPage> {
  const params = new URLSearchParams({ symbol: q.symbol, period: q.period, limit: String(q.limit ?? 500) });
  if (q.venue !== null) params.set("venue", q.venue);
  if (q.before !== undefined) params.set("before", String(q.before));
  if (effectiveRegularHours(q.venue, Boolean(q.regularHours))) params.set("regular", "1");
  return noteServed(await getJson<BarsPage>(`/api/bars?${params}`, signal));
}

export interface JumpQuery extends BarsQuery {
  date: KstDate;
}

export function fetchJumpPage(q: JumpQuery, signal?: AbortSignal): Promise<JumpBarsPage> {
  const params = new URLSearchParams({ symbol: q.symbol, period: q.period, date: q.date, limit: String(q.limit ?? 500) });
  if (q.venue !== null) params.set("venue", q.venue);
  if (q.before !== undefined) params.set("before", String(q.before));
  if (effectiveRegularHours(q.venue, Boolean(q.regularHours))) params.set("regular", "1");
  return getJson<JumpBarsPage>(`/api/bars/jump?${params}`, signal);
}

export function jumpAsBarsPage(page: JumpBarsPage): BarsPage {
  return { symbol: page.symbol, venue: page.venue, period: page.period, bars: page.bars, current: null, nextBefore: page.nextBefore, seq: null };
}
