import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Ranking } from "../../api/generated/Ranking";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { WindowId } from "../../layout/kinds";
import { touchWindow } from "../../stores/activeWindow";
import { useFeedLink, useMarketSource } from "../../stores/kiwoomLink";
import { useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { createRowPreviewStore } from "../list/listKeys";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { LiveStatus } from "../ui/LiveStatus";
import { adaptRanking, brokerShortName, FEED_UNAVAILABLE_TEXT, feedMarkOf, rankingKindOn } from "../status/marketFeed";
import { openSystemSettings } from "../system-settings/open";
import { useWindowVisible } from "../workspace/windowVisibility";
import { RankingHead } from "./RankingConditions";
import { RankingTable } from "./RankingTable";
import { choiceLabel, KIWOOM_TR, VENUE_LABEL } from "./rankingChoices";
import {
  commitRankingRow,
  createActiveRankingRowStore,
  createLocalRankingSelectionStore,
  openRankingRowInCell,
  rankingActiveCode,
  syncRankingActiveRows,
  useRankingKeys,
} from "./rankingKeys";
import { FeedConnectGate } from "../market-window/MarketWindowGate";
import { useDocumentVisible, useRankingFeed } from "./useRankingFeed";
import "./ranking.css";

export const NOT_PREPARED_NOTICE = "미리 만든 조건만 볼 수 있습니다";
export const UNLISTED_NOTICE = "차트로 열 수 없는 종목입니다";

const EMPTY_ROWS: readonly RankingRow[] = [];

function useWindowRanking(id: WindowId): Ranking | null {
  return useLayoutStore((s) => {
    const window = s.layout.windows.find((w) => w.id === id);
    return window?.kind === "ranking" ? window.ranking : null;
  });
}

export function RankingWindow({ id }: { id: WindowId }) {
  const ranking = useWindowRanking(id);
  if (ranking === null) return null;
  return <RankingBody id={id} ranking={ranking} />;
}

function RankingBody({ id, ranking }: { id: WindowId; ranking: Ranking }) {
  const queryClient = useQueryClient();
  const link = useFeedLink();
  const connected = link === null || link.state === "connected";
  const source = useMarketSource();
  const kindOn = rankingKindOn(source, ranking.kind);
  const windowVisible = useWindowVisible();
  const [stopped, setStopped] = useState(false);
  const visible = useDocumentVisible();
  const scroller = useRef<HTMLDivElement>(null);
  const preview = useMemo(() => createRowPreviewStore(), []);
  const selection = useMemo(() => createLocalRankingSelectionStore(), []);
  const activeRow = useMemo(() => createActiveRankingRowStore(rankingActiveCode(id, preview.get(), selection.get())), []);
  useLayoutEffect(() => syncRankingActiveRows(activeRow, id, preview, selection), [activeRow, id, preview, selection]);
  const resetKey = useMemo(() => JSON.stringify(ranking), [ranking]);
  const feed = useRankingFeed(ranking, connected && kindOn, !stopped, () => {
    preview.set(null);
    selection.set(null);
    if (scroller.current) scroller.current.scrollTop = 0;
  });
  const rows = feed.page?.rows ?? EMPTY_ROWS;
  useRankingKeys({
    enabled: windowVisible,
    sender: id,
    rows,
    scroller,
    preview,
    selection,
    resetKey,
    unlistedNotice: UNLISTED_NOTICE,
  });
  const change = (next: Ranking) => useLayoutStore.getState().setWindowRanking(id, next);
  useEffect(() => {
    if (!kindOn) return;
    const adapted = adaptRanking(source, ranking, choiceLabel);
    if (adapted.changes.length === 0) return;
    useLayoutStore.getState().setWindowRanking(id, adapted.ranking);
    useSelectionStore.getState().showToast(`한투로 받을 때는 고를 수 없는 값이라 ${adapted.changes.join(", ")}`);
  }, [source, ranking, kindOn, id]);
  const choose = useCallback((row: RankingRow) => {
    commitRankingRow(queryClient, id, row, selection, UNLISTED_NOTICE);
  }, [queryClient, id, selection]);
  const openInCell = useCallback((row: RankingRow) => {
    openRankingRowInCell(queryClient, id, row, selection, UNLISTED_NOTICE);
  }, [queryClient, id, selection]);
  const { page } = feed;
  const mark = page === null ? null : feedMarkOf(source, page.source);
  return (
    <div className="rk-window" data-testid="ranking-window" data-ranking={ranking.kind} onFocusCapture={() => touchWindow(id)}>
      <RankingHead
        ranking={ranking}
        onChange={change}
        status={<>
          {mark !== null && <span className="rk-mark" data-testid="ranking-source-mark" title={`이 순위는 ${brokerShortName(mark)}에서 받았습니다`}>{brokerShortName(mark)}</span>}
          <LiveStatus
            fetchedAt={page?.fetchedAt ?? null}
            cadence="ranking"
            failure={feed.failure}
            loading={connected && kindOn && ((page === null && feed.error === null && !feed.notPrepared) || feed.loadingMore)}
            live={connected && !stopped && visible}
            stopped={stopped}
            loadingLabel="순위를 받는 중"
            statusTestId="ranking-status"
            dotTestId="ranking-live"
            onToggle={() => setStopped(!stopped)}
          />
        </>}
      />
      <div className="rk-body">
        {!connected ? (
          <FeedConnectGate message={link?.message} />
        ) : !kindOn ? (
          <div className="ui-state" data-testid="ranking-unavailable">
            <p>{FEED_UNAVAILABLE_TEXT}</p>
            <button type="button" className="btn" onClick={() => openSystemSettings("kiwoom")}>시스템 설정 이어가기</button>
          </div>
        ) : page === null && feed.notPrepared ? (
          <EmptyState title={NOT_PREPARED_NOTICE} />
        ) : page === null && feed.error !== null ? (
          <ErrorState message={feed.error} retry={feed.retry} />
        ) : page === null ? (
          <Skeleton label="순위를 받는 중" rows={8} />
        ) : page.rows.length === 0 ? (
          <EmptyState title="순위가 비어 있습니다" />
        ) : (
          <RankingTable ranking={ranking} rows={page.rows} activeRow={activeRow} onChoose={choose} onOpenInCell={openInCell} onNearEnd={feed.more} scroller={scroller} />
        )}
      </div>
      {connected && kindOn && page !== null && (
        <footer className="rk-foot" data-testid="ranking-foot">
          <span className="rk-source" title={`${page.source === "kiwoom" ? `키움 ${KIWOOM_TR[ranking.kind]}` : brokerShortName(page.source)}${"venue" in ranking ? ` · ${VENUE_LABEL[ranking.venue]}` : ""}`}>
            {`${page.rows[page.rows.length - 1]?.rank ?? 0}위까지`}
          </span>
          {page.hidden > 0 && <span className="rk-hidden" data-testid="ranking-hidden" title={`목록에 없거나 뺀 종목 ${page.hidden}개`}>{`뺀 종목 ${page.hidden}`}</span>}
          {feed.failure !== null && <span className="rk-failure" role="status" data-testid="ranking-failure">받지 못했습니다 · {feed.failure}</span>}
          <span className="rk-grow" />
          {page.end ? (
            <span className="rk-foot-note" data-testid="ranking-end" title={`마지막 순위입니다 · 모두 ${page.rows.length}종목`}>마지막 순위입니다 · 모두 {page.rows.length}종목</span>
          ) : page.limited ? (
            <span className="rk-foot-note" data-testid="ranking-limited" title={`한 창에서는 ${page.rows.length}위까지만 받습니다`}>한 창에서는 {page.rows.length}위까지만 받습니다</span>
          ) : (
            <button type="button" className="btn btn-sm" data-testid="ranking-more" disabled={feed.loadingMore} aria-busy={feed.loadingMore} onClick={feed.more}>
              {feed.loadingMore ? "받는 중…" : "더 보기"}
            </button>
          )}
        </footer>
      )}
    </div>
  );
}
