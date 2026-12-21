import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Market } from "../../api/generated/Market";
import type { MarketOverviewSector } from "../../api/generated/MarketOverviewSector";
import { legendStops, needsStrongInk, rateFill, rateSide, type ColorRange } from "../../lib/heat/colors";
import { useMarketSectors } from "../../session/marketOverview";
import { useElementSize } from "../heatmap-page/useElementSize";
import { useOverviewOn } from "../status/marketFeed";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { EmptyNote, FeedUnavailable, Loaded, PartView } from "./CardPart";
import { MARKET_LABEL } from "./derivedFormat";
import { formatCount, formatEok, signedEok, signedRate, toneOf } from "./marketFormat";
import type { RrgMode } from "./marketUrlState";
import { RrgQuadrantCard, type RrgPinRequest } from "./RrgQuadrantCard";
import { layoutSectorMap, SECTOR_RATE_RANGE, sectorTileLabel, sectorTileTier } from "./sectorMap";
import { rankSectors } from "./sectorPanelModel";
import { rankWindowOf } from "./SectorRankTable";

type RotationTarget = "kospi" | "kosdaq" | "themes";

const ROTATION_OPTIONS: readonly SegmentedOption<RotationTarget>[] = [
  { value: "kospi", label: "코스피" },
  { value: "kosdaq", label: "코스닥" },
  { value: "themes", label: "테마" },
];

const RANGE = SECTOR_RATE_RANGE satisfies ColorRange;
const MAP_FALLBACK_W = 336;
const MAP_FALLBACK_H = 220;

function PhoneSectorTreemap({
  market,
  sectors,
  onPick,
}: {
  readonly market: Market;
  readonly sectors: readonly MarketOverviewSector[];
  readonly onPick: (code: string) => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const size = useElementSize(boxRef);
  const mapW = size.w > 0 ? size.w : MAP_FALLBACK_W;
  const mapH = size.h > 0 ? size.h : MAP_FALLBACK_H;
  const tiles = useMemo(() => layoutSectorMap(sectors, mapW, mapH), [sectors, mapW, mapH]);
  if (tiles.length === 0) return <EmptyNote>표시할 업종이 없습니다</EmptyNote>;
  const byCode = new Map(sectors.map((sector) => [sector.code, sector]));

  return (
    <div className="phone-mk-map-box">
      <div className="mk-map" role="group" aria-label={`${MARKET_LABEL[market]} 업종 지도`} ref={boxRef}>
        {tiles.map((tile) => {
          const sector = byCode.get(tile.code)!;
          const label = sectorTileLabel(tile.w, tile.h);
          const tier = sectorTileTier(tile.w, tile.h);
          const showValue = tier === "xl" || tier === "lg";
          return (
            <button
              key={tile.code}
              type="button"
              className="mk-tile"
              data-code={sector.code}
              data-side={rateSide(sector.changeRate)}
              data-label={label}
              data-tier={tier}
              data-strong={needsStrongInk(sector.changeRate, RANGE)}
              aria-label={`${sector.name} ${signedRate(sector.changeRate)} 거래대금 ${formatEok(sector.tradeValueEok)}`}
              style={{
                left: `${(tile.x / mapW) * 100}%`,
                top: `${(tile.y / mapH) * 100}%`,
                width: `${(tile.w / mapW) * 100}%`,
                height: `${(tile.h / mapH) * 100}%`,
                background: rateFill(sector.changeRate, RANGE),
              }}
              onClick={() => onPick(sector.code)}
            >
              {label === "full" && <span className="mk-tile-name">{sector.name}</span>}
              {label !== "none" && <span className="mk-tile-rate mk-num">{signedRate(sector.changeRate)}</span>}
              {showValue && <span className="mk-tile-val mk-num">{formatEok(sector.tradeValueEok)}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function PhoneMarketSectorsView({
  market,
  onPick,
  enabled,
}: {
  readonly market: Market;
  readonly onPick: (code: string) => void;
  readonly enabled: boolean;
}) {
  const sectorsOn = useOverviewOn("sectors");
  const query = useMarketSectors(market, { enabled: enabled && sectorsOn });
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    setExpanded(false);
  }, [market]);

  const flows = query.data?.flows.status === "ok" ? query.data.flows.value : [];
  const flowByCode = useMemo(() => new Map(flows.map((flow) => [flow.code, flow])), [flows]);

  if (!sectorsOn) {
    return <FeedUnavailable />;
  }

  return (
    <Loaded query={query} label="업종 지도" skeleton={{ shape: "chart", minHeight: "var(--mk-skeleton-map)" }}>
      {(card) => (
        <PartView part={card.sectors} onRetry={() => void query.refetch()}>
          {(sectors) => {
            const ranked = rankSectors(sectors).items;
            const window = rankWindowOf(ranked, expanded);
            const renderRow = (sector: MarketOverviewSector) => {
              const flow = flowByCode.get(sector.code);
              const foreignVal = flow === undefined ? null : Number(flow.foreignEok);
              return (
                <tr key={sector.code} data-code={sector.code}>
                  <th scope="row">
                    <button
                      type="button"
                      className="phone-mk-sector-pick"
                      onClick={() => onPick(sector.code)}
                    >
                      {sector.name}
                    </button>
                  </th>
                  <td data-tone={toneOf(sector.changeRate)}>{signedRate(sector.changeRate)}</td>
                  <td>{formatEok(sector.tradeValueEok)}</td>
                  <td data-tone={foreignVal === null ? "flat" : toneOf(foreignVal)}>
                    {foreignVal === null ? "—" : signedEok(foreignVal)}
                  </td>
                </tr>
              );
            };
            return (
              <>
                <PhoneSectorTreemap market={market} sectors={sectors} onPick={onPick} />
                <div className="phone-mk-map-foot">
                  <span>넓이는 거래대금</span>
                  <span className="mk-sector-legend" aria-hidden="true">
                    <span>{signedRate(-RANGE)}</span>
                    {legendStops(RANGE).map((stop) => (
                      <i key={stop.rate} style={{ background: stop.fill }} />
                    ))}
                    <span>{signedRate(RANGE)}</span>
                  </span>
                </div>

                <section className="phone-mk-sec" aria-label="업종별">
                  <div className="phone-mk-sec-top">
                    <h2 className="phone-mk-sec-title">업종별</h2>
                    <span className="phone-mk-sec-meta">외국인 순매수, 억 원</span>
                  </div>
                  <div className="phone-mk-sector-card">
                    {ranked.length === 0 ? (
                      <EmptyNote>표시할 업종이 없습니다</EmptyNote>
                    ) : (
                      <table
                        className="phone-mk-sector-table"
                        aria-label={`${MARKET_LABEL[market]} 업종별`}
                        data-expanded={expanded}
                      >
                        <thead>
                          <tr>
                            <th scope="col">업종</th>
                            <th scope="col">등락률</th>
                            <th scope="col">거래대금</th>
                            <th scope="col">외국인</th>
                          </tr>
                        </thead>
                        <tbody>
                          {window.head.map(renderRow)}
                          {window.hidden > 0 && (
                            <tr>
                              <td colSpan={4}>
                                <button
                                  type="button"
                                  className="phone-mk-sector-more-btn"
                                  onClick={() => setExpanded(true)}
                                >
                                  가운데 {formatCount(window.hidden)}개 더 보기
                                </button>
                              </td>
                            </tr>
                          )}
                          {window.tail.map(renderRow)}
                        </tbody>
                      </table>
                    )}
                  </div>
                </section>
              </>
            );
          }}
        </PartView>
      )}
    </Loaded>
  );
}

export interface PhoneMarketRotationTabProps {
  readonly rrgMode: RrgMode;
  readonly onRrgModeChange: (next: RrgMode) => void;
  readonly enabled: boolean;
}

export function PhoneMarketRotationTab({
  rrgMode,
  onRrgModeChange,
  enabled,
}: PhoneMarketRotationTabProps) {
  const [target, setTarget] = useState<RotationTarget>(() => (rrgMode === "themes" ? "themes" : "kospi"));
  const [sectorPin, setSectorPin] = useState<RrgPinRequest | null>(null);
  const rrgRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (rrgMode === "themes") {
      setTarget("themes");
      setSectorPin(null);
    } else {
      setTarget((current) => (current === "themes" ? "kospi" : current));
    }
  }, [rrgMode]);

  const pickSector = useCallback(
    (code: string) => {
      onRrgModeChange("sectors");
      setSectorPin((current) => ({ code, seq: (current?.seq ?? 0) + 1 }));
      rrgRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    },
    [onRrgModeChange],
  );

  const handleTargetChange = (next: RotationTarget) => {
    setTarget(next);
    if (next === "themes") {
      setSectorPin(null);
      onRrgModeChange("themes");
    } else {
      onRrgModeChange("sectors");
    }
  };

  const handleRrgCardModeChange = (next: RrgMode) => {
    onRrgModeChange(next);
    if (next === "themes") {
      setTarget("themes");
      setSectorPin(null);
    } else if (target === "themes") {
      setTarget("kospi");
    }
  };

  return (
    <div className="phone-mk-sec" data-testid="phone-market-rotation">
      <Segmented
        label="업종과 테마 보기"
        mode="radio"
        size="sm"
        variant="plain"
        className="phone-mk-seg"
        value={target}
        options={ROTATION_OPTIONS}
        onChange={handleTargetChange}
      />

      {target !== "themes" && (
        <PhoneMarketSectorsView market={target} onPick={pickSector} enabled={enabled} />
      )}

      <div ref={rrgRef} className="phone-mk-rrg-wrap">
        <RrgQuadrantCard
          mode={target === "themes" ? "themes" : "sectors"}
          onModeChange={handleRrgCardModeChange}
          externalPin={target === "themes" ? null : sectorPin}
          enabled={enabled}
        />
      </div>
    </div>
  );
}
