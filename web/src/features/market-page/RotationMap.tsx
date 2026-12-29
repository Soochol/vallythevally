import { useMemo, useRef, useState } from "react";
import type { MarketOverviewRrgQuadrant } from "../../api/generated/MarketOverviewRrgQuadrant";
import type { MarketOverviewRrgSeries } from "../../api/generated/MarketOverviewRrgSeries";
import { useElementSize } from "../heatmap-page/useElementSize";
import { TipRow, TipTitle } from "../overlay/TipContent";
import { TipDrop } from "../overlay/TipDrop";
import { circleRect } from "../overlay/tipPlace";
import { readableThemeName, signedRate, toneOf } from "./marketFormat";
import { RRG_QUADRANT_LABEL } from "./proFormat";
import { layoutRotation, placeRotationLabels, taperedTrail, type RotationMark } from "./rotationModel";

export type RotationFilter = "all" | MarketOverviewRrgQuadrant;

const QUADRANTS = [
  { id: "improving", note: "아직 약하지만 힘이 붙음" },
  { id: "leading", note: "강하고 힘이 붙음" },
  { id: "lagging", note: "약하고 힘이 빠짐" },
  { id: "weakening", note: "강하지만 힘이 빠짐" },
] as const satisfies readonly { id: MarketOverviewRrgQuadrant; note: string }[];

const HOT_HEAD_RADIUS = 7;
const FEATURED_MARKS = 14;
const LABELS_WHEN_ALL = 16;
const LABELS_WHEN_FILTERED = 24;

function MarkShape({ mark, featured, hot }: { mark: RotationMark; featured: boolean; hot: boolean }) {
  return (
    <>
      <path className="rt-trail" d={taperedTrail(mark.trail, hot ? 9 : featured ? 7 : 2.5)} />
      <circle className="rt-head" cx={mark.head.x} cy={mark.head.y} r={hot ? HOT_HEAD_RADIUS : featured ? 5.5 : 3.6} />
    </>
  );
}

function Mark({ mark, featured, dimmed, hot, pinned, onHover, onPin }: { mark: RotationMark; featured: boolean; dimmed: boolean; hot: boolean; pinned: boolean; onHover: (code: string | null) => void; onPin: (code: string) => void }) {
  const { series, head } = mark;
  return (
    <g
      className="rt-mark"
      data-code={series.code}
      data-quadrant={series.quadrant}
      data-featured={featured}
      data-dimmed={dimmed}
      data-hot={hot}
      onPointerEnter={() => onHover(series.code)}
      onPointerLeave={() => onHover(null)}
      onClick={() => onPin(series.code)}
    >
      <MarkShape mark={mark} featured={featured} hot={hot} />
      <circle
        className="rt-hit"
        cx={head.x}
        cy={head.y}
        r={12}
        role="button"
        tabIndex={dimmed ? -1 : 0}
        aria-pressed={pinned}
        aria-label={`${readableThemeName(series.name)} ${RRG_QUADRANT_LABEL[series.quadrant]} ${signedRate(series.changeRate)}`}
        onFocus={() => onHover(series.code)}
        onBlur={() => onHover(null)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          onPin(series.code);
        }}
      />
    </g>
  );
}

export function RotationMap({ list, filter, pinned, onPin }: { list: readonly MarketOverviewRrgSeries[]; filter: RotationFilter; pinned: string | null; onPin: (code: string | null) => void }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const { w, h } = useElementSize(boxRef);
  const [hovered, setHovered] = useState<string | null>(null);
  const marks = useMemo(() => (w === 0 || h === 0 ? [] : layoutRotation(list, w, h)), [list, w, h]);
  const hot = [hovered, pinned].find((code) => marks.some((mark) => mark.series.code === code)) ?? null;
  const shown = useMemo(() => marks.filter((mark) => filter === "all" || mark.series.quadrant === filter), [marks, filter]);
  const featured = useMemo(() => new Set(shown.toSorted((a, b) => b.distance - a.distance).slice(0, FEATURED_MARKS).map((mark) => mark.series.code)), [shown]);
  const labels = useMemo(() => placeRotationLabels(shown, w, h, filter === "all" ? LABELS_WHEN_ALL : LABELS_WHEN_FILTERED), [shown, w, h, filter]);
  const nameOf = useMemo(() => new Map(list.map((series) => [series.code, readableThemeName(series.name)])), [list]);
  const hotMark = marks.find((mark) => mark.series.code === hot);
  const ordered = useMemo(() => marks.toSorted((a, b) => Number(featured.has(a.series.code)) - Number(featured.has(b.series.code))), [marks, featured]);
  const tipAnchor = () => {
    const box = boxRef.current?.getBoundingClientRect();
    return box && hotMark && circleRect(box.left + hotMark.head.x, box.top + hotMark.head.y, HOT_HEAD_RADIUS);
  };
  return (
    <div className="rt-map" ref={boxRef} data-testid="rotation-map">
      {QUADRANTS.map(({ id, note }) => (
        <div key={id} className="rt-quadrant" data-quadrant={id}>
          <b>{RRG_QUADRANT_LABEL[id]}</b>
          <small>{note}</small>
        </div>
      ))}
      <svg viewBox={`0 0 ${Math.max(w, 1)} ${Math.max(h, 1)}`} role="group" aria-label={`순환 지도 ${shown.length}개`}>
        {ordered.map((mark) => (
          <Mark
            key={mark.series.code}
            mark={mark}
            featured={featured.has(mark.series.code)}
            dimmed={(filter !== "all" && mark.series.quadrant !== filter) || (hot !== null && mark.series.code !== hot)}
            hot={mark.series.code === hot}
            pinned={mark.series.code === pinned}
            onHover={setHovered}
            onPin={(code) => onPin(pinned === code ? null : code)}
          />
        ))}
        {hotMark !== undefined && <g className="rt-mark rt-mark-top" data-quadrant={hotMark.series.quadrant} data-hot="true" aria-hidden="true"><MarkShape mark={hotMark} featured hot /></g>}
        {hot === null && labels.map((label) => <text key={label.code} className="rt-label" x={label.x} y={label.y}>{nameOf.get(label.code)}</text>)}
      </svg>
      {hotMark !== undefined && (
        <TipDrop anchor={tipAnchor} placement="right-center" contentKey={hotMark.series.code} testId="rotation-tip">
          <TipTitle>{readableThemeName(hotMark.series.name)}</TipTitle>
          <TipRow name={RRG_QUADRANT_LABEL[hotMark.series.quadrant]}>오늘 <span data-tone={toneOf(hotMark.series.changeRate)}>{signedRate(hotMark.series.changeRate)}</span></TipRow>
        </TipDrop>
      )}
    </div>
  );
}
