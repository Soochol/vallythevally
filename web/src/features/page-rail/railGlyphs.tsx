import type { ReactNode } from "react";
import { Icon } from "../../ui/icons";
import type { RailNavPageId } from "./railModel";
import "./railGlyphs.css";

const RAIL_GLYPH_SIZE = 20;

interface GlyphTone {
  readonly fill?: string;
  readonly line?: string;
}

interface RailGlyphShape {
  readonly back: GlyphTone;
  readonly front: GlyphTone;
}

const tone = ({ fill, line }: GlyphTone): ReactNode => (
  <>
    {fill && <path className="rail-glyph-fill" d={fill} />}
    {line && <path d={line} />}
  </>
);

const railGlyph = ({ back, front }: RailGlyphShape) => () => (
  <Icon size={RAIL_GLYPH_SIZE} className="rail-glyph flex-none">
    <g className="rail-glyph-back">{tone(back)}</g>
    {tone(front)}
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
  back: { line: "M3 5.5c5 0 4.5 5 9 5s4-5 9-5M3 18.5c5 0 4.5-5 9-5s4 5 9 5" },
  front: { line: "M3 12h18" },
});
export const ChartGlyph = railGlyph({
  back: { fill: roundedBox(4.5, 6, 6, 9.5, 1.6), line: "M7.5 3.5v15" },
  front: { fill: roundedBox(13.5, 8.5, 6, 9, 1.6), line: "M16.5 5.5v15" },
});
export const HeatmapGlyph = railGlyph({
  back: { fill: roundedBox(15, 3, 6, 6, 1.8) + roundedBox(3, 16, 10, 5, 1.8) + roundedBox(15, 11, 6, 10, 1.8) },
  front: { fill: roundedBox(3, 3, 10, 11, 2) },
});
export const EtfGlyph = railGlyph({
  back: { fill: "M10.5 5a8 8 0 1 0 8.5 8.5h-6.5a2 2 0 0 1-2-2z" },
  front: { fill: "M14 2.5a7.5 7.5 0 0 1 7.5 7.5h-6a1.5 1.5 0 0 1-1.5-1.5z" },
});
export const JournalGlyph = railGlyph({
  back: { fill: disc(12.5, 12, 8.5) },
  front: { fill: "M2.5 3.8v6.7h6.7z", line: "M12.5 8v4.5l3 1.9" },
});
export const BacktestGlyph = railGlyph({
  back: { fill: "M3 20.5v-5L8.5 10.5l4 3L21 5v13a2.5 2.5 0 0 1-2.5 2.5z" },
  front: { line: "M3.5 14.5l5-4.5 4 3 8-8" },
});
export const OpsGlyph = railGlyph({
  back: { fill: "M12 4.5a9.5 9.5 0 0 1 9.5 9.5 9 9 0 0 1-1 4.2 1.5 1.5 0 0 1-1.3.8H4.8a1.5 1.5 0 0 1-1.3-.8 9 9 0 0 1-1-4.2A9.5 9.5 0 0 1 12 4.5z" },
  front: { fill: disc(12, 14.5, 2.3), line: "M12 14.5l3.8-5" },
});
export const CodeGlyph = railGlyph({
  back: { fill: disc(12, 12, 2) },
  front: {
    line: "M9.5 4.5c-2.6 0-3.2 1.2-3.2 3v1.7c0 1.7-.9 2.8-2.6 2.8 1.7 0 2.6 1.1 2.6 2.8v1.7c0 1.800.6 3 3.2 3M14.5 4.5c2.6 0 3.2 1.2 3.2 3v1.7c0 1.700.9 2.8 2.6 2.8-1.7 0-2.6 1.1-2.6 2.8v1.7c0 1.8-.6 3-3.2 3",
  },
});
export const BoardGlyph = railGlyph({
  back: { fill: roundedBox(3, 10.2, 18, 4, 1.6) + roundedBox(3, 16, 12, 4, 1.6) },
  front: { fill: roundedBox(3, 4, 18, 4.5, 1.8) },
});
export const RequestsGlyph = railGlyph({
  back: { fill: "M21 3L2.8 10l7.9 3.6z" },
  front: { fill: "M21 3L10.7 13.6l3.5 7.9z" },
});
export const ChatGlyph = railGlyph({
  back: { fill: "M10 3h8a3.5 3.5 0 0 1 3.5 3.5v5a3.5 3.5 0 0 1-2 3.15V11A4.5 4.5 0 0 0 15 6.5H6.6A3.5 3.5 0 0 1 10 3z" },
  front: { fill: "M6 8h9a3.5 3.5 0 0 1 3.5 3.5v3A3.5 3.5 0 0 1 15 18h-4l-4 3.3V18H6a3.5 3.5 0 0 1-3.5-3.5v-3A3.5 3.5 0 0 1 6 8z" },
});
export const ThemeGlyph = railGlyph({
  back: { fill: "M12 3a9 9 0 0 0 0 18z" },
  front: { fill: "M12 3a9 9 0 0 1 0 18z" },
});

export const NAV_GLYPHS = {
  home: MarketGlyph,
  workspace: ChartGlyph,
  heatmap: HeatmapGlyph,
  etf: EtfGlyph,
  journal: JournalGlyph,
  backtest: BacktestGlyph,
  board: BoardGlyph,
  requests: RequestsGlyph,
  ops: OpsGlyph,
} as const satisfies Record<RailNavPageId, () => ReactNode>;
