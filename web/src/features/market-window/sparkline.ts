export interface SparkPoint {
  readonly at: number;
  readonly value: number;
}

export function sparkPolyline(points: readonly SparkPoint[], width: number, height: number): string {
  if (points.length < 2) return "";
  let low = points[0]!.value;
  let high = low;
  for (const { value } of points) {
    if (value < low) low = value;
    if (value > high) high = value;
  }
  const start = points[0]!.at;
  const duration = points[points.length - 1]!.at - start || 1;
  const span = high - low || 1;
  return points.map(({ at, value }) => `${(((at - start) / duration) * width).toFixed(2)},${(height - ((value - low) / span) * height).toFixed(2)}`).join(" ");
}
