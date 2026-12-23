import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { formatMinuteOfDay, gapJumps, isReplayGap, type ReplayGap, type ReplayView } from "../book-replay/replay";
import type { WindowReplayActions } from "../book-replay/useWindowReplayActions";
import { HistoryEdgeEmpty } from "../history-edge/HistoryEdgeEmpty";
import { EmptyState } from "../overlay/State";

export const REPLAY_GAP_TITLE = "호가 자료가 끊긴 구간입니다";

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
