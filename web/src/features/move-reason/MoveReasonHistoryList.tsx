import { useInfiniteQuery } from "@tanstack/react-query";
import { type UIEvent, useRef } from "react";
import type { KstDate } from "../../api/generated/KstDate";
import type { MoveReasonHistoryDay } from "../../api/generated/MoveReasonHistoryDay";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { moveReasonHistoryQuery } from "../../session/moveReasons";
import { EmptyState } from "../overlay/State";
import { OverlayScrollbar } from "../ui/OverlayScrollbar";
import { moveReasonHistoryLine } from "./moveReasonModel";

interface Props {
  readonly symbol: SymbolCode;
  readonly today: KstDate;
  readonly shownDate: KstDate | null;
  readonly belowReasons: boolean;
  onPick(day: MoveReasonHistoryDay): void;
}

export function MoveReasonHistoryList({ symbol, today, shownDate, belowReasons, onPick }: Props) {
  const history = useInfiniteQuery(moveReasonHistoryQuery(symbol, today));
  const scroller = useRef<HTMLDivElement>(null);
  const days = history.data?.pages.flatMap((page) => page.days) ?? [];
  const entries = days.flatMap((day) => {
    const line = moveReasonHistoryLine(day, today);
    return line === null ? [] : [{ day, line }];
  });

  if (entries.length === 0) {
    if (belowReasons) return null;
    if (history.isPending) return <EmptyState kind="waiting" title="지난 이유를 받는 중입니다" />;
    if (history.isError) return <EmptyState kind="failed" title="지난 이유를 받지 못했습니다" />;
    return <EmptyState title="지난 이유가 없습니다" />;
  }

  const fetchNearEnd = (event: UIEvent<HTMLDivElement>) => {
    const box = event.currentTarget;
    if (!history.hasNextPage || history.isFetching) return;
    if (box.scrollHeight - box.scrollTop - box.clientHeight > box.clientHeight) return;
    void history.fetchNextPage({ cancelRefetch: false });
  };

  return (
    <section className="move-reason-history" aria-label="지난 이유" data-below-reasons={belowReasons ? "" : undefined}>
      {belowReasons && <div className="move-reason-history-label">지난 이유</div>}
      <div className="move-reason-days-frame">
        <div ref={scroller} className="move-reason-days" data-testid="move-reason-history" onScroll={fetchNearEnd}>
          {entries.map(({ day, line }) => (
            <button
              key={line.date}
              type="button"
              className="pop-item move-reason-day"
              data-testid="move-reason-day"
              data-date={line.date}
              data-selected={line.date === shownDate ? "" : undefined}
              aria-current={line.date === shownDate ? "date" : undefined}
              onClick={() => onPick(day)}
            >
              <span className="move-reason-day-head">
                <span className="font-medium">{line.label}</span>
                <span className={`move-reason-peak ${line.direction === "up" ? "text-up" : "text-down"}`}>최대 {line.peak}</span>
              </span>
              <span className="move-reason-message">{line.message}</span>
            </button>
          ))}
        </div>
        <OverlayScrollbar scroller={scroller} />
      </div>
    </section>
  );
}
