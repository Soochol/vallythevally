import { type ReactNode, useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import { Link } from "react-router";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useSymbolInfos } from "../../api/queries";
import { direction } from "../../lib/format";
import { whaleBook } from "../../stores/realtime";
import { DataAgeNote } from "../data-age/DataAgeNote";
import { SymbolMark } from "../list/SymbolMark";
import { useInView } from "../market-page/useInView";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { buildWhaleRankingRows, RANK_NOT_PREPARED_TEXT, type RankWhaleRow } from "../phone-rank/rankModel";
import { signedEok } from "../ranking/rankingFormat";
import { formatHomeRankingMetric, HOME_RANKING_LIMIT } from "./homeModel";
import { type HomeRanking, type HomeRankingKind, useHomeRanking } from "./useHomeRanking";

const BOARD_IN_VIEW_MARGIN = "0px";
const subscribeWhaleBook = (onStoreChange: () => void) => whaleBook.subscribe(onStoreChange);
const readWhaleBook = () => whaleBook.getSnapshot();
const identityName = (code: SymbolCode): string => code;

const LIST_TITLE: Record<HomeRankingKind, string> = {
  tradeAmount: "거래대금 상위",
  gainers: "상승률 상위",
  losers: "하락률 상위",
  foreignNetBuy: "외국인 순매수 상위",
  institutionNetBuy: "기관 순매수 상위",
};

function ListFrame({
  list,
  title,
  recordedAt,
  cadence,
  children,
}: {
  list: HomeRankingKind | "whale";
  title: string;
  recordedAt: number | null;
  cadence: "ranking";
  children: ReactNode;
}) {
  return (
    <div className="home-card home-rank-card" data-home-ranking-list={list}>
      <div className="home-card-bar">
        <div className="home-card-title-group">
          <h3 className="home-card-title">{title}</h3>
          {recordedAt !== null && <DataAgeNote recordedAt={recordedAt} cadence={cadence} />}
        </div>
      </div>
      <div className="home-card-content">{children}</div>
    </div>
  );
}

export function RankingList({
  ranking,
  onPick,
  limit = HOME_RANKING_LIMIT,
}: {
  ranking: HomeRanking;
  onPick: (row: RankingRow) => void;
  limit?: number;
}) {
  const { feed, connected, kindOn, kind } = ranking;
  const rows = ranking.rows.slice(0, limit);

  const body = (() => {
    if (!connected) return <EmptyState kind="none" title="시세에 연결되지 않았습니다" />;
    if (!kindOn) return <EmptyState kind="none" title="이 순위는 볼 수 없습니다" />;
    if (feed.page === null && feed.notPrepared) return <EmptyState kind="none" title={RANK_NOT_PREPARED_TEXT} />;
    if (feed.page === null && feed.error !== null) return <ErrorState message="순위를 받지 못했습니다" retry={feed.retry} />;
    if (feed.page === null) return <Skeleton label="순위를 불러오는 중" shape="row" rows={limit} />;
    if (rows.length === 0) return <EmptyState kind="none" title="순위가 비어 있습니다" />;
    return (
      <>
        {feed.failure !== null && (
          <div role="status" className="home-stale-note">
            갱신하지 못했습니다 · 이전 순위를 표시 중입니다
          </div>
        )}
        <ul className="home-rank-list">
          {rows.map((row) => {
            const metric = formatHomeRankingMetric(kind, row);
            return (
              <li key={`${row.rank}-${row.code}`}>
                <button type="button" className="home-rank-row" data-home-symbol={row.code} onClick={() => onPick(row)}>
                  <span className="home-rank-no num">{row.rank}</span>
                  <SymbolMark code={row.code} name={row.name} size="list" />
                  <span className="home-rank-identity">
                    <span className="home-rank-name">{row.name}</span>
                    <span className="home-rank-code num">{row.code}</span>
                  </span>
                  <span className="home-rank-metric">
                    <span className="home-rank-primary num">{metric.primary}</span>
                    {metric.secondary !== null && <span className="home-rank-sub num">{metric.secondary}</span>}
                  </span>
                  <span className="home-rate-chip num" data-tone={metric.rate.tone}>
                    {metric.rate.text}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </>
    );
  })();

  return (
    <ListFrame list={kind} title={LIST_TITLE[kind]} recordedAt={rows.length > 0 ? (feed.page?.fetchedAt ?? null) : null} cadence="ranking">
      {body}
    </ListFrame>
  );
}

function WhaleList({ connected, onPick }: { connected: boolean; onPick: (row: RankWhaleRow) => void }) {
  const snapshot = useSyncExternalStore(subscribeWhaleBook, readWhaleBook, readWhaleBook);
  const base = useMemo(
    () => buildWhaleRankingRows(snapshot.events, snapshot.summaries, identityName).slice(0, HOME_RANKING_LIMIT),
    [snapshot.events, snapshot.summaries],
  );
  const codes = useMemo<readonly SymbolCode[]>(() => base.map((row) => row.code), [base]);
  const infos = useSymbolInfos(codes);
  const rows = useMemo<readonly RankWhaleRow[]>(() => {
    const names = new Map<SymbolCode, string>(infos.map((info) => [info.code, info.name]));
    return base.map((row) => ({ ...row, name: names.get(row.code) ?? row.code }));
  }, [base, infos]);

  const body = (() => {
    if (!connected) return <EmptyState kind="none" title="시세에 연결되지 않았습니다" />;
    if (snapshot.availability === "no_source" && rows.length === 0) {
      return <EmptyState kind="none" title="고래 체결 원천이 연결되지 않았습니다" />;
    }
    if (!snapshot.initialized && snapshot.events.length === 0) {
      return <EmptyState kind="waiting" title="고래 체결을 기다리는 중입니다" />;
    }
    if (snapshot.availability !== "ready" && rows.length === 0) return <EmptyState kind="none" title="실시간 아님" />;
    if (rows.length === 0) return <EmptyState kind="none" title="고래 체결이 없습니다" />;
    return (
      <ul className="home-rank-list">
        {rows.map((row) => {
          const tone = direction(row.netWon);
          return (
            <li key={row.code}>
              <button type="button" className="home-rank-row" data-home-symbol={row.code} onClick={() => onPick(row)}>
                <span className="home-rank-no num">{row.rank}</span>
                <SymbolMark code={row.code} name={row.name} size="list" />
                <span className="home-rank-identity">
                  <span className="home-rank-name">{row.name}</span>
                  <span className="home-rank-code num">{row.code}</span>
                </span>
                <span className="home-rank-metric">
                  <span className="home-rank-primary num" data-tone={tone}>
                    {signedEok(row.netWon)}
                  </span>
                  <span className="home-rank-sub num">
                    매수 {row.buyPct}% · {row.totalCount.toLocaleString("ko-KR")}건
                  </span>
                </span>
                <span className="home-rate-chip num" data-tone={tone}>
                  {tone === "up" ? "매수 우위" : tone === "down" ? "매도 우위" : "균형"}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    );
  })();

  return (
    <ListFrame list="whale" title="고래 체결" recordedAt={rows[0]?.lastAt ?? null} cadence="ranking">
      {body}
    </ListFrame>
  );
}

export function HomeRankingBoard({
  tradeAmount,
  onPickRow,
  onPickWhale,
}: {
  readonly tradeAmount: HomeRanking;
  readonly onPickRow: (row: RankingRow) => void;
  readonly onPickWhale: (row: RankWhaleRow) => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const inView = useInView(ref, { rootMargin: BOARD_IN_VIEW_MARGIN });
  const gainers = useHomeRanking("gainers", !inView);
  const losers = useHomeRanking("losers", !inView);
  const pickRow = useCallback((row: RankingRow) => onPickRow(row), [onPickRow]);

  return (
    <section
      ref={ref}
      className="home-section"
      data-home-section="ranking"
      data-home-ranking-active={inView ? "true" : "false"}
      aria-label="국내 주식"
    >
      <div className="home-section-head">
        <h2 className="home-section-title">국내 주식</h2>
        <Link to="/market?view=breadth" className="home-more-link">
          순위 전체 →
        </Link>
      </div>
      <div className="home-rank-board">
        <RankingList ranking={tradeAmount} onPick={pickRow} />
        <WhaleList connected={tradeAmount.connected} onPick={onPickWhale} />
        <RankingList ranking={gainers} onPick={pickRow} />
        <RankingList ranking={losers} onPick={pickRow} />
      </div>
    </section>
  );
}
