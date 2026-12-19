import type { FocusEvent, PointerEvent } from "react";
import type { MarketOverviewRrgQuadrant } from "../../api/generated/MarketOverviewRrgQuadrant";
import { ColHead, SortHead } from "../ui/ColHead";
import { signedRate, toneOf } from "./marketFormat";
import { RRG_QUADRANT_LABEL, formatRrgIndex, rrgQuadrantLabel } from "./proFormat";
import { RRG_MAX_TRAILS, type RrgGroup, type RrgSelection, type RrgSort, type RrgSortKey, type RrgTrailSlot } from "./rrgPlotModel";

export type QuadrantFilter = "all" | MarketOverviewRrgQuadrant;

const QUADRANT_FILTERS: readonly { id: QuadrantFilter; label: string }[] = [
  { id: "all", label: "전체" },
  { id: "leading", label: RRG_QUADRANT_LABEL.leading },
  { id: "improving", label: RRG_QUADRANT_LABEL.improving },
  { id: "weakening", label: RRG_QUADRANT_LABEL.weakening },
  { id: "lagging", label: RRG_QUADRANT_LABEL.lagging },
];

export interface RrgSidebarProps {
  quadrantCounts: Record<QuadrantFilter, number>;
  quadrantFilter: QuadrantFilter;
  onSelectFilter: (next: QuadrantFilter) => void;
  sort: RrgSort;
  onSort: (key: RrgSortKey) => void;
  groups: readonly RrgGroup[];
  slotByCode: ReadonlyMap<string, RrgTrailSlot>;
  hoveredCode: string | null;
  selectionKind: RrgSelection["kind"];
  activeCount: number;
  onToggleTrail: (code: string) => void;
  onPointerOver: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerOut: (event: PointerEvent<HTMLDivElement>) => void;
  onFocus: (event: FocusEvent<HTMLDivElement>) => void;
  onBlur: (event: FocusEvent<HTMLDivElement>) => void;
}

export function RrgSidebar({
  quadrantCounts,
  quadrantFilter,
  onSelectFilter,
  sort,
  onSort,
  groups,
  slotByCode,
  hoveredCode,
  selectionKind,
  activeCount,
  onToggleTrail,
  onPointerOver,
  onPointerOut,
  onFocus,
  onBlur,
}: RrgSidebarProps) {
  return (
    <div className="mk-rrg-sidebar">
      <div className="mk-rrg-filters" role="group" aria-label="사분면 필터">
        {QUADRANT_FILTERS.map((entry) => {
          const count = quadrantCounts[entry.id];
          const disabled = entry.id !== "all" && count === 0;
          return (
            <button
              key={entry.id}
              type="button"
              className="mk-rrg-filter-btn"
              data-quadrant={entry.id}
              disabled={disabled}
              aria-pressed={!disabled && quadrantFilter === entry.id}
              onClick={() => onSelectFilter(entry.id)}
            >
              {entry.id !== "all" && <i className="mk-rrg-quad-dot" data-quadrant={entry.id} aria-hidden="true" />}
              <span>{entry.label}</span>
              <span className="mk-num">{count}</span>
            </button>
          );
        })}
      </div>

      <div className="mk-rrg-list">
        <ColHead className="mk-rrg-list-head" data-surface="page">
          <span aria-hidden="true" />
          <span data-align="start">이름</span>
          <SortHead
            cell="span"
            align="end"
            direction={sort.key === "rsRatio" ? sort.dir : null}
            onSort={() => onSort("rsRatio")}
            buttonProps={{ "aria-label": "RS-Ratio", title: "RS-Ratio 기준 정렬" }}
          >
            RS-R
          </SortHead>
          <SortHead
            cell="span"
            align="end"
            direction={sort.key === "rsMomentum" ? sort.dir : null}
            onSort={() => onSort("rsMomentum")}
            buttonProps={{ "aria-label": "RS-Momentum", title: "RS-Momentum 기준 정렬" }}
          >
            RS-M
          </SortHead>
          <SortHead
            cell="span"
            align="end"
            direction={sort.key === "changeRate" ? sort.dir : null}
            onSort={() => onSort("changeRate")}
            buttonProps={{ "aria-label": "1일 수익률", title: "1일 수익률 기준 정렬" }}
          >
            1일
          </SortHead>
        </ColHead>
        <div
          className="mk-rrg-list-body"
          role="group"
          aria-label="순환 지도 목록"
          onPointerOver={onPointerOver}
          onPointerOut={onPointerOut}
          onFocus={onFocus}
          onBlur={onBlur}
        >
          {groups.map((group) => (
            <div key={group.quadrant} className="mk-rrg-group" data-quadrant={group.quadrant}>
              <div className="mk-rrg-group-title">
                <i className="mk-rrg-quad-dot" data-quadrant={group.quadrant} aria-hidden="true" />
                <span>{rrgQuadrantLabel(group.quadrant)}</span>
                <span className="mk-num">{group.items.length}</span>
              </div>
              {group.items.map((series) => {
                const slot = slotByCode.get(series.code);
                const selected = slot !== undefined;
                const last = series.points.at(-1);
                return (
                  <button
                    key={series.code}
                    type="button"
                    className="mk-rrg-row"
                    data-code={series.code}
                    data-quadrant={series.quadrant}
                    data-selected={selected ? "true" : "false"}
                    data-hot={hoveredCode === series.code ? "true" : "false"}
                    aria-pressed={selected}
                    onClick={() => onToggleTrail(series.code)}
                  >
                    <i className="mk-rrg-swatch" data-trail-slot={slot} aria-hidden="true" />
                    <span className="mk-rrg-row-name">{series.name}</span>
                    <span className="mk-rrg-row-num mk-num">{last === undefined ? "—" : formatRrgIndex(last.rsRatio)}</span>
                    <span className="mk-rrg-row-num mk-num">{last === undefined ? "—" : formatRrgIndex(last.rsMomentum)}</span>
                    <span className="mk-rrg-row-num mk-num" data-tone={toneOf(series.changeRate)}>{signedRate(series.changeRate)}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>

      <p className="mk-card-hint">
        {selectionKind === "default"
          ? "궤적: 1일 수익률 절댓값 상위 3개(기본). 줄을 누르면 직접 고른다. 최대 4개."
          : `궤적 ${activeCount}/${RRG_MAX_TRAILS}개. 줄을 다시 누르면 끈다.`}
      </p>
    </div>
  );
}
