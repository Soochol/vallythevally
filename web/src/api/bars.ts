import type { BarsPage } from "./generated/BarsPage";
import type { JumpBarsPage } from "./generated/JumpBarsPage";
import type { KstDate } from "./generated/KstDate";
import type { Period } from "./generated/Period";
import type { SymbolCode } from "./generated/SymbolCode";
import type { UnixSeconds } from "./generated/UnixSeconds";
import type { Venue } from "./generated/Venue";
import { originOf, withoutCurrent } from "../features/grid/savedSource";
import { useOutageStore } from "../features/status/outageStore";
import { isUpstreamMaintenance, serverSecondsNow } from "../features/status/upstreamOutage";
import { ApiRequestError, getJson } from "./http";

/** 칸 하나가 그리는 봉 열. 이것이 바뀌면 시리즈 세대를 올린다(D1). */
export interface SeriesKey {
  symbol: SymbolCode;
  /** 지수면 null이고 요청에 넣지 않는다. 주식은 언제나 보낸다. */
  venue: Venue | null;
  period: Period;
}

export interface BarsQuery extends SeriesKey {
  /** 없으면 최신 페이지. */
  before?: UnixSeconds;
  limit?: number;
}

type BarsFallback = (q: BarsQuery) => Promise<BarsPage> | null;

let userKeyBars: BarsFallback | null = null;

export function setUserKeyBars(fallback: BarsFallback | null): void {
  userKeyBars = fallback;
}

function userKeyFallbackFor(error: unknown, q: BarsQuery): Promise<BarsPage> | null {
  if (!(error instanceof ApiRequestError) || error.code !== "kiwoom_unavailable") return null;
  if (error.reason === "rate_limited" || error.reason === "account_read_limit" || isUpstreamMaintenance(error)) return null;
  return userKeyBars?.(q) ?? null;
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

async function settleUserKey(fallback: Promise<BarsPage>): Promise<BarsPage> {
  try {
    return noteServed(await fallback);
  } catch (error) {
    if (error instanceof ApiRequestError && isUpstreamMaintenance(error)) useOutageStore.getState().reportOutage(serverSecondsNow(), error.retryAt);
    throw error;
  }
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
  try {
    return noteServed(await getJson<BarsPage>(`/api/bars?${params}`, signal));
  } catch (error) {
    const fallback = userKeyFallbackFor(error, q);
    if (!fallback) throw error;
    return settleUserKey(fallback);
  }
}

export interface JumpQuery extends BarsQuery {
  date: KstDate;
}

export function fetchJumpPage(q: JumpQuery, signal?: AbortSignal): Promise<JumpBarsPage> {
  const params = new URLSearchParams({ symbol: q.symbol, period: q.period, date: q.date, limit: String(q.limit ?? 500) });
  if (q.venue !== null) params.set("venue", q.venue);
  if (q.before !== undefined) params.set("before", String(q.before));
  return getJson<JumpBarsPage>(`/api/bars/jump?${params}`, signal);
}

export function jumpAsBarsPage(page: JumpBarsPage): BarsPage {
  return { symbol: page.symbol, venue: page.venue, period: page.period, bars: page.bars, current: null, nextBefore: page.nextBefore, seq: null };
}
