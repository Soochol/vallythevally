import { useMemo } from "react";
import { EXAMPLE_BARS } from "./exampleBars";
import { drawPicture } from "./picture";
import type { DictionaryEntry, ExampleSeries, RunExample } from "./types";

const WIDTH = 84;
const HEIGHT = 48;

function seriesOf(runExample: RunExample, source: string): readonly ExampleSeries[] {
  try {
    return runExample(source);
  } catch {
    return [];
  }
}

export function ExampleChart({ entry, runExample }: { entry: DictionaryEntry; runExample: RunExample }) {
  const picture = useMemo(() => {
    const series = seriesOf(runExample, entry.example);
    return drawPicture(series, entry.onPrice && series.length > 0 ? EXAMPLE_BARS.close : null, WIDTH, HEIGHT);
  }, [runExample, entry]);
  return (
    <svg className="fd-picture" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" role="img" aria-label={`${entry.ko} 예시 그림`}>
      {picture.zero !== null && <path className="fd-zero" d={`M0 ${picture.zero}H${WIDTH}`} />}
      {picture.fills.map((area, index) => <path key={index} className="fd-fill" d={area.d} fill={area.color} />)}
      {picture.bars.map((bar, index) => <rect key={index} x={bar.x} y={bar.y} width={bar.width} height={bar.height} fill={bar.color} />)}
      {picture.price !== null && <path className="fd-price" d={picture.price} />}
      {picture.lines.map((line, index) => <path key={index} className="fd-line" d={line.d} stroke={line.color} />)}
      {picture.dots.map((dots, index) => <path key={index} className="fd-dots" d={dots.d} stroke={dots.color} />)}
      {picture.signals.map((signal, index) => <path key={index} d={signal.d} fill={signal.color} />)}
    </svg>
  );
}
