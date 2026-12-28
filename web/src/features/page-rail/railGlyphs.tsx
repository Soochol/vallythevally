import { Icon, SlidersIcon } from "../../ui/icons";
import type { RailNavPageId } from "./railModel";
import "./railGlyphs.css";

const RAIL_GLYPH_SIZE = 20;

interface RailGlyphShape {
  readonly face: string;
  readonly detail?: string;
  readonly line?: string;
}

const railGlyph = ({ face, detail, line }: RailGlyphShape) => () => (
  <Icon size={RAIL_GLYPH_SIZE}>
    <path className="rail-glyph-face" d={face} />
    {detail && <path className="rail-glyph-detail" d={detail} />}
    {line && <path d={line} />}
  </Icon>
);

const roundedBox = (x: number, y: number, width: number, height: number, radius: number): string => {
  const arc = (dx: number, dy: number) => `a${radius} ${radius} 0 0 1 ${dx} ${dy}`;
  const across = width - radius * 2;
  const down = height - radius * 2;
  return `M${x + radius} ${y}h${across}${arc(radius, radius)}v${down}${arc(-radius, radius)}h${-across}${arc(-radius, -radius)}v${-down}${arc(radius, -radius)}z`;
};

export const MarketGlyph = railGlyph({
  face: roundedBox(3, 12, 4.5, 8.5, 1.5) + roundedBox(9.75, 7.5, 4.5, 13, 1.5) + roundedBox(16.5, 3.5, 4.5, 17, 1.5),
});
export const WorkspaceGlyph = railGlyph({ face: roundedBox(3, 4, 18, 16, 3), detail: "M14 4.75v14.5M14 12h6.25" });
export const HeatmapGlyph = railGlyph({
  face: roundedBox(3, 3, 10, 11, 2.5) + roundedBox(15.5, 3, 5.5, 6, 2) + roundedBox(3, 16.5, 10, 4.5, 2) + roundedBox(15.5, 11.5, 5.5, 9.5, 2),
});
export const EtfGlyph = railGlyph({
  face: "M10.5 5a8 8 0 1 0 8.5 8.5h-6.5a2 2 0 0 1-2-2zM14.5 3.2a7 7 0 0 1 6.3 6.3H16a1.5 1.5 0 0 1-1.5-1.5z",
});
export const JournalGlyph = railGlyph({ face: roundedBox(4, 3, 16, 18, 3), detail: "M8.5 3.75v16.5M12 12.2l1.7 1.7 3-3.7" });
export const BacktestGlyph = railGlyph({
  face: "M10 3.5v5.7L4.8 17.8a2 2 0 0 0 1.7 3h11a2 2 0 0 0 1.7-3L14 9.2V3.5",
  detail: "M8 14.5h8",
  line: "M8.5 3.5h7",
});
export const ChatGlyph = railGlyph({
  face: "M7 4h10a4 4 0 0 1 4 4v5a4 4 0 0 1-4 4h-5l-4.5 3.5V17H7a4 4 0 0 1-4-4V8a4 4 0 0 1 4-4z",
  detail: "M8.5 10.5h.01M12 10.5h.01M15.5 10.5h.01",
});
export const CodeGlyph = railGlyph({
  face: roundedBox(3, 4, 18, 16, 3),
  detail: "M9.5 8.5C8 8.5 8 9.5 8 10.3S7.6 12 6.8 12c.8 0 1.2.9 1.2 1.7s0 1.8 1.5 1.8M14.5 8.5c1.5 0 1.5 1 1.5 1.8s.4 1.7 1.2 1.7c-.8 0-1.2.9-1.2 1.7s0 1.8-1.5 1.8",
});
export const AlertsGlyph = railGlyph({
  face: "M12 3.5a6 6 0 0 0-6 6v3.7l-1.6 2.7a1 1 0 0 0 .9 1.6h13.4a1 1 0 0 0 .9-1.6L18 13.2V9.5a6 6 0 0 0-6-6z",
  line: "M10 20.5h4",
});
export const BoardGlyph = railGlyph({ face: roundedBox(3, 4, 18, 16, 3), detail: "M7.5 9h9M7.5 12.5h9M7.5 16h5" });
export const RequestsGlyph = railGlyph({ face: roundedBox(3, 5, 18, 14, 3), detail: "M6.5 9l4.3 3.2a2 2 0 0 0 2.4 0L17.5 9" });

export const NAV_GLYPHS = {
  home: MarketGlyph,
  workspace: WorkspaceGlyph,
  heatmap: HeatmapGlyph,
  etf: EtfGlyph,
  journal: JournalGlyph,
  backtest: BacktestGlyph,
  board: BoardGlyph,
  requests: RequestsGlyph,
  ops: SlidersIcon,
} as const satisfies Record<RailNavPageId, typeof SlidersIcon>;
