import { useMemo } from "react";
import type { MarketOverviewPart } from "../../api/generated/MarketOverviewPart";
import type { MarketOverviewPhase } from "../../api/generated/MarketOverviewPhase";
import type { MarketOverviewScope } from "../../api/generated/MarketOverviewScope";
import type { MarketOverviewSector } from "../../api/generated/MarketOverviewSector";
import type { MarketOverviewSectorFlow } from "../../api/generated/MarketOverviewSectorFlow";
import { useMarketPro } from "../../session/marketOverview";
import type { BadgeTone } from "../ui/Badge";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { CardError, EmptyNote, FeedUnavailable } from "./CardPart";
import { ThemeRotationPanel } from "./ThemeRotationPanel";
import { formatCount, formatEok, signedEok, signedRate, toneOf } from "./marketFormat";
import { formatRrgIndex, rrgQuadrantLabel } from "./proFormat";
import { rankSectors } from "./sectorPanelModel";

export type SectorPanelMode = "sectors" | "themes";

const PANEL_MODES: readonly SegmentedOption<SectorPanelMode>[] = [
  { value: "sectors", label: "업종 수급" },
  { value: "themes", label: "장중 테마" },
];

const FLOW_SUBJECTS = [
  ["개인", "individualEok"],
  ["외국인", "foreignEok"],
  ["기관", "institutionEok"],
] as const;

const QUADRANT_BADGE_TONE: Record<"leading" | "weakening" | "lagging" | "improving", BadgeTone> = {
  leading: "up",
  weakening: "warning",
  lagging: "down",
  improving: "neutral",
};

function SectorFlowBars({
  sector,
  flowsPart,
  phase,
  onRetry,
}: {
  sector: MarketOverviewSector;
  flowsPart: MarketOverviewPart<MarketOverviewSectorFlow[]> | null;
  phase?: MarketOverviewPhase;
  onRetry: () => void;
}) {
  if (flowsPart === null) return null;
  if (flowsPart.status === "failed") {
    return (
      <div className="mk-sector-flow-panel" role="region" aria-label={`${sector.name} 주체별 수급`}>
        <CardError message={flowsPart.error.message} code={flowsPart.error.code} retry={onRetry} />
      </div>
    );
  }
  const flows = flowsPart.value;
  const flow = flows.find((row) => row.code === sector.code) ?? null;
  const whole = flows.find((row) => row.wholeMarket) ?? null;

  if (flow === null) {
    return (
      <div className="mk-sector-flow-panel" role="region" aria-label={`${sector.name} 주체별 수급`}>
        <EmptyNote>{phase === "preMarket" ? "업종 수급은 09:00 개시 후 집계합니다" : "이 업종의 수급 자료가 없습니다"}</EmptyNote>
      </div>
    );
  }

  const values = FLOW_SUBJECTS.map(([, key]) => Number(flow[key]));
  const maxAbs = Math.max(1, ...values.map((value) => Math.abs(value)));

  return (
    <div className="mk-sector-flow-panel" role="region" aria-label={`${sector.name} 주체별 수급`}>
      <h4 className="mk-panel-subhead">주체별 순매수</h4>
      <ul className="mk-panel-bars">
        {FLOW_SUBJECTS.map(([label, key], index) => {
          const value = values[index]!;
          const tone = toneOf(value);
          const widthPct = (Math.abs(value) / maxAbs) * 50;
          return (
            <li key={key} className="mk-panel-bar-row" data-subject={key}>
              <span className="mk-panel-bar-label">{label}</span>
              <span className="mk-bar-track">
                {value !== 0 && (
                  <i
                    data-side={tone}
                    style={{ width: `${widthPct}%`, [value < 0 ? "right" : "left"]: "50%" }}
                  />
                )}
              </span>
              <span className="mk-panel-bar-val mk-num" data-tone={tone}>{signedEok(value)}</span>
              {whole !== null && (
                <span className="mk-panel-whole mk-num">시장 전체 {signedEok(Number(whole[key]))}</span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function SectorPanel({
  scope,
  mode,
  onModeChange,
  sectorsOn,
  themesOn,
  themeCount = null,
  sectors,
  flowsPart,
  phase,
  selected,
  onSelectSector,
  onJumpRrg,
  onRetry,
  enabled,
}: {
  scope: MarketOverviewScope;
  mode: SectorPanelMode;
  onModeChange: (next: SectorPanelMode) => void;
  sectorsOn: boolean;
  themesOn: boolean;
  themeCount?: number | null;
  sectors: readonly MarketOverviewSector[] | null;
  flowsPart: MarketOverviewPart<MarketOverviewSectorFlow[]> | null;
  phase?: MarketOverviewPhase;
  selected: MarketOverviewSector | null;
  onSelectSector: (code: string | null) => void;
  onJumpRrg: (code: string) => void;
  onRetry: () => void;
  enabled: boolean;
}) {
  const proQuery = useMarketPro(scope, { enabled: enabled && mode === "sectors" && selected !== null });
  const rrgSectors = proQuery.data?.rrg.status === "ok" ? proQuery.data.rrg.value.sectors : null;
  const rrgMatch = selected !== null && rrgSectors !== null
    ? rrgSectors.find((series) => series.code === selected.code) ?? null
    : null;
  const rrgLast = rrgMatch?.points.at(-1);

  const ranked = useMemo(
    () => (sectors === null ? { items: [], maxAbsRate: 0 } : rankSectors(sectors)),
    [sectors],
  );
  const nameByCode = useMemo(
    () => new Map((sectors ?? []).map((sector) => [sector.code, sector.name])),
    [sectors],
  );

  const metaText =
    mode === "sectors"
      ? sectors !== null && sectors.length > 0
        ? `업종 ${formatCount(sectors.length)}개 · 등락률순`
        : null
      : themesOn && themeCount !== null && themeCount > 0
        ? `테마 ${formatCount(themeCount)}개 · 등락률순`
        : null;

  return (
    <aside className="mk-sector-panel" data-testid="sector-panel" aria-label="업종 상세 패널">
      <div className="mk-sector-panel-head">
        <Segmented
          label="업종 보기"
          mode="pressed"
          size="sm"
          value={mode}
          options={PANEL_MODES}
          onChange={onModeChange}
        />
        {metaText !== null && <span className="mk-panel-meta mk-num">{metaText}</span>}
      </div>

      {mode === "themes" ? (
        themesOn ? <ThemeRotationPanel enabled={enabled && mode === "themes"} /> : <FeedUnavailable />
      ) : !sectorsOn ? (
        <FeedUnavailable />
      ) : sectors === null ? (
        <p className="mk-hint">업종 칸을 누르면 주체별 수급이 고정됩니다.</p>
      ) : ranked.items.length === 0 ? (
        <p className="mk-hint">표시할 업종이 없습니다.</p>
      ) : (
        <div className="mk-sector-panel-body">
          {selected !== null && (
            <div className="mk-panel-detail">
              <div className="mk-panel-selected-head">
                <div className="mk-panel-selected-title">
                  <h4 title={selected.name}>{selected.name}</h4>
                  <span className="mk-num" data-tone={toneOf(selected.changeRate)}>{signedRate(selected.changeRate)}</span>
                  <span className="mk-sector-flow-val mk-num">거래대금 {formatEok(selected.tradeValueEok)}</span>
                </div>
                <button
                  type="button"
                  className="ui-chip"
                  data-size="xs"
                  onClick={() => onSelectSector(null)}
                >
                  선택 풀기
                </button>
              </div>

              <SectorFlowBars sector={selected} flowsPart={flowsPart} phase={phase} onRetry={onRetry} />

              {rrgMatch !== null && rrgLast !== undefined && (
                <div className="mk-panel-rrg">
                  <h4 className="mk-panel-subhead">로테이션</h4>
                  <div className="mk-panel-rrg-box">
                    <span
                      className="ui-badge mk-rrg-quad-badge"
                      data-quadrant={rrgMatch.quadrant}
                      data-tone={QUADRANT_BADGE_TONE[rrgMatch.quadrant]}
                    >
                      {rrgQuadrantLabel(rrgMatch.quadrant)}
                    </span>
                    <span className="mk-panel-rrg-vals mk-num">
                      RS-Ratio {formatRrgIndex(rrgLast.rsRatio)} · RS-Momentum {formatRrgIndex(rrgLast.rsMomentum)}
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm mk-panel-rrg-btn"
                      onClick={() => onJumpRrg(selected.code)}
                    >
                      RRG 궤적 보기
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          <ul className="mk-sector-list" aria-label="업종 전체 목록">
            {ranked.items.map((sector) => {
              const isSelected = selected?.code === sector.code;
              const tone = toneOf(sector.changeRate);
              const widthPct =
                ranked.maxAbsRate > 0 ? (Math.abs(sector.changeRate) / ranked.maxAbsRate) * 50 : 0;
              const parentName =
                sector.partOf !== null ? (nameByCode.get(sector.partOf) ?? null) : null;
              return (
                <li key={sector.code}>
                  <button
                    type="button"
                    className="mk-sector-row"
                    data-code={sector.code}
                    aria-pressed={isSelected}
                    onClick={() => onSelectSector(isSelected ? null : sector.code)}
                  >
                    <span className="mk-sector-row-name">
                      <span className="mk-sector-row-title">{sector.name}</span>
                      {parentName !== null && <span className="mk-sector-part-tag">{parentName}</span>}
                    </span>
                    <span className="mk-bar-track mk-sector-track" aria-hidden="true">
                      {sector.changeRate !== 0 && (
                        <i
                          data-side={tone}
                          style={{
                            width: `${widthPct}%`,
                            [sector.changeRate < 0 ? "right" : "left"]: "50%",
                          }}
                        />
                      )}
                    </span>
                    <span className="mk-sector-row-rate mk-num" data-tone={tone}>
                      {signedRate(sector.changeRate)}
                    </span>
                    <span className="mk-sector-row-val mk-num">{formatEok(sector.tradeValueEok)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </aside>
  );
}
