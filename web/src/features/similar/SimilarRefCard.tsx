import type { SearchSession } from "../../stores/similar";
import { alignmentLabel, describeFlow, formatDateRange, positionLabel, slope20Label } from "../../stores/similarExplain";
import { MiniCandles } from "./MiniCandles";

interface SimilarRefCardProps {
  session: SearchSession;
  hasHistory: boolean;
  onSwapHistory: () => void;
  onOpenSave: () => void;
  onFocusRef?: () => void;
}

export function SimilarRefCard({
  session,
  hasHistory,
  onSwapHistory,
  onOpenSave,
  onFocusRef,
}: SimilarRefCardProps) {
  const { reference } = session;
  const dateText = formatDateRange(reference.start, reference.end);
  const flow = describeFlow(reference.bars, reference.coreStartIndex);
  const isCleanSaved = session.libId !== null && !session.dirty;

  return (
    <section className="sim-ref-card" data-testid="similar-ref-card" aria-label="기준 패턴">
      <div className="sim-ref-head">
        <div className="sim-ref-head-left">
          <span className="sim-ref-kicker">기준 패턴</span>
          {session.libName && (
            <span className="sim-lib-pill" data-testid="similar-lib-pill">
              <span className="sim-lib-pill-name">{session.libName}</span>
              {session.dirty && (
                <span className="sim-lib-dirty" data-testid="similar-lib-dirty">
                  ● 변경됨
                </span>
              )}
            </span>
          )}
        </div>
        <div className="sim-ref-actions">
          {hasHistory && (
            <button
              type="button"
              className="sim-btn-ghost"
              data-testid="similar-prev-search"
              onClick={onSwapHistory}
              title="이전 검색으로 되돌아가기"
            >
              ↶ 이전 검색
            </button>
          )}
          <button
            type="button"
            className="sim-btn-subtle"
            data-testid="similar-save-btn"
            onClick={onOpenSave}
            title="기준 패턴 저장 (S)"
          >
            {isCleanSaved ? "저장됨" : "저장"}
          </button>
        </div>
      </div>

      <div
        className="sim-ref-body"
        onClick={onFocusRef}
        role={onFocusRef ? "button" : undefined}
        tabIndex={onFocusRef ? 0 : undefined}
        onKeyDown={onFocusRef ? (e) => { if (e.key === "Enter") onFocusRef(); } : undefined}
      >
        <div className="sim-ref-preview">
          <MiniCandles
            bars={reference.bars}
            coreStartIndex={reference.coreStartIndex}
            width={132}
            height={66}
            variant="ref"
            showMa
            className="sim-ref-svg"
          />
        </div>
        <div className="sim-ref-meta">
          <div className="sim-ref-title">
            <span className="sim-ref-name">{reference.name ?? reference.code ?? "저장 패턴"}</span>
            {reference.code && <span className="sim-ref-code">{reference.code}</span>}
          </div>
          <div className="sim-ref-range">
            {dateText ? `${dateText} · ` : ""}
            {reference.barCount}봉
          </div>
          <div className="sim-ref-pills">
            <span className="sim-pill sim-pill-frame">{alignmentLabel(reference.frame.alignment)}</span>
            <span className="sim-pill">{positionLabel(reference.frame.position)}</span>
            <span className="sim-pill">{slope20Label(reference.frame.slope20)}</span>
          </div>
        </div>
      </div>

      {flow && (
        <div className="sim-ref-flow" data-testid="similar-ref-flow">
          {flow}
        </div>
      )}
    </section>
  );
}
