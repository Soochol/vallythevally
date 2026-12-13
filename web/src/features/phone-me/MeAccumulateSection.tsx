import { EmptyState } from "../phone-ui";

export interface MeAccumulateSectionProps {
  readonly active: boolean;
  readonly onOpenAccumulatePage: () => void;
}

export function MeAccumulateSection({ onOpenAccumulatePage }: MeAccumulateSectionProps) {
  return (
    <div className="phone-me-section-body" data-testid="phone-me-accumulate-section">
      <EmptyState kind="none" title="등록된 모으기 규칙이 없습니다">
        규칙 추가와 편집은 모으기 페이지에서 진행합니다.
      </EmptyState>
      <button type="button" className="phone-me-action-btn" onClick={onOpenAccumulatePage}>
        모으기 페이지에서 편집
      </button>
    </div>
  );
}
