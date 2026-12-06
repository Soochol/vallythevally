import { usePublicMode } from "../../public-mode/serverMode";
import {
  formatBasis,
  formatCycle,
  formatNextRunDateTime,
  formatWon,
} from "../accumulate-page/accumulateModel";
import { useAccumulateOverview } from "../accumulate-page/useAccumulateData";
import { Badge, EmptyState, ErrorState, Skeleton } from "../phone-ui";

export interface MeAccumulateSectionProps {
  readonly active: boolean;
  readonly onOpenAccumulatePage: () => void;
}

export function MeAccumulateSection({ active, onOpenAccumulatePage }: MeAccumulateSectionProps) {
  const publicMode = usePublicMode();
  const overviewQuery = useAccumulateOverview(!publicMode && active);

  if (publicMode) {
    return (
      <div className="phone-me-section-body" data-testid="phone-me-accumulate-section">
        <EmptyState kind="none" title="이 기기에서는 모으기를 볼 수 없습니다">
          개인 엔진에 연결된 기기에서 모으기 규칙을 확인합니다.
        </EmptyState>
      </div>
    );
  }

  if (overviewQuery.isPending && overviewQuery.data === undefined) {
    return (
      <div className="phone-me-section-body" data-testid="phone-me-accumulate-section">
        <Skeleton shape="row" rows={3} />
      </div>
    );
  }

  if (overviewQuery.isError && overviewQuery.data === undefined) {
    return (
      <div className="phone-me-section-body" data-testid="phone-me-accumulate-section">
        <ErrorState message="모으기 규칙을 불러오지 못했습니다" retry={() => void overviewQuery.refetch()} />
      </div>
    );
  }

  const rules = overviewQuery.data?.rules ?? [];
  const paused = overviewQuery.data?.settings.paused ?? false;

  return (
    <div className="phone-me-section-body" data-testid="phone-me-accumulate-section">
      {rules.length === 0 ? (
        <EmptyState kind="none" title="등록된 모으기 규칙이 없습니다">
          규칙 추가와 편집은 모으기 페이지에서 진행합니다.
        </EmptyState>
      ) : (
        <section className="phone-me-block" aria-label="모으기 규칙 요약">
          <div className="phone-me-block-head">
            <h2 className="phone-me-block-title">모으기 규칙</h2>
            <span className="phone-me-block-sub">{rules.length}건 · 읽기 전용</span>
          </div>
          <ul className="phone-me-list">
            {rules.map((rule) => (
              <li key={rule.id} className="phone-me-list-row phone-me-list-row-static" data-row={rule.id}>
                <span className="phone-me-row-main">
                  <b className="phone-me-row-name">{rule.symbolName ?? rule.code}</b>
                  <span className="phone-me-row-sub">
                    {formatCycle(rule)} · 다음 {formatNextRunDateTime(rule.nextRunAt, paused)}
                  </span>
                </span>
                <span className="phone-me-row-right num">
                  <span className="phone-me-row-val">{formatBasis(rule)}</span>
                  <span className="phone-me-row-sub">
                    누적 {formatWon(rule.totalQuantity)}주 ·{" "}
                    <Badge tone={rule.enabled ? "success" : "neutral"}>{rule.enabled ? "켜짐" : "멈춤"}</Badge>
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <button type="button" className="phone-me-action-btn" onClick={onOpenAccumulatePage}>
        모으기 페이지에서 편집
      </button>
    </div>
  );
}
