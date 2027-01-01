import type { ReactNode } from "react";
import { Icon } from "../../ui/icons";
import type { RailNavPageId } from "./railModel";
import "./railGlyphs.css";

const RAIL_GLYPH_SIZE = 20;

type GlyphMove = "flow" | "rise" | "sink" | "narrow" | "widen" | "lift" | "rewind" | "draw" | "sweep" | "left" | "right" | "fly" | "hop" | "turn";

interface GlyphPart {
  readonly line?: string;
  readonly fill?: string;
  readonly move?: GlyphMove;
  readonly pivot?: readonly [x: number, y: number];
  readonly turn?: 1 | 2;
}

const railGlyph = (...parts: readonly GlyphPart[]) => () => (
  <Icon size={RAIL_GLYPH_SIZE} className="rail-glyph flex-none">
    {parts.map(({ line, fill, move, pivot, turn }, index) => (
      <g key={index} data-move={move} data-turn={turn} style={pivot && { transformOrigin: `${pivot[0]}px ${pivot[1]}px` }}>
        {line && <path d={line} />}
        {fill && <path className="rail-glyph-fill" d={fill} />}
      </g>
    ))}
  </Icon>
);

const roundedBox = (x: number, y: number, width: number, height: number, radius: number): string => {
  const arc = (dx: number, dy: number) => `a${radius} ${radius} 0 0 1 ${dx} ${dy}`;
  const across = width - radius * 2;
  const down = height - radius * 2;
  return `M${x + radius} ${y}h${across}${arc(radius, radius)}v${down}${arc(-radius, radius)}h${-across}${arc(-radius, -radius)}v${-down}${arc(radius, -radius)}z`;
};

const disc = (x: number, y: number, radius: number): string => roundedBox(x - radius, y - radius, radius * 2, radius * 2, radius);

export const MarketGlyph = railGlyph({
  line: "M2.5 5c5.5 0 5.5 5 9.5 5s4-5 9.5-5M2.5 12h2M19.5 12h2M8 12h8M2.5 19c5.5 0 5.5-5 9.5-5s4 5 9.5 5",
  move: "flow",
});
export const ChartGlyph = railGlyph(
  { line: `${roundedBox(4, 7, 5.5, 9, 1.7)}M6.75 3.5V7M6.75 16v3.5`, move: "rise" },
  { line: `${roundedBox(14.5, 8.5, 5.5, 8, 1.7)}M17.25 4.5v4M17.25 16.5v4`, move: "sink" },
);
export const HeatmapGlyph = railGlyph(
  { line: roundedBox(3, 3, 10, 8, 2.2), move: "narrow", pivot: [3, 7] },
  { line: roundedBox(16, 3, 5, 8, 2), move: "widen", pivot: [21, 7] },
  { line: roundedBox(3, 14, 5, 7, 2) + roundedBox(11, 14, 10, 7, 2.2) },
);
export const BriefGlyph = railGlyph(
  { line: `M17 8h2a2.5 2.5 0 0 1 2.5 2.5V18a2.5 2.5 0 0 1-5 0V6a2.5 2.5 0 0 0-2.5-2.5H5A2.5 2.5 0 0 0 2.5 6v12A2.5 2.5 0 0 0 5 20.5h14${roundedBox(6, 7.2, 7, 4.6, 1)}` },
  { line: "M6 15.8h7", move: "right" },
);
export const CalendarGlyph = railGlyph(
  { line: `${roundedBox(3, 4.5, 18, 16.5, 4)}M8 2.5v4M16 2.5v4` },
  { fill: "M12 9.2c1.9 2.2 3 3.7 3 5.2a3 3 0 0 1-6 0c0-1.5 1.1-3 3-5.2z", move: "sink" },
);
export const EtfGlyph = railGlyph(
  { line: "M10 5a8 8 0 1 0 9 9h-7a2 2 0 0 1-2-2z" },
  { line: "M14 3a7.5 7.5 0 0 1 7 7h-5.5A1.5 1.5 0 0 1 14 8.5z", move: "lift" },
);
export const JournalGlyph = railGlyph(
  { line: "M4 9a8.6 8.6 0 1 1-.6 4M3.5 4v5h5", move: "rewind", pivot: [12, 12] },
  { line: "M12 7.5V12l3 2" },
);
export const BacktestGlyph = railGlyph(
  { line: "M3 3.5V18a3 3 0 0 0 3 3h15" },
  { line: "M7.5 15.5l4-5 3.5 2.5 5.5-7.5", move: "draw" },
);
export const OpsGlyph = railGlyph(
  { line: "M4 18.5a9.5 9.5 0 1 1 16 0", fill: disc(12, 14.5, 1.8) },
  { line: "M12 14.5l4-5", move: "sweep", pivot: [12, 14.5] },
);
export const CodeGlyph = railGlyph(
  { line: "M9.5 4.5c-2.6 0-3.2 1.2-3.2 3v1.7c0 1.7-.9 2.8-2.6 2.8 1.7 0 2.6 1.1 2.6 2.8v1.7c0 1.8.6 3 3.2 3", move: "left" },
  { line: "M14.5 4.5c2.6 0 3.2 1.2 3.2 3v1.7c0 1.7.9 2.8 2.6 2.8-1.7 0-2.6 1.1-2.6 2.8v1.7c0 1.8-.6 3-3.2 3", move: "right" },
  { fill: disc(12, 12, 1.5) },
);
export const BoardGlyph = railGlyph(
  { fill: disc(4, 6, 1.4), line: "M9 6h12", move: "right" },
  { fill: disc(4, 12, 1.4), line: "M9 12h12", move: "right", turn: 1 },
  { fill: disc(4, 18, 1.4), line: "M9 18h7", move: "right", turn: 2 },
);
export const RequestsGlyph = railGlyph({ line: "M21 3L3 9.5l7.5 4L14.5 21zM21 3L10.5 13.5", move: "fly" });
export const ChatGlyph = railGlyph(
  { line: "M7 4h10a4 4 0 0 1 4 4v5a4 4 0 0 1-4 4h-4.5L8 20.5V17H7a4 4 0 0 1-4-4V8a4 4 0 0 1 4-4z" },
  { fill: disc(8, 10.5, 1.3), move: "hop" },
  { fill: disc(12, 10.5, 1.3), move: "hop", turn: 1 },
  { fill: disc(16, 10.5, 1.3), move: "hop", turn: 2 },
);
export const ThemeGlyph = railGlyph({ line: disc(12, 12, 8.7), fill: "M12 3.3a8.7 8.7 0 0 1 0 17.4z", move: "turn", pivot: [12, 12] });

export const NAV_GLYPHS = {
  home: MarketGlyph,
  workspace: ChartGlyph,
  brief: BriefGlyph,
  calendar: CalendarGlyph,
  heatmap: HeatmapGlyph,
  etf: EtfGlyph,
  journal: JournalGlyph,
  backtest: BacktestGlyph,
  board: BoardGlyph,
  requests: RequestsGlyph,
  ops: OpsGlyph,
} as const satisfies Record<RailNavPageId, () => ReactNode>;
