import { useMemo } from "react";
import { sparkPolyline, type SparkPoint } from "./sparkline";

const SPARK_WIDTH = 100;
const SPARK_HEIGHT = 16;
export const MAX_SPARK_POINTS = SPARK_WIDTH * 2;

interface Props {
  readonly points: readonly SparkPoint[];
  readonly direction: "up" | "down" | "flat";
  readonly label: string;
  readonly testId: string;
}

export function TrendSpark({ points, direction, label, testId }: Props) {
  const polyline = useMemo(() => sparkPolyline(points, SPARK_WIDTH, SPARK_HEIGHT), [points]);
  return (
    <svg className="mw-spark" data-direction={direction} viewBox={`0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}`} preserveAspectRatio="none" role="img" aria-label={label} data-testid={testId}>
      {polyline !== "" && <polyline points={polyline} fill="none" vectorEffect="non-scaling-stroke" />}
    </svg>
  );
}
