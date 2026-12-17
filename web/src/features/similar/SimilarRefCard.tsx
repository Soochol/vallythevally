import type { RefObject } from "react";
import type { SearchSession } from "../../stores/similar";
import { alignmentLabel, describeFlow, formatDateRange, positionLabel, slope20Label } from "../../stores/similarExplain";
import { TextButton } from "../ui/WindowRows";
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
  const dateText = formatDateRange(reference.start, reference.end);
  const flow = describeFlow(reference.bars, reference.coreStartIndex);
  const isCleanSaved = session.libId !== null && !session.dirty;
  const frameText = [alignmentLabel(reference.frame.alignment), positionLabel(reference.frame.position), slope20Label(reference.frame.slope20)].join(" · ");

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
            {reference.code && <span className="sim-ref-code">{reference.code}</span>}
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
                <TextButton data-testid="similar-prev-search" title="이전 검색으로 되돌아가기" onClick={onSwapHistory}>
                  ↶ 이전 검색
                </TextButton>
              )}
              <button ref={saveRef} type="button" className="btn btn-sm" data-testid="similar-save-btn" title="기준 패턴 저장 (S)" onClick={onOpenSave}>
                {isCleanSaved ? "저장됨" : "저장"}
              </button>
            </span>
          </div>
          <div className="sim-ref-range">
            {dateText ? `${dateText} · ` : ""}
            {reference.barCount}봉
          </div>
          <div className="sim-ref-frame">{frameText}</div>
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
