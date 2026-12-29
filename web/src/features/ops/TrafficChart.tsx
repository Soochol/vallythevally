import { type KeyboardEvent, type PointerEvent, useLayoutEffect, useRef, useState } from "react";
import { Navigate } from "react-router";
import type { OpsTraffic } from "../../api/generated/contract/OpsTraffic";
import type { OpsTrafficRange } from "../../api/generated/contract/OpsTrafficRange";
import { useOpsTraffic } from "../../api/ops";
import { Empty, Section } from "../collector-board/parts";
import { ErrorState, Skeleton } from "../overlay/State";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { formatCount } from "./statusModel";
import { clampSlot, lastKnownSlot, lineSegments, partialRuns, partialText, type SlotRun, slotAt, slotCenter, slotTimeText, tickText, type TrafficValues, xTicks, yScale } from "./trafficModel";

export const RANGE_OPTIONS: readonly SegmentedOption<OpsTrafficRange>[] = [
  { value: "today", label: "오늘" },
  { value: "week", label: "7일" },
  { value: "month", label: "30일" },
];

const NO_RECORD = "기록 없음";
const FOLDED_NOTE: Partial<Record<OpsTrafficRange, string>> = {
  week: "10분마다 접속은 가장 많았던 수를, 거절은 합계를 보입니다. 일부만 기록된 때는 띠로 표시합니다.",
  month: "30분마다 접속은 가장 많았던 수를, 거절은 합계를 보입니다. 일부만 기록된 때는 띠로 표시합니다.",
};

const AXIS_WIDTH = 44;
const PLOT_HEIGHT = 120;
const PLOT_PAD = 8;
const X_LABEL_HEIGHT = 18;
const X_LABEL_HALF = 18;
const FALLBACK_WIDTH = 640;

interface Line {
  readonly key: string;
  readonly label: string;
  readonly values: TrafficValues;
}

export interface PanelSpec {
  readonly title: string;
  readonly unit: string;
  readonly lines: readonly Line[];
}

function panels(traffic: OpsTraffic): readonly PanelSpec[] {
  return [
    {
      title: "접속 수",
      unit: "",
      lines: [
        { key: "connections", label: "실시간 연결", values: traffic.connections },
        { key: "visitors", label: "방문자 연결", values: traffic.visitorConnections },
      ],
    },
    {
      title: "거절 수",
      unit: "건",
      lines: [
        { key: "refused-connections", label: "연결 거절", values: traffic.refusedConnections },
        { key: "refused-reads", label: "읽기 거절", values: traffic.refusedReads },
      ],
    },
  ];
}

function valueText(value: number | null | undefined, unit: string): string {
  return value === null || value === undefined ? NO_RECORD : `${formatCount(value)}${unit}`;
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(FALLBACK_WIDTH);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => {
      const measured = Math.floor(node.getBoundingClientRect().width);
      if (measured > 0) setWidth(measured);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

export interface Timeline {
  readonly range: OpsTrafficRange;
  readonly from: number;
  readonly stepSecs: number;
  readonly count: number;
  readonly partial: readonly SlotRun[];
  partialText(slot: number): string | null;
}

interface PanelProps {
  readonly timeline: Timeline;
  readonly spec: PanelSpec;
  readonly picked: number | null;
  readonly showTimes: boolean;
  onPick(slot: number | null): void;
}

function Panel({ timeline, spec, picked, showTimes, onPick }: PanelProps) {
  const [ref, width] = useWidth();
  const { count } = timeline;
  const series = spec.lines.map((line) => line.values);
  const shown = picked ?? lastKnownSlot(series);
  const partial = shown === null ? null : timeline.partialText(shown);
  const { top, ticks } = yScale(series);
  const plotWidth = Math.max(1, width - AXIS_WIDTH);
  const height = PLOT_HEIGHT + (showTimes ? X_LABEL_HEIGHT : 0);
  const xOf = (slot: number) => AXIS_WIDTH + slotCenter(slot, plotWidth, count);
  const yOf = (value: number) => PLOT_HEIGHT - PLOT_PAD - (value / top) * (PLOT_HEIGHT - 2 * PLOT_PAD);

  const onPoint = (event: PointerEvent<SVGSVGElement>) => {
    const offset = event.clientX - event.currentTarget.getBoundingClientRect().left - AXIS_WIDTH;
    onPick(slotAt(offset, plotWidth, count));
  };

  return (
    <div role="group" aria-label={spec.title} className="ops-traffic-panel">
      <div className="ops-traffic-legend">
        <h4>{spec.title}</h4>
        <dl>
          {spec.lines.map((line) => (
            <div key={line.key} data-line={line.key}>
              <dt><i aria-hidden="true" />{line.label}</dt>
              <dd className="num">{valueText(shown === null ? null : line.values[shown], spec.unit)}</dd>
            </div>
          ))}
        </dl>
        <span className="ops-traffic-time num">
          {shown === null ? "" : slotTimeText(timeline.range, timeline.from, timeline.stepSecs, shown)}
          {partial !== null && ` · ${partial}`}
        </span>
      </div>
      <div ref={ref} className="ops-traffic-plot">
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={`${spec.title} 그래프`}
          onPointerDown={onPoint}
          onPointerMove={onPoint}
          onPointerLeave={(event) => {
            if (event.pointerType === "mouse") onPick(null);
          }}
        >
          {timeline.partial.map(({ start, end }) => (
            <rect key={start} className="ops-traffic-partial" x={AXIS_WIDTH + (start / count) * plotWidth} y={PLOT_PAD} width={((end - start) / count) * plotWidth} height={PLOT_HEIGHT - 2 * PLOT_PAD} />
          ))}
          {ticks.map((tick) => (
            <g key={tick}>
              <line className="ops-traffic-grid" x1={AXIS_WIDTH} x2={width} y1={yOf(tick)} y2={yOf(tick)} />
              <text className="ops-traffic-axis" x={AXIS_WIDTH - 6} y={yOf(tick) + 4} textAnchor="end">{tickText(tick)}</text>
            </g>
          ))}
          {showTimes && xTicks(timeline.range, timeline.from, timeline.stepSecs, count, plotWidth).map((tick) => {
            const x = AXIS_WIDTH + (tick.slot / count) * plotWidth;
            const overflows = x + X_LABEL_HALF > width;
            return (
              <text key={tick.slot} className="ops-traffic-axis" x={overflows ? width : x} y={height - 4} textAnchor={overflows ? "end" : tick.slot === 0 ? "start" : "middle"}>
                {tick.label}
              </text>
            );
          })}
          {picked !== null && <line className="ops-traffic-cursor" x1={xOf(picked)} x2={xOf(picked)} y1={0} y2={PLOT_HEIGHT} />}
          {spec.lines.map((line) => (
            <g key={line.key} data-line={line.key}>
              {lineSegments(line.values).map((segment) =>
                segment.length === 1 ? (
                  <circle key={segment[0]!.slot} className="ops-traffic-lone" cx={xOf(segment[0]!.slot)} cy={yOf(segment[0]!.value)} r={2.5} />
                ) : (
                  <path key={segment[0]!.slot} className="ops-traffic-line" d={segment.map(({ slot, value }, index) => `${index === 0 ? "M" : "L"}${xOf(slot).toFixed(1)} ${yOf(value).toFixed(1)}`).join("")} />
                ),
              )}
              {picked !== null && line.values[picked] !== null && line.values[picked] !== undefined && (
                <circle className="ops-traffic-mark" cx={xOf(picked)} cy={yOf(line.values[picked])} r={4} />
              )}
            </g>
          ))}
        </svg>
      </div>
    </div>
  );
}

export function TimelineCharts({ label, timeline, specs }: { readonly label: string; readonly timeline: Timeline; readonly specs: readonly PanelSpec[] }) {
  const [picked, setPicked] = useState<number | null>(null);
  const [spoken, setSpoken] = useState("");
  const { count } = timeline;
  const slot = picked === null ? null : clampSlot(picked, count);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const from = slot ?? lastKnownSlot(specs.flatMap((spec) => spec.lines.map((line) => line.values))) ?? count - 1;
    const next = clampSlot(from + (event.key === "ArrowLeft" ? -1 : 1), count);
    setPicked(next);
    const values = specs.flatMap((spec) => spec.lines.map((line) => `${line.label} ${valueText(line.values[next], spec.unit)}`));
    setSpoken([slotTimeText(timeline.range, timeline.from, timeline.stepSecs, next), timeline.partialText(next), ...values].filter((part) => part !== null).join(", "));
  };

  return (
    <div
      role="group"
      aria-label={`${label} 그래프. 왼쪽·오른쪽 방향키로 시각을 옮깁니다`}
      tabIndex={0}
      className="ops-traffic-charts"
      onKeyDown={onKeyDown}
      onBlur={() => setPicked(null)}
    >
      {specs.map((spec, index) => (
        <Panel key={spec.title} timeline={timeline} spec={spec} picked={slot} showTimes={index === specs.length - 1} onPick={setPicked} />
      ))}
      <p role="status" className="sr-only">{spoken}</p>
    </div>
  );
}

function trafficTimeline(traffic: OpsTraffic): Timeline {
  const { range, from, stepSecs, connections } = traffic;
  return { range, from, stepSecs, count: connections.length, partial: partialRuns(traffic), partialText: (slot) => partialText(traffic, slot) };
}

function hasRecord(traffic: OpsTraffic): boolean {
  return lastKnownSlot([traffic.connections, traffic.visitorConnections, traffic.refusedConnections, traffic.refusedReads]) !== null;
}

export function TrafficSection() {
  const [range, setRange] = useState<OpsTrafficRange>("today");
  const query = useOpsTraffic(range);
  const result = query.data;

  if (result?.kind === "denied") return <Navigate to="/" replace />;

  const traffic = result?.traffic;
  const note = traffic === undefined ? undefined : FOLDED_NOTE[traffic.range];
  return (
    <Section id="ops-traffic" title="접속과 거절" note={<Segmented<OpsTrafficRange> label="기간" options={RANGE_OPTIONS} value={range} onChange={setRange} size="sm" />}>
      {traffic === undefined ? (
        query.isError ? (
          <ErrorState message="접속과 거절 기록을 불러오지 못했습니다" retry={() => void query.refetch()} />
        ) : (
          <Skeleton label="접속과 거절 기록을 불러오는 중" />
        )
      ) : !hasRecord(traffic) ? (
        <Empty>아직 기록이 없습니다.</Empty>
      ) : (
        <>
          {note !== undefined && <p className="ops-traffic-note">{note}</p>}
          <TimelineCharts key={traffic.range} label="접속과 거절" timeline={trafficTimeline(traffic)} specs={panels(traffic)} />
        </>
      )}
    </Section>
  );
}
