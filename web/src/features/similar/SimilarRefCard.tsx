import type { RefObject } from "react";
import type { SearchSession } from "../../stores/similar";
import { alignmentLabel, alignmentShortLabel, describeFlow, formatRefRange, positionLabel, slope20Label } from "../../stores/similarExplain";
import { UndoIcon } from "../../ui/icons";
import { MiniCandles } from "./MiniCandles";

interface SimilarRefCardProps {
  session: SearchSession;
  hasHistory: boolean;
  onSwapHistory: () => void;
  onOpenSave: () => void;
  onFocusRef?: () => void;
  saveRef: RefObject<HTMLButtonElement | null>;
}

export function SimilarRefCard({
  session,
  hasHistory,
  onSwapHistory,
  onOpenSave,
  onFocusRef,
  saveRef,
}: SimilarRefCardProps) {
  const { reference } = session;
  const summaryText = [
    formatRefRange(reference.start, reference.end),
    `${reference.barCount}봉`,
    alignmentShortLabel(reference.frame.alignment),
    positionLabel(reference.frame.position),
  ]
    .filter((part) => part !== "")
    .join(" · ");
  const flow = describeFlow(reference.bars, reference.coreStartIndex);
  const isCleanSaved = session.libId !== null && !session.dirty;
  const detailTip = [flow, `${alignmentLabel(reference.frame.alignment)} · ${slope20Label(reference.frame.slope20)}`].filter((part) => part !== "").join(" · ");

  return (
    <section className="sim-ref-card" data-testid="similar-ref-card" aria-label="기준 패턴">
      <div
        className="sim-ref-body"
        onClick={(event) => {
          if (!(event.target as HTMLElement).closest("button")) onFocusRef?.();
        }}
      >
        <button type="button" className="sim-ref-preview" aria-label="기준 패턴으로 이동" disabled={onFocusRef === undefined} onClick={onFocusRef}>
          <MiniCandles
            bars={reference.bars}
            coreStartIndex={reference.coreStartIndex}
            width={96}
            height={60}
            showMa
            className="sim-ref-svg"
          />
        </button>
        <div className="sim-ref-meta">
          <div className="sim-ref-title">
            <span className="sim-ref-name">{reference.name ?? reference.code ?? "저장 패턴"}</span>
            {session.libName && (
              <span className="win-tag sim-lib-pill" data-testid="similar-lib-pill">
                <span className="sim-lib-pill-name">{session.libName}</span>
                {session.dirty && (
                  <span className="sim-lib-dirty" data-testid="similar-lib-dirty">
                    ● 변경됨
                  </span>
                )}
              </span>
            )}
            <span className="sim-ref-actions">
              {hasHistory && (
                <button
                  type="button"
                  className="icon-btn"
                  data-testid="similar-prev-search"
                  title="이전 검색으로 되돌아가기"
                  aria-label="이전 검색으로 되돌아가기"
                  onClick={onSwapHistory}
                >
                  <UndoIcon size={14} />
                </button>
              )}
              <button ref={saveRef} type="button" className="btn btn-sm" data-testid="similar-save-btn" title="기준 패턴 저장 (S)" onClick={onOpenSave}>
                {isCleanSaved ? "저장됨" : "저장"}
              </button>
            </span>
          </div>
          <div className="sim-ref-summary" data-testid="similar-ref-summary" title={detailTip}>
            {summaryText}
          </div>
        </div>
      </div>

    </section>
  );
}
