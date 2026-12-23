import { memo, useMemo } from "react";
import type { HeatmapBoardTheme } from "../../api/generated/HeatmapBoardTheme";
import { headlineOf } from "./headline";

interface HeatmapHeadlineProps {
  themes: readonly HeatmapBoardTheme[];
}

export const HeatmapHeadline = memo(function HeatmapHeadline({ themes }: HeatmapHeadlineProps) {
  const parts = useMemo(() => headlineOf(themes), [themes]);
  if (parts === null) return null;
  return (
    <p className="hm-headline">
      {parts.map((part, index) => (part.side ? <b key={index} data-side={part.side}>{part.text}</b> : <span key={index}>{part.text}</span>))}
    </p>
  );
});
