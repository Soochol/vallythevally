import type { Bar } from "../../api/generated/Bar";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { LineDraw, Point } from "./protocol";
import { firstAtOrAfter } from "./replayFuture";

export interface FedPoints {
  readonly bars: readonly Bar[];
  readonly at: (t: UnixSeconds) => Point | null;
  readonly liveT: UnixSeconds | null;
}

const liveTail = ({ bars, at, liveT }: FedPoints): Point | null => {
  const lastBarT = bars.at(-1)?.t ?? null;
  return liveT !== null && (lastBarT === null || liveT > lastBarT) ? at(liveT) : null;
};

function pointOnBar({ bars, at }: FedPoints, i: number): Point | null {
  const point = at(bars[i]!.t);
  return point !== null && i > 0 && at(bars[i - 1]!.t) === null ? { ...point, break: true } : point;
}

export function fedLine(source: FedPoints): Point[] {
  const { bars, at } = source;
  const out: Point[] = [];
  let joined = true;
  for (const { t } of bars) {
    const point = at(t);
    if (point !== null) out.push(joined ? point : { ...point, break: true });
    joined = point !== null;
  }
  const tail = liveTail(source);
  if (tail !== null) out.push(tail);
  return out;
}

export function followFedLine(points: Point[], source: FedPoints, from: UnixSeconds): { readonly points: Point[]; readonly draws: readonly LineDraw[] } {
  const { bars } = source;
  const next: Point[] = [];
  for (let i = firstAtOrAfter(bars, from); i < bars.length; i++) {
    const point = pointOnBar(source, i);
    if (point !== null) next.push(point);
  }
  const tail = liveTail(source);
  if (tail !== null) next.push(tail);
  const start = firstAtOrAfter(points, from);
  const keepsPlaces = points.length - start <= next.length && next.every((point, i) => start + i >= points.length || points[start + i]!.t === point.t);
  if (!keepsPlaces) {
    const whole = fedLine(source);
    return { points: whole, draws: [{ op: "set", points: whole }] };
  }
  next.forEach((point, i) => (points[start + i] = point));
  return { points, draws: next.map((point) => ({ op: "update", point })) };
}
