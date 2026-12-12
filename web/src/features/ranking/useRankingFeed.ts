import { useCallback, useEffect, useRef, useState } from "react";
import type { Ranking } from "../../api/generated/Ranking";
import type { RankingPage } from "../../api/generated/RankingPage";
import type { RankingTrigger } from "../../api/generated/RankingTrigger";
import { ApiRequestError } from "../../api/http";
import { fetchRanking } from "../../api/rankings";
import { serverSecondsNow, shownFailureDetail } from "../../api/outage/upstreamOutage";
import { capRankingPage } from "../../public-mode/rankingPages";

export const REFRESH_MS = 10_000;

interface Feed {
  page: RankingPage | null;
  error: string | null;
  notPrepared: boolean;
  failure: string | null;
  loadingMore: boolean;
  settledAt: number | null;
}

const EMPTY: Feed = { page: null, error: null, notPrepared: false, failure: null, loadingMore: false, settledAt: null };

const NOT_PREPARED_REASON = "미리 만든 조건만 볼 수 있습니다";
const isNotPrepared = (e: unknown) => e instanceof ApiRequestError && e.code === "not_prepared";
export const RANKING_FAILED_TEXT = "순위를 받지 못했습니다";
export const rankingFailureDetail = (e: unknown, now = serverSecondsNow()) => (isNotPrepared(e) ? NOT_PREPARED_REASON : e instanceof ApiRequestError ? shownFailureDetail(e, now) : "잠시 뒤 다시 시도하세요");
const errorTextOf = (e: unknown) => (isNotPrepared(e) ? NOT_PREPARED_REASON : `${RANKING_FAILED_TEXT}. ${rankingFailureDetail(e)}`);

export function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState === "visible");
  useEffect(() => {
    const onChange = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
  return visible;
}

export interface RankingFeed extends Feed {
  more(): void;
  retry(): void;
}

export function useRankingFeed(
  ranking: Ranking,
  enabled: boolean,
  refreshing: boolean,
  onReset: () => void,
  paused = false,
): RankingFeed {
  const [feed, setFeed] = useState<Feed>(EMPTY);
  const latest = useRef(0);
  const loadedKeyRef = useRef<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onResetRef = useRef(onReset);
  onResetRef.current = onReset;
  const current = useRef({ ranking, feed });
  current.current = { ranking, feed };
  const visible = useDocumentVisible();

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const run = useCallback((pages: number, trigger: RankingTrigger) => {
    clearTimer();
    const mine = ++latest.current;
    const asked = current.current.ranking;
    if (trigger === "user") setFeed((f) => (pages > 1 ? { ...f, loadingMore: true } : f.page === null ? { ...f, error: null } : f));
    fetchRanking(asked, pages, trigger).then(
      (page) => {
        if (mine === latest.current) setFeed({ page: capRankingPage(page), error: null, notPrepared: false, failure: null, loadingMore: false, settledAt: Date.now() });
      },
      (e: unknown) => {
        if (mine !== latest.current) return;
        setFeed((f) => (f.page === null ? { ...EMPTY, error: errorTextOf(e), notPrepared: isNotPrepared(e), settledAt: Date.now() } : { ...f, failure: rankingFailureDetail(e), loadingMore: false, settledAt: Date.now() }));
      },
    );
  }, [clearTimer]);

  const key = JSON.stringify(ranking);
  useEffect(() => {
    clearTimer();
    latest.current++;
    loadedKeyRef.current = null;
    setFeed(EMPTY);
    onResetRef.current();
  }, [key, enabled, clearTimer]);

  useEffect(() => {
    if (!enabled || paused) return;
    if (loadedKeyRef.current === key) return;
    loadedKeyRef.current = key;
    run(1, "user");
  }, [key, enabled, paused, run]);

  useEffect(() => {
    clearTimer();
    const { page, loadingMore, settledAt } = feed;
    if (!enabled || paused || !refreshing || !visible || page === null || loadingMore || settledAt === null) return;
    const wait = Math.max(0, REFRESH_MS - (Date.now() - settledAt));
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      run(page.pages, "refresh");
    }, wait);
    return clearTimer;
  }, [enabled, paused, refreshing, visible, feed, run, clearTimer]);

  const more = useCallback(() => {
    const { page, loadingMore } = current.current.feed;
    if (page === null || page.end || page.limited || loadingMore) return;
    run(page.pages + 1, "user");
  }, [run]);
  const retry = useCallback(() => run(current.current.feed.page?.pages ?? 1, "user"), [run]);
  return { ...feed, more, retry };
}
