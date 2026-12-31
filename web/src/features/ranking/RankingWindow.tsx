import { WindowHeadOr } from "../workspace/windowHeadSlot";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Ranking } from "../../api/generated/Ranking";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { touchWindow } from "../../stores/activeWindow";
import { useFeedLink, useMarketSource } from "../../stores/kiwoomLink";
import { useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { LivePauseButton, LiveStatus } from "../ui/LiveStatus";
import { adaptRanking, FEED_UNAVAILABLE_TEXT, feedMarkOf, rankingKindOn } from "../status/marketFeed";
import { neutralBrokerName } from "../../lib/brokers";
import { openSystemSettings } from "../system-settings/open";
import { useLiveGate, useWindowVisible } from "../workspace/windowVisibility";
import { useIsVisitor } from "../../stores/persist";
import { IndexIntradayIcon } from "../../ui/icons";
import { useElementSize } from "../heatmap-page/useElementSize";
import { Segmented } from "../ui/Segmented";
import { WatchDayContext } from "../watch/dayContext";
import { useWatchDay } from "../watch/useWatchDay";
import { RankingFlowContext } from "./rankingContext";
import { hasRankingFlow } from "./rankingFlow";
import { RankingFlowView } from "./RankingFlowView";
import { RankingPicker } from "./RankingPicker";
import { type RankingView, useRankingView, useRankingViewStore } from "./rankingView";
import { useRankingFlow } from "./useRankingFlow";
import { RankingTable } from "./RankingTable";
import { choiceLabel, VENUE_LABEL } from "./rankingChoices";
import { createRankingActiveRowStore, useRankingKeys } from "./rankingKeys";
import { FeedConnectGate } from "../market-window/MarketWindowGate";
import { useRankingFeed } from "./useRankingFeed";
import "./ranking.css";
import { linkUserText } from "../status/linkText";

const NOT_PREPARED_NOTICE = "미리 만든 조건만 볼 수 있습니다";
export const UNLISTED_NOTICE = "차트로 열 수 없는 종목입니다";

const EMPTY_ROWS: readonly RankingRow[] = [];

function useWindowRanking(id: WindowId): Ranking | null {
  return useLayoutStore((s) => {
    const window = s.layout.windows.find((w) => w.id === id);
    return window?.kind === "ranking" ? window.ranking : null;
  });
}

const VIEW_WORDS_WIDTH = 340;
const VIEW_OPTIONS = [
  { value: "list", label: "목록" },
  { value: "flow", label: "순위 흐름" },
] as const satisfies readonly { value: RankingView["mode"]; label: string }[];

function RankingViewSwitch({ id, mode, narrow }: { readonly id: WindowId; readonly mode: RankingView["mode"]; readonly narrow: boolean }) {
  const show = useRankingViewStore((s) => s.show);
  if (!narrow) return <Segmented label="순위 보기" options={VIEW_OPTIONS} value={mode} size="xs" onChange={(next) => show(id, next)} />;
  const flowing = mode === "flow";
  return (
    <button
      type="button"
      className={`btn-ghost btn-sm h-[var(--ctl-s)] flex-none rounded-m ${flowing ? "bg-accent-soft text-text" : ""}`}
      title="순위 흐름"
      aria-label="순위 흐름"
      aria-pressed={flowing}
      onClick={() => show(id, flowing ? "list" : "flow")}
    >
      <IndexIntradayIcon size={14} />
    </button>
  );
}

const EMPTY_FOOT_TEXT = "받은 순위가 없습니다";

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
  const feedActive = connected && kindOn;
  const windowVisible = useWindowVisible();
  const [stopped, setStopped] = useState(false);
  const live = useLiveGate(!stopped);
  const scroller = useRef<HTMLDivElement>(null);
  const activeRow = useMemo(() => createRankingActiveRowStore(id), [id]);
  useLayoutEffect(() => activeRow.connect(), [activeRow]);
  const resetKey = useMemo(() => `${feedActive ? "1" : "0"}:${JSON.stringify(ranking)}`, [feedActive, ranking]);
  const feed = useRankingFeed(ranking, feedActive, !stopped, () => {
    activeRow.reset();
    if (scroller.current) scroller.current.scrollTop = 0;
  });
  const rows = feedActive ? (feed.page?.rows ?? EMPTY_ROWS) : EMPTY_ROWS;
  const body = useRef<HTMLDivElement>(null);
  const { w } = useElementSize(body);
  const view = useRankingView(id);
  const lined = !useIsVisitor();
  const flowable = lined && hasRankingFlow(ranking);
  const flowing = flowable && view.mode === "flow";
  const codes = useMemo(() => rows.flatMap((row) => (row.listed ? row.code : [])), [rows]);
  const day = useWatchDay(codes, lined && live, "venue" in ranking ? ranking.venue : "combined");
  const flow = useRankingFlow(ranking, lined && live && rows.length > 0);
  const showFlow = useCallback((code: SymbolCode) => useRankingViewStore.getState().show(id, "flow", code), [id]);
  useRankingKeys({
    enabled: windowVisible && !flowing,
    sender: id,
    rows,
    scroller,
    activeRow,
    resetKey,
    unlistedNotice: UNLISTED_NOTICE,
  });
  const change = (next: Ranking) => useLayoutStore.getState().setWindowRanking(id, next);
  useEffect(() => {
    if (!kindOn) return;
    const adapted = adaptRanking(source, ranking, choiceLabel);
    if (adapted.changes.length === 0) return;
    useLayoutStore.getState().setWindowRanking(id, adapted.ranking);
    useSelectionStore.getState().showToast(`지금 시세에서는 고를 수 없는 값이라 ${adapted.changes.join(", ")}`);
  }, [source, ranking, kindOn, id]);
  const choose = useCallback((row: Pick<RankingRow, "code" | "name" | "listed">) => {
    activeRow.commit(queryClient, row, UNLISTED_NOTICE);
  }, [queryClient, activeRow]);
  const { page } = feed;
  const mark = page === null ? null : feedMarkOf(source, page.source);
  const sourceLabel = [mark === null ? null : neutralBrokerName(mark), "venue" in ranking ? VENUE_LABEL[ranking.venue] : null].filter((part) => part !== null).join(" · ");
  return (
    <div className="rk-window" data-testid="ranking-window" data-ranking={ranking.kind} onFocusCapture={() => touchWindow(id)}>
      <div className="rk-bar">
        <WindowHeadOr windowId={id} slot="title"><RankingPicker ranking={ranking} onChange={change} /></WindowHeadOr>
        <WindowHeadOr windowId={id} slot="info">
          {mark !== null && <span className="rk-mark" data-testid="ranking-source-mark" title={`이 순위는 ${neutralBrokerName(mark)}에서 받았습니다`}>{neutralBrokerName(mark)}</span>}
          <LiveStatus
            fetchedAt={page?.fetchedAt ?? null}
            cadence="ranking"
            failure={feed.failure}
            loading={feedActive && ((page === null && feed.error === null && !feed.notPrepared) || feed.loadingMore)}
            live={connected && live}
            stopped={stopped}
            loadingLabel="순위를 받는 중"
            statusTestId="ranking-status"
            dotTestId="ranking-live"
            quiet
          />
        </WindowHeadOr>
        <WindowHeadOr windowId={id} slot="inline">
          <LivePauseButton stopped={stopped} onToggle={() => setStopped(!stopped)} />
          {flowable && <RankingViewSwitch id={id} mode={view.mode} narrow={w > 0 && w < VIEW_WORDS_WIDTH} />}
        </WindowHeadOr>
      </div>
      <div ref={body} className="rk-body">
        {!connected ? (
          <FeedConnectGate message={linkUserText(link)} />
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
        ) : flowing ? (
          flow === null ? <EmptyState title="오늘의 순위 흐름이 아직 없습니다" /> : <RankingFlowView ranking={ranking} rows={page.rows} flow={flow} spotlight={view.spotlight} activeRow={activeRow} onChoose={choose} />
        ) : (
          <WatchDayContext value={day}>
            <RankingFlowContext value={flow}>
              <RankingTable windowId={id} ranking={ranking} rows={page.rows} activeRow={activeRow} lined={lined} onChoose={choose} onShowFlow={flowable ? showFlow : undefined} onNearEnd={feed.more} scroller={scroller} />
            </RankingFlowContext>
          </WatchDayContext>
        )}
      </div>
      {feedActive && page !== null && (
        <footer className="rk-foot" data-testid="ranking-foot">
          <span className="rk-source" title={sourceLabel || undefined} data-testid={page.end && page.rows.length > 0 ? "ranking-end" : undefined}>
            {page.rows.length === 0 ? EMPTY_FOOT_TEXT : page.end ? `모두 ${page.rows.length}종목` : `${page.rows[page.rows.length - 1]?.rank ?? 0}위까지`}
          </span>
          {page.hidden > 0 && <span className="rk-hidden" data-testid="ranking-hidden" title={`목록에 없거나 뺀 종목 ${page.hidden}개`}>{`뺀 종목 ${page.hidden}`}</span>}
          {feed.failure !== null && <span className="rk-failure" role="status" data-testid="ranking-failure">받지 못함 · {feed.failure}</span>}
          <span className="rk-grow" />
          {page.rows.length === 0 || page.end ? null : page.limited ? (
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
