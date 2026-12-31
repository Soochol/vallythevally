import { memo, useMemo } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { useLayoutStore } from "../../stores/layout";
import { useSymbolRegularClosed } from "../../stores/marketClosed";
import { resolveReplayPreviousClose } from "../book-replay/replay";
import { useProgramReplay } from "../book-replay/useProgramReplay";
import { useBookReplayEnabled, useWorkspaceReplayCursor } from "../book-replay/useWorkspaceReplayCursor";
import { HistoryEdgeEmpty } from "../history-edge/HistoryEdgeEmpty";
import { NO_SYMBOL_DATA_EDGE } from "../../lib/historyEdge";
import { MarketWindowGate } from "../market-window/MarketWindowGate";
import { MarketSymbolName, useDayQuote } from "../market-window/MarketHead";
import { useShownRejection } from "../market-window/feedStatus";
import { MarketFeedStatusBar } from "../market-window/MarketStatusBar";
import { MAX_SPARK_POINTS, TrendSpark } from "../market-window/TrendSpark";
import { formatQuantity, withSign } from "../market-window/format";
import { useSymbolRowCollapsed } from "../market-window/useSymbolRowCollapsed";
import { ErrorState, EmptyState, Skeleton } from "../overlay/State";
import { useWindowVisible } from "../workspace/windowVisibility";
import { FigureButton, WindowSummary, WindowToolbar } from "../ui/WindowRows";
import { eokFromMillionWon, formatEokAmount, type ProgramRow, trendSparkPoints } from "./program";
import { ProgramTable } from "./ProgramTable";
import { useProgramTape } from "./useProgramTape";

const Summary = memo(function Summary({ windowId, code, latest, trend, collapsed }: { windowId: WindowId; code: SymbolCode; latest: ProgramRow | undefined; trend: readonly number[]; collapsed: boolean }) {
  const unit = useLayoutStore((s) => {
    const win = s.layout.windows.find((w) => w.id === windowId);
    return win?.kind === "program" ? (win.unit ?? "qty") : "qty";
  });
  const setProgramNetUnit = useLayoutStore((s) => s.setProgramNetUnit);
  const net = latest?.netQty ?? 0;
  const amount = eokFromMillionWon(latest?.netAmountMillionWon ?? 0);
  const direction = net > 0 ? "up" : net < 0 ? "down" : "flat";
  const amountDirection = amount > 0 ? "up" : amount < 0 ? "down" : undefined;
  const showAmount = unit === "amount";
  const valueTone = showAmount ? amountDirection : (direction === "flat" ? undefined : direction);
  const points = useMemo(() => trendSparkPoints(trend, MAX_SPARK_POINTS), [trend]);
  const buy = latest?.buyQty ?? 0;
  const sell = latest?.sellQty ?? 0;
  const netText = withSign(net, formatQuantity(Math.abs(net)));
  const amountText = withSign(amount, formatEokAmount(Math.abs(amount)));
  const trendSpark = <TrendSpark points={points} direction={direction} label="순매수 누적 추이" testId="program-trend" />;
  return (
    <>
      {!collapsed && (
        <WindowToolbar
          className="pg-toolbar"
          trailing={trendSpark}
        >
          <MarketSymbolName windowId={windowId} code={code} />
        </WindowToolbar>
      )}
      <WindowSummary buttons className="pg-summary" data-direction={direction} title={`순매수 ${netText}주 (${amountText}) · 매수 ${formatQuantity(buy)}주 · 매도 ${formatQuantity(sell)}주`}>
        <FigureButton
          label="순매수"
          tone={valueTone}
          data-testid="program-net-toggle"
          aria-label={`순매수 ${showAmount ? amountText : `${netText}주`}`}
          aria-pressed={showAmount}
          title={showAmount ? "눌러서 수량 보기" : "눌러서 금액 보기"}
          onClick={() => setProgramNetUnit(windowId, showAmount ? "qty" : "amount")}
        >
          {showAmount ? (
            <span data-testid="program-net-amount" data-dir={amountDirection}>{amountText}</span>
          ) : (
            <><span data-testid="program-net-qty">{netText}</span>주</>
          )}
        </FigureButton>
        <span className="pg-totals">
          <span>매수 <b data-testid="program-buy-qty">{formatQuantity(buy)}</b> · 매도 <b data-testid="program-sell-qty">{formatQuantity(sell)}</b></span>
        </span>
        {collapsed && trendSpark}
      </WindowSummary>
    </>
  );
});

function ProgramBody({ id, code }: { id: WindowId; code: SymbolCode }) {
  const collapsed = useSymbolRowCollapsed(id);
  const windowVisible = useWindowVisible();
  const replayEnabled = useBookReplayEnabled(code, id);
  const cursor = useWorkspaceReplayCursor(code, id);
  const isLive = cursor.kind === "live";
  const liveActive = windowVisible && isLive;
  const replay = useProgramReplay(code, cursor, id);
  const tape = useProgramTape(code, { active: liveActive, older: true });
  const feedClosed = useSymbolRegularClosed(code);
  const rejection = useShownRejection(tape.rejected, feedClosed);
  const { previousClose: livePreviousClose } = useDayQuote(code, "combined");
  const effectivePreviousClose =
    replay.kind === "past"
      ? resolveReplayPreviousClose(replay.previousClose, cursor.kind === "pointed" && cursor.isToday, livePreviousClose)
      : livePreviousClose;

  const statusBar = (
    <MarketFeedStatusBar
      testId="program-status-slot"
      rejection={rejection}
      subject="프로그램"
      replay={replay}
      replayEnabled={replayEnabled}
    />
  );

  if (replay.kind === "none") {
    return (
      <div className="mw-frame pg" data-testid="program-window" data-symbol={code} data-replay="none">
        {!collapsed && <WindowToolbar><MarketSymbolName windowId={id} code={code} /></WindowToolbar>}
        {replay.edge !== undefined ? <HistoryEdgeEmpty edge={replay.edge} /> : <EmptyState title={replay.reason} />}
        {statusBar}
      </div>
    );
  }

  if (replay.kind === "past") {
    if (replay.rowCount === 0) {
      return (
        <div className="mw-frame pg" data-testid="program-window" data-symbol={code} data-replay="past">
          {!collapsed && <WindowToolbar><MarketSymbolName windowId={id} code={code} /></WindowToolbar>}
          <EmptyState
            title={
              replay.venueScope === "krx_archive"
                ? "KRX 아카이브에는 프로그램 매매 데이터가 없습니다"
                : "이 시각까지 프로그램 매매 자료가 없습니다"
            }
          />
          {statusBar}
        </div>
      );
    }
    return (
      <div className="mw-frame pg" data-testid="program-window" data-symbol={code} data-replay="past">
        <Summary windowId={id} code={code} latest={replay.latest} trend={replay.trend} collapsed={collapsed} />
        <ProgramTable lines={replay.lines} previousClose={effectivePreviousClose} />
        {statusBar}
      </div>
    );
  }

  const showData = tape.status === "ready";
  const content = tape.status === "loading" ? <Skeleton label="프로그램 매매 불러오는 중" />
    : tape.status === "failed" ? <ErrorState message="프로그램 매매를 불러오지 못했습니다" retry={tape.retry} />
    : tape.status === "empty" ? <HistoryEdgeEmpty edge={NO_SYMBOL_DATA_EDGE} />
    : <ProgramTable lines={tape.lines} previousClose={effectivePreviousClose} bottom={tape.olderBottom} onMore={tape.loadOlder} droppedLines={tape.droppedLines} />;
  return (
    <div className="mw-frame pg" data-testid="program-window" data-symbol={code}>
      {showData ? <Summary windowId={id} code={code} latest={tape.latest} trend={tape.trend} collapsed={collapsed} /> : !collapsed && <WindowToolbar><MarketSymbolName windowId={id} code={code} /></WindowToolbar>}
      {content}
      {statusBar}
    </div>
  );
}

export function ProgramWindow({ id }: { id: WindowId }) {
  return <MarketWindowGate id={id}>{(code) => <ProgramBody key={code} id={id} code={code} />}</MarketWindowGate>;
}
