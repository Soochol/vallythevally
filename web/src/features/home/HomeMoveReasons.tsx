import { useQuery } from "@tanstack/react-query";
import { useMemo, useRef } from "react";
import type { MoveReasonDirection } from "../../api/generated/MoveReasonDirection";
import { usePublicMode } from "../../api/serverMode";
import { moveReasonListQuery } from "../../session/moveReasons";
import { useAccountStore } from "../../stores/account";
import type { SymbolTarget } from "../../stores/layout";
import { SymbolMark } from "../list/SymbolMark";
import { MOVE_REASON_LIST_TITLE } from "../move-reason/moveReasonModel";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { buildHomeMoveReasonRows, HOME_MOVE_REASON_LIMIT } from "./homeModel";
import { useSeen } from "./useSeen";
import "./homeMoveReasons.css";

const DIRECTIONS: readonly MoveReasonDirection[] = ["up", "down"];

const EMPTY_TITLE: Readonly<Record<MoveReasonDirection, string>> = {
  up: "오늘 오른 이유가 잡힌 종목이 없습니다",
  down: "오늘 내린 이유가 잡힌 종목이 없습니다",
};

function MoveReasonColumn({
  direction,
  enabled,
  onPickSymbol,
}: {
  readonly direction: MoveReasonDirection;
  readonly enabled: boolean;
  readonly onPickSymbol: (target: SymbolTarget) => void;
}) {
  const query = useQuery({ ...moveReasonListQuery(direction, HOME_MOVE_REASON_LIMIT), enabled });
  const rows = useMemo(() => buildHomeMoveReasonRows(query.data?.items ?? []), [query.data?.items]);
  const title = MOVE_REASON_LIST_TITLE[direction];

  const body = (() => {
    if (query.data === undefined && enabled && query.isError) {
      return <ErrorState message="등락 이유를 받지 못했습니다" retry={() => void query.refetch()} />;
    }
    if (query.data === undefined) {
      return <Skeleton label={`${title} 불러오는 중`} shape="row" rows={HOME_MOVE_REASON_LIMIT} />;
    }
    if (rows.length === 0) {
      return <EmptyState kind="none" title={EMPTY_TITLE[direction]} />;
    }
    return (
      <>
        {query.isError && (
          <p role="status" className="home-stale-note">
            갱신하지 못했습니다. 이전 목록을 표시 중입니다.
          </p>
        )}
        <ul className="home-move-reason-list">
          {rows.map((row) => (
            <li key={row.symbol}>
              <button
                type="button"
                className="home-move-reason-row"
                data-home-symbol={row.symbol}
                data-opens-chart=""
                onClick={() => onPickSymbol({ code: row.symbol, name: row.name })}
              >
                <SymbolMark code={row.symbol} name={row.name} size="list" />
                <span className="home-move-reason-body">
                  <span className="home-move-reason-top">
                    <span className="home-move-reason-name">{row.name}</span>
                    <span className="home-row-rate num" data-tone={row.direction}>
                      {row.rateText}
                    </span>
                  </span>
                  <span className="home-move-reason-meta">
                    <span className="home-move-reason-summary">
                      <span className="home-move-reason-text">{row.primary.text}</span>
                      {row.primary.kind === "news" && row.primary.press !== null && (
                        <span className="home-move-reason-press">{row.primary.press}</span>
                      )}
                    </span>
                    <span className="home-move-reason-since num">{row.since}</span>
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </>
    );
  })();

  return (
    <div className="home-list" data-home-move-reason-list={direction}>
      <h3 className="home-list-title">{title}</h3>
      {body}
    </div>
  );
}

export function HomeMoveReasons({ onPickSymbol }: { readonly onPickSymbol: (target: SymbolTarget) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const { seen } = useSeen(ref);
  const publicMode = usePublicMode();
  const accountPending = useAccountStore((s) => s.status === null);
  const enabled = seen && !(publicMode && accountPending);

  const rising = useQuery({ ...moveReasonListQuery("up", HOME_MOVE_REASON_LIMIT), enabled });
  const falling = useQuery({ ...moveReasonListQuery("down", HOME_MOVE_REASON_LIMIT), enabled });
  if (rising.data?.items.length === 0 && falling.data?.items.length === 0) return null;

  return (
    <div ref={ref} className="home-columns home-move-reasons" data-columns="two" data-testid="move-reasons">
      {DIRECTIONS.map((direction) => (
        <MoveReasonColumn key={direction} direction={direction} enabled={enabled} onPickSymbol={onPickSymbol} />
      ))}
    </div>
  );
}
