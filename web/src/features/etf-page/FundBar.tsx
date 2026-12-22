import type { EtfFundSummary } from "../../api/generated/EtfFundSummary";
import { toward } from "../../lib/josa";
import { Badge } from "../ui/Badge";
import { HelpTip } from "./HelpTip";
import { type HoldingsBreadth, formatPercent } from "./etfModel";

export interface DrillBackAction {
  label: string;
  onBack: () => void;
}

interface FundBarProps {
  fund: EtfFundSummary | null;
  fallback?: { code: string; name: string } | null;
  breadth: HoldingsBreadth | null;
  inBasket: boolean;
  drillBack?: DrillBackAction | null;
  onToggleBasket: (code: string) => void;
  onOpenChart: (symbol: { code: string; name: string }) => void;
  onOpenFlows?: () => void;
}

export function FundBar({
  fund,
  fallback = null,
  breadth,
  inBasket,
  drillBack = null,
  onToggleBasket,
  onOpenChart,
  onOpenFlows,
}: FundBarProps) {
  if (fund === null) {
    if (fallback === null) return null;
    return (
      <header className="etf-card etf-entity-bar" data-kind="bar">
        <div className="etf-entity-id">
          <div className="etf-entity-title">
            <h2 className="page-section-title">{fallback.name}</h2>
            <Badge tone="neutral">KRX 전종목 확장</Badge>
          </div>
          <div className="etf-entity-sub">
            <span className="etf-entity-code">{fallback.code}</span>
            <span>구성 자료 없음 · 좌수·자금만 제공</span>
          </div>
        </div>
        <div className="etf-entity-actions">
          {drillBack !== null ? (
            <button type="button" className="btn btn-sm" onClick={drillBack.onBack}>
              ← {toward(drillBack.label)} 돌아가기
            </button>
          ) : (
            onOpenFlows !== undefined && (
              <button type="button" className="btn btn-sm" onClick={onOpenFlows}>
                ← 자금 흐름
              </button>
            )
          )}
          <button type="button" className="btn btn-sm" onClick={() => onOpenChart(fallback)}>
            ETF 차트
          </button>
        </div>
      </header>
    );
  }

  const hasBreadth = breadth !== null && breadth.evaluated > 0;
  return (
    <header className="etf-card etf-entity-bar" data-kind="bar">
      <div className="etf-entity-id">
        <div className="etf-entity-title">
          <h2 className="page-section-title">{fund.name}</h2>
          <Badge tone={fund.style === "active" ? "accent" : "neutral"}>
            {fund.style === "active" ? "액티브" : "패시브"}
          </Badge>
        </div>
        <div className="etf-entity-sub">
          <span className="etf-entity-code">{fund.code}</span>
          <span>{fund.issuer}</span>
          {fund.benchmark !== "" && <span>{fund.benchmark}</span>}
        </div>
      </div>
      <dl className="etf-entity-stats" aria-label="요약 지표">
        <div className="etf-entity-stat">
          <dt>종목 수</dt>
          <dd>{fund.holdingsCount}개</dd>
        </div>
        <div className="etf-entity-stat">
          <dt>상위 5 비중</dt>
          <dd>{formatPercent(fund.top5WeightBps)}</dd>
        </div>
        <div className="etf-entity-stat">
          <dt>
            실효 종목 수
            <HelpTip
              label="실효 종목 수 설명"
              text="비중이 같은 종목 몇 개와 맞먹는지 나타냅니다. 1 ÷ Σ(비중²)이며 작을수록 몇몇 종목에 몰려 있습니다."
            />
          </dt>
          <dd>{fund.effectiveHoldings.toFixed(1)}</dd>
        </div>
        <div className="etf-entity-stat">
          <dt>
            20일선 위 · 정배열
            <HelpTip
              label="이평선 건전성 설명"
              text="20일 이동평균선 상회 비중과 20·60·120일선 정배열(3▲) 비중입니다."
            />
          </dt>
          <dd>{hasBreadth ? `${breadth.above20Pct}% · ${breadth.aligned3Pct}%` : "-"}</dd>
        </div>
      </dl>
      <div className="etf-entity-actions">
        {drillBack !== null && (
          <button type="button" className="btn btn-sm" onClick={drillBack.onBack}>
            ← {toward(drillBack.label)} 돌아가기
          </button>
        )}
        <button
          type="button"
          className="btn btn-sm"
          aria-pressed={inBasket}
          onClick={() => onToggleBasket(fund.code)}
        >
          {inBasket ? "✓ 비교 담김" : "+ 비교 담기"}
        </button>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => onOpenChart({ code: fund.code, name: fund.name })}
        >
          ETF 차트
        </button>
      </div>
    </header>
  );
}
