import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { formatReplayAt } from "../book-replay/ReplayStrip";
import { formatMinuteOfDay, gapJumps, REPLAY_REASON, type ReplayGap, type ReplayView } from "../book-replay/replay";
import type { WindowReplayActions } from "../book-replay/useWindowReplayActions";
import { HistoryEdgeEmpty } from "../history-edge/HistoryEdgeEmpty";
import { EmptyState } from "../overlay/State";

export const REPLAY_GAP_TITLE = "호가 수집이 끊긴 구간입니다";

export interface ReplayHeadTimeView {
  readonly at: UnixSeconds;
  readonly gap: boolean;
}

export function isReplayGap(replay: ReplayView): boolean {
  return replay.kind === "none" && (replay.gap !== undefined || replay.reason === REPLAY_REASON.gap);
}

export function replayHeadTimeOf(replay: ReplayView): ReplayHeadTimeView | null {
  if (replay.kind === "live" || replay.at === null) return null;
  return { at: replay.at, gap: isReplayGap(replay) };
}

export function ReplayHeadTime({ at, gap }: ReplayHeadTimeView) {
  return (
    <span role="columnheader" className="mw-head-time" data-testid="replay-head-time" data-second={at} data-gap={gap ? "" : undefined} title="수집한 호가 · 봉이 끝난 순간">
      {formatReplayAt(at)}
    </span>
  );
}

export function ReplayGapEmpty({ at, gap, actions }: { readonly at: UnixSeconds | null; readonly gap: ReplayGap | undefined; readonly actions: WindowReplayActions | null }) {
  const jumps = at !== null && gap !== undefined ? gapJumps(at, gap) : null;
  return (
    <EmptyState title={REPLAY_GAP_TITLE}>
      {gap !== undefined && (
        <div className="mw-gap" data-testid="replay-gap">
          <p className="mw-gap-range" data-testid="replay-gap-range">{`${formatMinuteOfDay(gap.startMinute)} ~ ${formatMinuteOfDay(gap.endMinute + 1)}`}</p>
          {jumps !== null && actions !== null && (
            <div className="mw-gap-jumps">
              <button type="button" className="btn btn-sm" data-testid="replay-gap-before" onClick={() => actions.jumpTo(jumps.before.at)}>{`${formatMinuteOfDay(jumps.before.minute)} 보기`}</button>
              <button type="button" className="btn btn-sm" data-testid="replay-gap-after" onClick={() => actions.jumpTo(jumps.after.at)}>{`${formatMinuteOfDay(jumps.after.minute)} 보기`}</button>
            </div>
          )}
        </div>
      )}
    </EmptyState>
  );
}

export type ReplayNone = Extract<ReplayView, { kind: "none" }>;

export function ReplayNoneEmpty({ replay, actions }: { readonly replay: ReplayNone; readonly actions: WindowReplayActions | null }) {
  if (isReplayGap(replay)) return <ReplayGapEmpty at={replay.at} gap={replay.gap} actions={actions} />;
  return replay.edge !== undefined ? <HistoryEdgeEmpty edge={replay.edge} /> : <EmptyState title={replay.reason} />;
}
