import { useQuery } from "@tanstack/react-query";
import { gatewayRuntime } from "../../gateway/start";
import { fetchRules } from "../../session/accumulate";
import { basisText, cycleText, minuteText } from "../accumulate-page/accumulateModel";
import { EmptyState, ErrorState, Skeleton } from "../phone-ui";

export const ACCUMULATE_RULES_QUERY_KEY = ["accumulate", "rules"] as const;

export interface MeAccumulateSectionProps {
  readonly active: boolean;
  readonly onOpenAccumulatePage: () => void;
}

export function MeAccumulateSection({ active, onOpenAccumulatePage }: MeAccumulateSectionProps) {
  const connected = gatewayRuntime() !== null;
  const rulesQuery = useQuery({
    queryKey: ACCUMULATE_RULES_QUERY_KEY,
    queryFn: () => fetchRules(),
    retry: false,
    enabled: active && connected,
  });
  const editButton = (
    <button type="button" className="phone-me-action-btn" onClick={onOpenAccumulatePage}>
      모으기 페이지에서 편집
    </button>
  );

  if (!connected) {
    return (
      <div className="phone-me-section-body" data-testid="phone-me-accumulate-section">
        <EmptyState kind="none" title="모으기 규칙을 지금 읽을 수 없습니다">
          모으기 페이지에서 규칙을 확인합니다.
        </EmptyState>
        {editButton}
      </div>
    );
  }

  if (rulesQuery.isPending) {
    return (
      <div className="phone-me-section-body" data-testid="phone-me-accumulate-section">
        <Skeleton shape="row" rows={3} />
      </div>
    );
  }

  if (rulesQuery.isError) {
    return (
      <div className="phone-me-section-body" data-testid="phone-me-accumulate-section">
        <ErrorState message="모으기 규칙을 지금 읽을 수 없습니다" retry={() => void rulesQuery.refetch()} />
        {editButton}
      </div>
    );
  }

  const rules = rulesQuery.data;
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
            {rules.map(({ signed: { rule } }) => (
              <li key={rule.id} className="phone-me-list-row phone-me-list-row-static" data-row={rule.id}>
                <span className="phone-me-row-main">
                  <b className="phone-me-row-name">{rule.symbol}</b>
                  <span className="phone-me-row-sub">
                    {cycleText(rule.cycle)} {minuteText(rule.atMinute)}
                  </span>
                </span>
                <span className="phone-me-row-right num">
                  <span className="phone-me-row-val">{basisText(rule)}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {editButton}
    </div>
  );
}
