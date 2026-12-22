import { useQuery } from "@tanstack/react-query";
import { useMemo, useRef } from "react";
import type { MoveReasonDirection } from "../../api/generated/MoveReasonDirection";
import { usePublicMode } from "../../api/serverMode";
import { moveReasonListQuery } from "../../session/moveReasons";
import { useAccountStore } from "../../stores/account";
import type { SymbolTarget } from "../../stores/layout";
import { SymbolMark } from "../list/SymbolMark";
import { MOVE_REASON_WHY } from "../move-reason/moveReasonModel";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { HomeLoginButton } from "./HomeLoginButton";
import { buildHomeMoveReasonRows, HOME_MOVE_REASON_LIMIT } from "./homeModel";
import { useSeen } from "./useSeen";
import "./homeMoveReasons.css";

const DIRECTIONS: readonly MoveReasonDirection[] = ["up", "down"];

const EMPTY_TITLE: Readonly<Record<MoveReasonDirection, string>> = {
  up: "오늘 오른 이유가 잡힌 종목이 없습니다",
  down: "오늘 내린 이유가 잡힌 종목이 없습니다",
};

function MoveReasonCard({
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
  const title = MOVE_REASON_WHY[direction];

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
          <div role="status" className="home-stale-note">
            갱신하지 못했습니다 · 이전 목록을 표시 중입니다
          </div>
        )}
        <ul className="home-move-reason-list">
          {rows.map((row) => (
            <li key={row.symbol}>
              <button
                type="button"
                className="home-move-reason-row"
                data-home-symbol={row.symbol}
                onClick={() => onPickSymbol({ code: row.symbol, name: row.name })}
              >
                <SymbolMark code={row.symbol} name={row.name} size="list" />
                <span className="home-move-reason-body">
                  <span className="home-move-reason-top">
                    <span className="home-move-reason-name">{row.name}</span>
                    <span className="home-rate-chip num" data-tone={row.direction}>
                      {row.rateText}
                    </span>
                  </span>
                  <span className="home-move-reason-meta">
                    <span className="home-move-reason-summary">
                      <span className="home-move-reason-text">{row.primary.text}</span>
                      {row.primary.kind === "news" && row.primary.press !== null && (
                        <span className="home-move-reason-press">· {row.primary.press}</span>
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
    <div className="home-card home-move-reason-card" data-home-move-reason-list={direction}>
      <div className="home-card-bar">
        <div className="home-card-title-group">
          <h3 className="home-card-title">{title}</h3>
        </div>
      </div>
      <div className="home-card-content">{body}</div>
    </div>
  );
}

export function HomeMoveReasons({ onPickSymbol }: { readonly onPickSymbol: (target: SymbolTarget) => void }) {
  const ref = useRef<HTMLElement>(null);
  const { seen } = useSeen(ref);
  const publicMode = usePublicMode();
  const accountStatus = useAccountStore((s) => s.status);
  const signedOut = accountStatus?.state === "signed_out";
  const queryEnabled = seen && !signedOut && !(publicMode && accountStatus === null);

  return (
    <section ref={ref} className="home-section" data-home-section="move-reasons" aria-label="등락 이유">
      <div className="home-section-head">
        <h2 className="home-section-title">등락 이유</h2>
        <p className="home-section-sub">오늘 크게 움직인 종목과 대표 이유입니다.</p>
      </div>
      {signedOut ? (
        <div className="home-card home-move-reason-gate">
          <EmptyState kind="none" title="로그인하면 오늘의 등락 이유를 볼 수 있습니다">
            <HomeLoginButton className="" />
          </EmptyState>
        </div>
      ) : (
        <div className="home-pair-grid">
          {DIRECTIONS.map((direction) => (
            <MoveReasonCard key={direction} direction={direction} enabled={queryEnabled} onPickSymbol={onPickSymbol} />
          ))}
        </div>
      )}
    </section>
  );
}
