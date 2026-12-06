import { useQuery } from "@tanstack/react-query";
import type { StrategySummary } from "../../api/generated/StrategySummary";
import { fetchStrategies } from "../../api/strategies";
import { EmptyState, ErrorState, Skeleton } from "../phone-ui";

export interface MeBacktestSectionProps {
  readonly active: boolean;
  readonly onOpenBacktestPage: () => void;
}

function formatRunPercent(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return `${(value * 100).toFixed(1)}%`;
}

function formatLastRunMeta(summary: StrategySummary): string {
  const run = summary.lastRun;
  if (run === null) return "실행 기록 없음";
  return `연 ${formatRunPercent(run.cagr)} · 낙폭 ${formatRunPercent(-run.maxDrawdown)} · 거래 ${run.trades.toLocaleString("ko-KR")}건`;
}

export function MeBacktestSection({ active, onOpenBacktestPage }: MeBacktestSectionProps) {
  const query = useQuery({
    queryKey: ["strategies", "list"],
    queryFn: ({ signal }) => fetchStrategies(signal),
    enabled: active,
    staleTime: 30_000,
  });

  if (query.isPending && query.data === undefined) {
    return (
      <div className="phone-me-section-body" data-testid="phone-me-backtest-section">
        <Skeleton shape="row" rows={3} />
      </div>
    );
  }

  if (query.isError && query.data === undefined) {
    return (
      <div className="phone-me-section-body" data-testid="phone-me-backtest-section">
        <ErrorState message="저장한 전략을 불러오지 못했습니다" retry={() => void query.refetch()} />
      </div>
    );
  }

  const strategies = query.data ?? [];

  return (
    <div className="phone-me-section-body" data-testid="phone-me-backtest-section">
      {strategies.length === 0 ? (
        <EmptyState kind="none" title="저장한 전략이 없습니다">
          전략 작성과 실행은 백테스트 페이지에서 진행합니다.
        </EmptyState>
      ) : (
        <section className="phone-me-block" aria-label="저장한 전략 요약">
          <div className="phone-me-block-head">
            <h2 className="phone-me-block-title">저장한 전략</h2>
            <span className="phone-me-block-sub">{strategies.length}건 · 읽기 전용</span>
          </div>
          <ul className="phone-me-list">
            {strategies.map((strategy) => (
              <li key={strategy.id} className="phone-me-list-row phone-me-list-row-static" data-row={strategy.id}>
                <span className="phone-me-row-main">
                  <b className="phone-me-row-name">{strategy.name}</b>
                  <span className="phone-me-row-sub num">{formatLastRunMeta(strategy)}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <button type="button" className="phone-me-action-btn" onClick={onOpenBacktestPage}>
        백테스트 페이지에서 편집
      </button>
    </div>
  );
}
