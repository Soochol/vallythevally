import { useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { BacktestMonth } from "../../api/generated/BacktestMonth";
import type { BacktestResult } from "../../api/generated/BacktestResult";
import { formatPercent, type Pinned } from "./compare";
import { curvesOf, dateTicks, episodes, episodeText, heatOf, heightOf, monthKey, monthRange, niceTicks, rangeOf, rebased, spanOf, valueScale, type Episode, type Focus, type LineKey, type Span } from "./curves";
import { illusionGap } from "./workbench";

const W = 1000;
const EQUITY_H = 220;
const UNDERWATER_H = 96;
const DEEPEST_SHOWN = 5;

const LINE_CLASS: Record<LineKey, string> = {
  b: "bt-equity-line",
  a: "bt-equity-pin",
  ghost: "bt-equity-ghost",
  bench: "bt-equity-bench",
};
const DRAW_ORDER: LineKey[] = ["ghost", "bench", "a", "b"];

function runs(values: Array<number | null>, y: (v: number) => number): string[] {
  const x = (i: number) => ((i / Math.max(values.length - 1, 1)) * W).toFixed(1);
  const out: string[] = [];
  let current: string[] = [];
  values.forEach((v, i) => {
    if (v === null) {
      if (current.length > 1) out.push(current.join(" "));
      current = [];
      return;
    }
    current.push(`${x(i)},${y(v).toFixed(1)}`);
  });
  if (current.length > 1) out.push(current.join(" "));
  return out;
}

const share = (at: number, span: Span) => (span.to === span.from ? 0 : (at - span.from) / (span.to - span.from));
const percentOf = (fraction: number) => `${(fraction * 100).toFixed(3)}%`;
const edgeOf = (at: number) => (at < 0.08 ? "top" : at > 0.92 ? "bottom" : undefined);

interface OverviewProps {
  result: BacktestResult;
  pinned: Pinned | null;
  focus: Focus;
  onFocus: (focus: Focus) => void;
}

export function EquityChart({ result, pinned, focus, onFocus }: OverviewProps) {
  const curves = useMemo(() => curvesOf(result, pinned), [result, pinned]);
  const [hidden, setHidden] = useState<ReadonlySet<LineKey>>(new Set());
  const [log, setLog] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const plot = useRef<HTMLDivElement>(null);
  const { from, to } = spanOf(curves.dates, focus.range);
  const span = { from, to };
  const drawn = useMemo(() => {
    const span = { from, to };
    const series = curves.lines.filter((line) => !hidden.has(line.key)).map((line) => ({ line, values: rebased(line.values, span) }));
    const scale = valueScale(
      series.map((s) => s.values),
      log,
    );
    const y = (v: number) => heightOf(scale, v) * EQUITY_H;
    const depth = curves.drawdown.slice(span.from, span.to + 1);
    const deepest = Math.max(0.01, ...depth.map((d) => d ?? 0));
    const dy = (d: number) => (d / deepest) * UNDERWATER_H;
    const water = runs(depth, dy).map((line) => {
      const first = line.slice(0, line.indexOf(","));
      const last = line.slice(line.lastIndexOf(" ") + 1, line.lastIndexOf(","));
      return `${first},0 ${line} ${last},0`;
    });
    return {
      series: series.map((s) => ({ ...s, runs: runs(s.values, y) })),
      ticks: niceTicks(scale.lo, scale.hi, 5)
        .filter((t) => t > 0 && t >= scale.lo && t <= scale.hi)
        .map((t) => ({ value: t, at: heightOf(scale, t) })),
      base: heightOf(scale, 100),
      water,
      depthTicks: niceTicks(0, deepest * 100, 3)
        .filter((t) => t <= deepest * 100)
        .map((t) => ({ value: t, at: t / 100 / deepest })),
      deepest,
      episodes: episodes(curves.dates, curves.drawdown, span, DEEPEST_SHOWN),
      dateTicks: dateTicks(curves.dates, span, 6),
    };
  }, [curves, from, to, hidden, log]);
  if (curves.dates.length < 2) return <p className="bt-muted">수익곡선을 그릴 봉이 모자랍니다.</p>;
  const zoomed = span.from > 0 || span.to < curves.dates.length - 1;
  const indexAt = (clientX: number) => {
    const box = plot.current?.getBoundingClientRect();
    if (!box || box.width <= 0) return span.from;
    const fraction = Math.min(1, Math.max(0, (clientX - box.left) / box.width));
    return span.from + Math.round(fraction * (span.to - span.from));
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const at = indexAt(event.clientX);
    setDrag({ from: at, to: at });
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const at = indexAt(event.clientX);
    setHover(at);
    if (drag) setDrag({ ...drag, to: at });
  };
  const onPointerUp = () => {
    if (!drag) return;
    const range = rangeOf(curves.dates, drag.from, drag.to);
    setDrag(null);
    if (range && Math.abs(drag.to - drag.from) >= 2) onFocus({ range, month: null });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      if (hover === null && zoomed) onFocus({ range: null, month: null });
      setHover(null);
      return;
    }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const step = event.shiftKey ? Math.max(1, Math.round((span.to - span.from) / 20)) : 1;
    const from = hover ?? (event.key === "ArrowLeft" ? span.to + 1 : span.from - 1);
    setHover(Math.min(span.to, Math.max(span.from, from + (event.key === "ArrowLeft" ? -step : step))));
  };
  const at = hover !== null && hover >= span.from && hover <= span.to ? hover : null;
  const atX = at === null ? null : share(at, span);
  const toggle = (key: LineKey) =>
    setHidden((now) => {
      const next = new Set(now);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const illusion = illusionGap(result);
  const dragged =
    drag && drag.from !== drag.to
      ? {
          left: share(Math.min(drag.from, drag.to), span),
          right: share(Math.max(drag.from, drag.to), span),
        }
      : null;
  const crosshair = atX === null ? null : <line x1={atX * W} x2={atX * W} y1="0" y2="100%" className="bt-crosshair" vectorEffect="non-scaling-stroke" />;
  const readout =
    at === null || atX === null ? null : (
      <div className="bt-readout" role="status" style={atX > 0.6 ? { right: percentOf(1 - atX) } : { left: percentOf(atX) }}>
        <b className="bt-num">{curves.dates[at]}</b>
        {drawn.series.map((s) => {
          const value = s.values[at - span.from];
          return (
            <span key={s.line.key} data-line={s.line.key}>
              {s.line.label} <b className="bt-num">{value === null || value === undefined ? "—" : value.toFixed(1)}</b>
            </span>
          );
        })}
        <span data-line="drawdown">
          낙폭 <b className="bt-num">{formatPercent(-(curves.drawdown[at] ?? 0))}</b>
        </span>
      </div>
    );
  return (
    <figure className="bt-chart" aria-label="수익곡선과 낙폭">
      <figcaption className="bt-chart-caption">
        <span>수익곡선 (보이는 구간의 시작 = 100)</span>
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
        <span className="bt-chart-tools">
          {zoomed && (
            <>
              <span className="bt-num" data-range="">
                {focus.month ? `${focus.month}만 보는 중` : `${curves.dates[span.from]} ~ ${curves.dates[span.to]}`}
              </span>
              <button type="button" className="bt-tool" onClick={() => onFocus({ range: null, month: null })}>
                전체 보기
              </button>
            </>
          )}
          {!zoomed && (
            <span className="bt-num">
              {curves.dates[0]} ~ {curves.dates.at(-1)}
            </span>
          )}
          <button type="button" className="bt-tool" aria-pressed={log} onClick={() => setLog(!log)} title="값 축을 로그 눈금으로">
            로그
          </button>
        </span>
      </figcaption>
      <div
        className="bt-plot"
        ref={plot}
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
        onDoubleClick={() => onFocus({ range: null, month: null })}
        onKeyDown={onKeyDown}
        onBlur={() => setHover(null)}
      >
        <div className="bt-plot-row">
          <div className="bt-plot-area">
            <svg
              className="bt-equity"
              viewBox={`0 0 ${W} ${EQUITY_H}`}
              preserveAspectRatio="none"
              role="img"
              aria-label="수익곡선"
              data-points={result.equity.length}
              data-pinned={pinned ? (curves.lines.find((line) => line.key === "a")?.values.filter((v) => v !== null).length ?? 0) : undefined}
              data-from={curves.dates[span.from]}
              data-to={curves.dates[span.to]}
              data-scale={log ? "log" : "linear"}
            >
              {drawn.ticks.map((tick) => (
                <line key={tick.value} x1="0" x2={W} y1={tick.at * EQUITY_H} y2={tick.at * EQUITY_H} className="bt-gridline" vectorEffect="non-scaling-stroke" />
              ))}
              <line x1="0" x2={W} y1={drawn.base * EQUITY_H} y2={drawn.base * EQUITY_H} className="bt-baseline" />
              {DRAW_ORDER.flatMap((key) => drawn.series.filter((s) => s.line.key === key).flatMap((s) => s.runs.map((points, i) => <polyline key={`${key}${i}`} points={points} className={LINE_CLASS[key]} vectorEffect="non-scaling-stroke" />)))}
              {dragged && <rect x={dragged.left * W} width={(dragged.right - dragged.left) * W} y="0" height={EQUITY_H} className="bt-brush" />}
              {crosshair}
            </svg>
            {readout}
          </div>
          <div className="bt-axis-y" aria-hidden="true">
            {drawn.ticks.map((tick) => (
              <span key={tick.value} className="bt-num" data-edge={edgeOf(tick.at)} style={{ top: percentOf(tick.at) }}>
                {tick.value.toLocaleString("ko-KR")}
              </span>
            ))}
          </div>
        </div>
        <div className="bt-plot-row">
          <div className="bt-underwater-box">
            <svg className="bt-drawdown" viewBox={`0 0 ${W} ${UNDERWATER_H}`} preserveAspectRatio="none" role="img" aria-label="Underwater — 고점 대비 낙폭">
              {drawn.depthTicks.map((tick) => (
                <line key={tick.value} x1="0" x2={W} y1={tick.at * UNDERWATER_H} y2={tick.at * UNDERWATER_H} className="bt-gridline" vectorEffect="non-scaling-stroke" />
              ))}
              {drawn.water.map((points, i) => (
                <polygon key={i} points={points} className="bt-drawdown-area" />
              ))}
              {crosshair}
            </svg>
            {drawn.episodes.map((episode) => (
              <span
                key={episode.rank}
                className="bt-episode-mark bt-num"
                data-rank={episode.rank}
                style={{
                  left: percentOf(share(episode.trough, span)),
                  top: percentOf(episode.depth / drawn.deepest),
                }}
                aria-hidden="true"
              >
                {episode.rank}
              </span>
            ))}
          </div>
          <div className="bt-axis-y" aria-hidden="true">
            {drawn.depthTicks.map((tick) => (
              <span key={tick.value} className="bt-num" data-edge={edgeOf(tick.at)} style={{ top: percentOf(tick.at) }}>
                {tick.value === 0 ? "0%" : `−${tick.value}%`}
              </span>
            ))}
          </div>
        </div>
        <div className="bt-plot-row">
          <div className="bt-axis-x" aria-hidden="true">
            {drawn.dateTicks.map((tick) => (
              <span key={tick.at} className="bt-num" style={{ left: percentOf(share(tick.at, span)) }}>
                {tick.label}
              </span>
            ))}
          </div>
        </div>
      </div>
      <Episodes
        episodes={drawn.episodes}
        dates={curves.dates}
        onPick={(episode) =>
          onFocus({
            range: rangeOf(curves.dates, episode.start, episode.end),
            month: null,
          })
        }
      />
      {illusion !== null && (
        <p className="bt-muted bt-num" aria-label="환상 곡선과의 차이">
          비용·체결 제약을 끈 환상 곡선보다 {Math.abs(illusion).toFixed(1)}%p {illusion >= 0 ? "낮습니다" : "높습니다"}
        </p>
      )}
    </figure>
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

function level(value: number): number {
  const size = Math.abs(value);
  if (size < 0.005) return 0;
  if (size < 0.02) return 1;
  if (size < 0.05) return 2;
  if (size < 0.1) return 3;
  return 4;
}

const directionOf = (value: number) => (value > 0 ? "up" : value < 0 ? "down" : undefined);

function HeatCell({ value }: { value: number | null }) {
  if (value === null) return <td className="bt-month" data-empty="" />;
  return (
    <td className="bt-month bt-num" data-dir={directionOf(value)} data-level={level(value)} data-value={value}>
      {formatPercent(value)}
    </td>
  );
}

const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);

export function MonthlyHeatmap({ months, dates, focus, onFocus }: { months: BacktestMonth[]; dates: string[]; focus: Focus; onFocus: (focus: Focus) => void }) {
  const heat = useMemo(() => heatOf(months), [months]);
  if (heat.rows.length === 0) return null;
  const pick = (month: string) => onFocus(focus.month === month ? { range: null, month: null } : { range: monthRange(dates, month), month });
  return (
    <section className="bt-section" aria-label="월별 수익률">
      <h2 className="bt-section-title">
        월별 수익률 <span className="bt-muted">칸을 누르면 수익곡선이 그 달로 좁혀지고 거래 탭도 그 달로 걸러집니다</span>
      </h2>
      <div className="bt-scroll">
        <table className="bt-months">
          <thead>
            <tr>
              <th scope="col">년</th>
              {MONTHS.map((m) => (
                <th key={m} scope="col">
                  {m}월
                </th>
              ))}
              <th scope="col">연간</th>
            </tr>
          </thead>
          <tbody>
            {heat.rows.map((row) => (
              <tr key={row.year} data-year={row.year}>
                <th scope="row" className="bt-num">
                  {row.year}
                </th>
                {row.cells.map((value, k) => {
                  if (value === null) return <td key={k} className="bt-month" data-empty="" />;
                  const month = monthKey(row.year, k + 1);
                  return (
                    <td key={k} className="bt-month bt-num" data-dir={directionOf(value)} data-level={level(value)} data-value={value} data-month={month}>
                      <button type="button" aria-pressed={focus.month === month} aria-label={`${month} ${formatPercent(value)}`} onClick={() => pick(month)}>
                        {formatPercent(value)}
                      </button>
                    </td>
                  );
                })}
                <HeatCell value={row.total} />
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr data-average="">
              <th scope="row">평균</th>
              {heat.averages.map((value, k) => (
                <HeatCell key={k} value={value} />
              ))}
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}
