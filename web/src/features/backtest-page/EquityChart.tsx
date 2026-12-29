import { useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { TipRow, TipTitle } from "../overlay/TipContent";
import { TipDrop } from "../overlay/TipDrop";
import { pointRect } from "../overlay/tipPlace";
import { Popover } from "../../ui/Popover";
import { formatPercent } from "./compare";
import { koreanDate } from "./report/wording";
import { axisDate, endLabels, gainText, holdoutFrom } from "./report/chartLabels";
import { ALL, dateTicks, episodes, episodeText, heightOf, drawdownWithin, narrowedSpan, niceTicks, plotted, rangeOf, valueScale, valueTicks, type Curves, type Episode, type Focus, type LineKey, type Span } from "./curves";
import "./equityChart.css";

const W = 1000;
const EQUITY_H = 220;
const UNDERWATER_H = 96;
const DEEPEST_SHOWN = 5;

const LINE_CLASS: Record<LineKey, string> = { b: "bt-equity-line", a: "bt-equity-pin", ghost: "bt-equity-ghost", bench: "bt-equity-bench" };
const DRAW_ORDER: LineKey[] = ["ghost", "bench", "a", "b"];

interface Path {
  points: string;
  left: string;
  right: string;
}

function pathOf(values: Array<number | null>, y: (v: number) => number, drawable: (v: number) => boolean): Path | null {
  const x = (i: number) => ((i / Math.max(values.length - 1, 1)) * W).toFixed(1);
  const kept = values.flatMap((v, i) => (v === null || !drawable(v) ? [] : [i]));
  if (kept.length < 2) return null;
  return { points: kept.map((i) => `${x(i)},${y(values[i]!).toFixed(1)}`).join(" "), left: x(kept[0]!), right: x(kept.at(-1)!) };
}

const share = (at: number, span: Span) => (span.to === span.from ? 0 : (at - span.from) / (span.to - span.from));
const percentOf = (fraction: number) => `${(fraction * 100).toFixed(3)}%`;
const edgeOf = (at: number) => (at < 0.08 ? "top" : at > 0.92 ? "bottom" : undefined);

interface EquityChartProps {
  curves: Curves;
  focus: Focus;
  onFocus: (focus: Focus) => void;
  report?: { holdout: string | null; traded: boolean };
}

export function EquityChart({ curves: given, focus, onFocus, report }: EquityChartProps) {
  const inReport = report !== undefined;
  const idle = report?.traded === false;
  const curves = useMemo(() => {
    if (idle) return { ...given, lines: given.lines.filter((line) => line.key === "bench"), drawdown: given.drawdown.map(() => null), illusion: null };
    return inReport && !given.pinned ? { ...given, lines: given.lines.map((line) => (line.key === "b" ? { ...line, label: "내 전략" } : line)) } : given;
  }, [given, inReport, idle]);
  const [hidden, setHidden] = useState<ReadonlySet<LineKey>>(new Set());
  const [log, setLog] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const [dragging, setDrag] = useState<{ dates: string[]; from: number; to: number } | null>(null);
  const [viewOpen, setViewOpen] = useState(false);
  const viewAnchor = useRef<HTMLButtonElement>(null);
  const drag = dragging?.dates === curves.dates ? dragging : null;
  const area = useRef<HTMLDivElement>(null);
  const narrowed = narrowedSpan(curves.dates, focus);
  const span = narrowed ?? { from: 0, to: curves.dates.length - 1 };
  const { from, to } = span;
  const fromCapital = inReport && !narrowed;
  const whole = !narrowed;
  const drawdown = useMemo(() => {
    const own = curves.lines.find((line) => line.key === "b");
    return whole || !own ? curves.drawdown : drawdownWithin(own.values, { from, to });
  }, [curves, whole, from, to]);
  const drawn = useMemo(() => {
    const series = curves.lines.filter((line) => !hidden.has(line.key)).map((line) => ({ line, values: plotted(line.values, { from, to }, fromCapital) }));
    const scale = valueScale(
      series.map((s) => s.values),
      log,
    );
    const drawable = (v: number) => !log || v > 0;
    const depth = drawdown.slice(from, to + 1);
    const deepest = Math.max(0.01, ...depth.map((d) => d ?? 0));
    const water = pathOf(depth, (d) => (d / deepest) * UNDERWATER_H, () => true);
    const paths = DRAW_ORDER.flatMap((key) => series.filter((s) => s.line.key === key).flatMap((s) => {
      const path = pathOf(s.values, (v) => heightOf(scale, v) * EQUITY_H, drawable);
      return path ? [{ key, points: path.points }] : [];
    }));
    return {
      scale,
      series,
      paths,
      ticks: valueTicks(scale, 5).map((t) => ({ value: t, at: heightOf(scale, t) })),
      base: heightOf(scale, 100),
      water: water && `${water.left},0 ${water.points} ${water.right},0`,
      depthTicks: niceTicks(0, deepest * 100, 3)
        .filter((t) => t <= deepest * 100)
        .map((t) => ({ value: t, at: t / 100 / deepest })),
      deepest,
      episodes: episodes(curves.dates, drawdown, { from, to }, DEEPEST_SHOWN),
      dateTicks: dateTicks(curves.dates, { from, to }, 6),
    };
  }, [curves, drawdown, from, to, hidden, log, fromCapital]);
  if (curves.dates.length < 2) return <p className="bt-muted">수익곡선을 그릴 봉이 모자랍니다.</p>;
  const indexAt = (clientX: number) => {
    const box = area.current?.getBoundingClientRect();
    if (!box || box.width <= 0) return from;
    const fraction = Math.min(1, Math.max(0, (clientX - box.left) / box.width));
    return from + Math.round(fraction * (to - from));
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const at = indexAt(event.clientX);
    setDrag({ dates: curves.dates, from: at, to: at });
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const at = indexAt(event.clientX);
    setHover(at);
    if (drag) setDrag({ ...drag, to: at });
  };
  const onPointerUp = () => {
    if (!dragging) return;
    setDrag(null);
    if (!drag) return;
    const range = Math.abs(drag.to - drag.from) >= 2 ? rangeOf(curves.dates, drag.from, drag.to) : null;
    if (range) onFocus(range);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      if (hover !== null || focus.kind !== "all") event.preventDefault();
      if (hover === null && focus.kind !== "all") onFocus(ALL);
      setHover(null);
      return;
    }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const step = event.shiftKey ? Math.max(1, Math.round((to - from) / 20)) : 1;
    const start = hover ?? (event.key === "ArrowLeft" ? to + 1 : from - 1);
    setHover(Math.min(to, Math.max(from, start + (event.key === "ArrowLeft" ? -step : step))));
  };
  const at = hover !== null && hover >= from && hover <= to ? hover : null;
  const atX = at === null ? null : share(at, span);
  const readoutAnchor = (fraction: number) => {
    const box = area.current?.getBoundingClientRect();
    return box && pointRect(box.left + box.width * fraction, box.top);
  };
  const toggle = (key: LineKey) =>
    setHidden((now) => {
      const next = new Set(now);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const illusion = curves.illusion;
  const dragged = drag && drag.from !== drag.to ? { left: share(Math.min(drag.from, drag.to), span), right: share(Math.max(drag.from, drag.to), span) } : null;
  const crosshair = atX === null ? null : <line x1={atX * W} x2={atX * W} y1="0" y2="100%" className="bt-crosshair" vectorEffect="non-scaling-stroke" />;
  const depthAt = at === null ? null : drawdown[at];
  const rangeText = narrowed && focus.kind === "month" ? `${focus.month}만 보는 중` : report ? `${koreanDate(curves.dates[from]!)}부터 ${koreanDate(curves.dates[to]!)}까지` : `${curves.dates[from]} ~ ${curves.dates[to]}`;
  const legend = (
        <span className="bt-legend" aria-label="곡선 범례">
          {curves.lines.map((line) =>
            line.key === "b" ? (
              <span key={line.key} data-line="b">
                {line.label}
              </span>
            ) : (
              <label key={line.key} data-line={line.key}>
                <input type="checkbox" checked={!hidden.has(line.key)} onChange={() => toggle(line.key)} />
                {line.label}
              </label>
            ),
          )}
        </span>
  );
  const logButton = (
    <button type="button" className={report ? "btn btn-sm" : "bt-tool"} aria-pressed={log} onClick={() => setLog(!log)} title="값 축을 로그 눈금으로">
      {report ? "로그 눈금" : "로그"}
    </button>
  );
  const episodeList = (
    <Episodes
      episodes={drawn.episodes}
      dates={curves.dates}
      onPick={(episode) => {
        const range = rangeOf(curves.dates, episode.start, episode.end);
        if (range) onFocus(range);
      }}
    />
  );
  const illusionNote = illusion !== null && (
    <p className="bt-muted bt-num" aria-label="비용이 없을 때와의 차이">
      비용과 체결 제약이 없다고 본 곡선보다 {Math.abs(illusion).toFixed(1)}%p {illusion >= 0 ? "낮습니다" : "높습니다"}
    </p>
  );
  const ends = report ? endLabels(drawn.series.map((s) => ({ key: s.line.key, name: s.line.label, values: s.values })), (value) => heightOf(drawn.scale, value)) : [];
  const held = report && !idle ? holdoutFrom(curves.dates, report.holdout, { from, to }) : null;
  const deepest = drawn.episodes[0];
  return (
    <figure className="bt-chart" data-report={report ? "" : undefined} aria-label="수익곡선과 낙폭">
      {report ? (
        <figcaption className="bt-chart-caption">
          <span className="bt-chart-tools">
            <span className="bt-num">{rangeText}</span>
            {narrowed && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => onFocus(ALL)}>
                전체 보기
              </button>
            )}
          </span>
          <button ref={viewAnchor} type="button" className="btn btn-ghost btn-sm" aria-haspopup="dialog" aria-expanded={viewOpen} onClick={() => setViewOpen((open) => !open)}>
            보기
          </button>
          {viewOpen && (
            <Popover anchor={viewAnchor} role="dialog" aria-label="곡선 보기" className="bt-view-pop" onClose={() => setViewOpen(false)}>
              <PopoverFrame head={{ title: "곡선 보기", onClose: () => setViewOpen(false) }}>
                <div className="bt-view-body">
                  {legend}
                  {logButton}
                  {episodeList}
                  {illusionNote}
                </div>
              </PopoverFrame>
            </Popover>
          )}
        </figcaption>
      ) : (
        <figcaption className="bt-chart-caption">
          <span>수익곡선 (보이는 구간의 시작 = 100)</span>
          {legend}
          <span className="bt-chart-tools">
            <span className="bt-num">{rangeText}</span>
            {narrowed && (
              <button type="button" className="bt-tool" onClick={() => onFocus(ALL)}>
                전체 보기
              </button>
            )}
            {logButton}
          </span>
        </figcaption>
      )}
      <div
        className="bt-plot"
        tabIndex={0}
        role="group"
        aria-label="곡선 읽기 — 끌어서 구간을 고르고, 좌우 화살표로 날짜를 옮기고, 두 번 눌러 전체로 돌아갑니다"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => setDrag(null)}
        onPointerLeave={() => {
          if (!drag) setHover(null);
        }}
        onDoubleClick={() => onFocus(ALL)}
        onKeyDown={onKeyDown}
        onBlur={() => setHover(null)}
      >
        <div className="bt-plot-row">
          <div className="bt-plot-area" ref={area}>
            <svg
              className="bt-equity"
              viewBox={`0 0 ${W} ${EQUITY_H}`}
              preserveAspectRatio="none"
              role="img"
              aria-label="수익곡선"
              data-points={curves.bars}
              data-pinned={curves.pinned ? (curves.lines.find((line) => line.key === "a")?.values.filter((v) => v !== null).length ?? 0) : undefined}
              data-from={curves.dates[from]}
              data-to={curves.dates[to]}
              data-scale={log ? "log" : "linear"}
            >
              {drawn.ticks.map((tick) => (
                <line key={tick.value} x1="0" x2={W} y1={tick.at * EQUITY_H} y2={tick.at * EQUITY_H} className="bt-gridline" vectorEffect="non-scaling-stroke" />
              ))}
              {held !== null && <rect className="bt-holdout" x={held * W} width={(1 - held) * W} y="0" height={EQUITY_H} />}
              <line x1="0" x2={W} y1={drawn.base * EQUITY_H} y2={drawn.base * EQUITY_H} className="bt-baseline" />
              {drawn.paths.map((path) => (
                <polyline key={path.key} points={path.points} className={LINE_CLASS[path.key]} vectorEffect="non-scaling-stroke" />
              ))}
              {dragged && <rect x={dragged.left * W} width={(dragged.right - dragged.left) * W} y="0" height={EQUITY_H} className="bt-brush" />}
              {crosshair}
            </svg>
            {held !== null && (
              <span className="bt-holdout-label" style={{ left: percentOf(held) }}>
                떼어 둔 구간
              </span>
            )}
            {at !== null && atX !== null && (
              <TipDrop anchor={() => readoutAnchor(atX)} placement={atX > 0.6 ? "left" : "right"} follows role="status" contentKey="readout">
                <TipTitle>{curves.dates[at]}</TipTitle>
                {drawn.series.map((s) => {
                  const value = s.values[at - from];
                  return <TipRow key={s.line.key} name={s.line.label}>{value === null || value === undefined ? "—" : value.toFixed(1)}</TipRow>;
                })}
                <TipRow name="낙폭">{formatPercent(depthAt === null || depthAt === undefined ? null : -depthAt)}</TipRow>
              </TipDrop>
            )}
          </div>
          <Axis ticks={drawn.ticks} label={(value) => (report ? gainText(value) : value.toLocaleString("ko-KR"))} />
          {report && (
            <ul className="bt-ends" aria-label="곡선별 수익률">
              {ends.map((end) => (
                <li key={end.key} data-line={end.key} data-dir={end.dir} style={{ top: percentOf(end.at) }}>
                  <span>{end.name}</span> <b>{end.text}</b>
                </li>
              ))}
            </ul>
          )}
        </div>
        {!idle && (
        <div className="bt-plot-row">
          <div className="bt-plot-area">
            <svg className="bt-drawdown" viewBox={`0 0 ${W} ${UNDERWATER_H}`} preserveAspectRatio="none" role="img" aria-label="Underwater — 고점 대비 낙폭">
              {drawn.depthTicks.map((tick) => (
                <line key={tick.value} x1="0" x2={W} y1={tick.at * UNDERWATER_H} y2={tick.at * UNDERWATER_H} className="bt-gridline" vectorEffect="non-scaling-stroke" />
              ))}
              {drawn.water && <polygon points={drawn.water} className="bt-drawdown-area" />}
              {crosshair}
            </svg>
            {report && deepest && (
              <span className="bt-deepest" data-end={share(deepest.trough, span) > 0.85 ? "" : undefined} data-start={share(deepest.trough, span) < 0.15 ? "" : undefined} style={{ left: percentOf(share(deepest.trough, span)), top: percentOf(deepest.depth / drawn.deepest) }}>
                가장 크게 줄 때 −{(deepest.depth * 100).toFixed(1)}%
              </span>
            )}
            {(report ? [] : drawn.episodes).map((episode) => (
              <span key={episode.rank} className="bt-episode-rank bt-num" data-mark="" style={{ left: percentOf(share(episode.trough, span)), top: percentOf(episode.depth / drawn.deepest) }} aria-hidden="true">
                {episode.rank}
              </span>
            ))}
          </div>
          <Axis ticks={drawn.depthTicks} label={(value) => (value === 0 ? "0%" : `−${value}%`)} />
        </div>
        )}
        <div className="bt-plot-row">
          <div className="bt-axis-x" aria-hidden="true">
            {drawn.dateTicks.map((tick) => (
              <span key={tick.at} className="bt-num" style={{ left: percentOf(share(tick.at, span)) }}>
                {report ? axisDate(curves.dates[tick.at]!, tick.label) : tick.label}
              </span>
            ))}
          </div>
        </div>
      </div>
      {!report && episodeList}
      {!report && illusionNote}
    </figure>
  );
}

function Axis({ ticks, label }: { ticks: Array<{ value: number; at: number }>; label: (value: number) => string }) {
  return (
    <div className="bt-axis-y" aria-hidden="true">
      {ticks.map((tick) => (
        <span key={tick.value} className="bt-num" data-edge={edgeOf(tick.at)} style={{ top: percentOf(tick.at) }}>
          {label(tick.value)}
        </span>
      ))}
    </div>
  );
}

function Episodes({ episodes, dates, onPick }: { episodes: Episode[]; dates: string[]; onPick: (episode: Episode) => void }) {
  if (episodes.length === 0) return <p className="bt-muted">보이는 구간에 낙폭이 없습니다.</p>;
  return (
    <ol className="bt-episodes" aria-label="깊은 낙폭">
      {episodes.map((episode) => (
        <li key={episode.rank} data-rank={episode.rank}>
          <button type="button" className="bt-episode" onClick={() => onPick(episode)} title="이 낙폭 구간으로 좁힙니다">
            <span className="bt-episode-rank bt-num">{episode.rank}</span>
            <span className="bt-num" data-dir="down">
              {episodeText(episode)}
            </span>
            <span className="bt-muted bt-num">
              {dates[episode.start]} ~ {dates[episode.end]}
            </span>
          </button>
        </li>
      ))}
    </ol>
  );
}
