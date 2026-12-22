import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { subscribeTheme } from "../../persist/theme";
import type { BacktestExitReason } from "../../api/generated/BacktestExitReason";
import type { BacktestTradeColumns } from "../../api/generated/BacktestTradeColumns";
import { direction } from "./compare";
import { dotsOf, findings, histogramOf, holdByReason, tenThousands, wholePercent, yearByRegime, type Dot, type Grid } from "./diagnostics";
import { REASON_LABEL } from "./trades";
import "./diagnostics.css";
import { TableHead } from "../ui/ColHead";

const W = 640;
const H = 320;
const PAD = 36;

const SHAPE: Record<BacktestExitReason, "circle" | "square" | "triangle" | "diamond" | "cross" | "plus"> = {
  signal: "circle",
  stop_loss: "cross",
  take_profit: "triangle",
  trailing_stop: "diamond",
  time_stop: "square",
  rebalance: "plus",
};

const SHAPE_MARK: Record<(typeof SHAPE)[BacktestExitReason], string> = { circle: "●", square: "■", triangle: "▲", diamond: "◆", cross: "✕", plus: "+" };

interface Frame {
  x: (mae: number) => number;
  y: (ret: number) => number;
  xLo: number;
  yLo: number;
  yHi: number;
}

function frameOf(dots: Dot[], stop: number | null): Frame {
  let xLo = Math.min(-1, stop === null ? 0 : -stop * 1.1);
  let yLo = -1;
  let yHi = 1;
  for (const dot of dots) {
    xLo = Math.min(xLo, dot.mae);
    yLo = Math.min(yLo, dot.ret);
    yHi = Math.max(yHi, dot.ret);
  }
  return { xLo, yLo, yHi, x: (mae) => PAD + ((mae - xLo) / (0 - xLo || 1)) * (W - PAD * 1.5), y: (ret) => H - PAD - ((ret - yLo) / (yHi - yLo || 1)) * (H - PAD * 1.5) };
}

function drawShape(ctx: CanvasRenderingContext2D, shape: (typeof SHAPE)[BacktestExitReason], x: number, y: number, r: number) {
  ctx.beginPath();
  if (shape === "circle") ctx.arc(x, y, r, 0, Math.PI * 2);
  else if (shape === "square") ctx.rect(x - r, y - r, r * 2, r * 2);
  else if (shape === "triangle") {
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r, y + r);
    ctx.lineTo(x - r, y + r);
    ctx.closePath();
  } else if (shape === "diamond") {
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x, y + r);
    ctx.lineTo(x - r, y);
    ctx.closePath();
  } else {
    const d = shape === "cross" ? r * 0.8 : r;
    if (shape === "cross") {
      ctx.moveTo(x - d, y - d);
      ctx.lineTo(x + d, y + d);
      ctx.moveTo(x + d, y - d);
      ctx.lineTo(x - d, y + d);
    } else {
      ctx.moveTo(x - d, y);
      ctx.lineTo(x + d, y);
      ctx.moveTo(x, y - d);
      ctx.lineTo(x, y + d);
    }
    ctx.stroke();
    return;
  }
  ctx.fill();
}

function Scatter({ columns, onPick }: { columns: BacktestTradeColumns; onPick: (index: number) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const dots = useMemo(() => dotsOf(columns), [columns]);
  const frame = useMemo(() => frameOf(dots, columns.stopLossPct), [dots, columns.stopLossPct]);
  const reasons = useMemo(() => [...new Set(dots.map((d) => d.reason))], [dots]);
  const [theme, setTheme] = useState(0);
  useEffect(() => subscribeTheme(() => setTheme((n) => n + 1)), []);
  useEffect(() => {
    const element = canvas.current;
    const ctx = element?.getContext("2d");
    if (!element || !ctx) return;
    const scale = window.devicePixelRatio || 1;
    element.width = W * scale;
    element.height = H * scale;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    const css = getComputedStyle(element);
    const color = (name: string) => css.getPropertyValue(name).trim() || "#888";
    ctx.clearRect(0, 0, W, H);
    ctx.strokeStyle = color("--line");
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(PAD, frame.y(0));
    ctx.lineTo(W - PAD / 2, frame.y(0));
    ctx.stroke();
    if (columns.stopLossPct !== null) {
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = color("--down");
      ctx.beginPath();
      ctx.moveTo(frame.x(-columns.stopLossPct), PAD / 2);
      ctx.lineTo(frame.x(-columns.stopLossPct), H - PAD);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.fillStyle = color("--text-3");
    ctx.font = `11px ${css.fontFamily}`;
    ctx.textBaseline = "middle";
    for (const v of [frame.yHi, 0, frame.yLo]) ctx.fillText(`${v > 0 ? "+" : ""}${v.toFixed(0)}%`, 2, frame.y(v));
    ctx.textBaseline = "alphabetic";
    ctx.fillText(`${frame.xLo.toFixed(0)}%`, frame.x(frame.xLo), H - PAD / 3);
    ctx.fillText("0%", frame.x(0) - 16, H - PAD / 3);
    if (columns.stopLossPct !== null) ctx.fillText(`손절 −${columns.stopLossPct.toFixed(1)}%`, frame.x(-columns.stopLossPct) + 4, PAD / 2 + 10);
    const tones = { up: color("--up"), down: color("--down"), flat: color("--text-3") };
    const radius = Math.max(1.5, Math.min(3, 400 / Math.sqrt(dots.length + 1)));
    ctx.globalAlpha = dots.length > 2000 ? 0.45 : 0.8;
    for (const dot of dots) {
      const tone = dot.ret > 0 ? tones.up : dot.ret < 0 ? tones.down : tones.flat;
      ctx.fillStyle = tone;
      ctx.strokeStyle = tone;
      drawShape(ctx, SHAPE[dot.reason], frame.x(dot.mae), frame.y(dot.ret), radius + Math.min(2, Math.log2(dot.bars + 1) / 3));
    }
    ctx.globalAlpha = 1;
  }, [dots, frame, columns.stopLossPct, theme]);
  const pick = (event: MouseEvent<HTMLCanvasElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const px = ((event.clientX - box.left) / box.width) * W;
    const py = ((event.clientY - box.top) / box.height) * H;
    let best: Dot | null = null;
    let distance = 64;
    for (const dot of dots) {
      const d = (frame.x(dot.mae) - px) ** 2 + (frame.y(dot.ret) - py) ** 2;
      if (d < distance) {
        distance = d;
        best = dot;
      }
    }
    if (best) onPick(best.index);
  };
  return (
    <figure className="bt-diag-figure">
      <figcaption className="bt-diag-caption">
        <span>가로 = 보유 중 가장 크게 밀린 폭(MAE) · 세로 = 끝난 수익률 · 모양 = 청산 사유 · 크기 = 보유 기간</span>
        <span className="bt-diag-legend">
          {reasons.map((reason) => (
            <span key={reason}>
              {SHAPE_MARK[SHAPE[reason]]} {REASON_LABEL[reason]}
            </span>
          ))}
        </span>
      </figcaption>
      <canvas ref={canvas} className="bt-diag-scatter" role="img" aria-label={`MFE/MAE 산점도, 거래 ${dots.length.toLocaleString("ko-KR")}건. 점을 누르면 그 거래의 타점을 엽니다`} data-points={dots.length} onClick={pick} />
    </figure>
  );
}

function Distribution({ columns }: { columns: BacktestTradeColumns }) {
  const h = useMemo(() => histogramOf(columns), [columns]);
  if (!h) return null;
  const peak = h.bins.reduce((most, b) => Math.max(most, b.count), 1);
  const lo = h.bins[0]!.from;
  const hi = h.bins.at(-1)!.to;
  const x = (v: number) => ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo || 1)) * 100;
  return (
    <figure className="bt-diag-figure">
      <figcaption className="bt-diag-caption">
        <span>수익률 분포 · 평균 {h.mean.toFixed(2)}% · 중앙값 {h.median.toFixed(2)}%</span>
      </figcaption>
      <svg className="bt-diag-hist" viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label="수익률 분포" data-bins={h.bins.length}>
        {h.bins.map((bin) => (
          <rect key={bin.from} x={x(bin.from) + 0.1} width={Math.max(0.2, x(bin.to) - x(bin.from) - 0.2)} y={40 - (bin.count / peak) * 38} height={(bin.count / peak) * 38} data-dir={bin.to <= 0 ? "down" : bin.from >= 0 ? "up" : undefined} />
        ))}
        <line x1={x(h.mean)} x2={x(h.mean)} y1="0" y2="40" className="bt-diag-mean" vectorEffect="non-scaling-stroke" />
        <line x1={x(h.median)} x2={x(h.median)} y1="0" y2="40" className="bt-diag-median" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="bt-diag-axis bt-num" aria-hidden="true">
        <span style={{ left: "0%" }}>{wholePercent(lo)}</span>
        {lo < 0 && hi > 0 && <span style={{ left: `${x(0)}%` }}>0%</span>}
        <span style={{ left: "100%" }}>{wholePercent(hi)}</span>
      </div>
      <p className="bt-diag-say" data-say="top">
        수익 상위 5%({h.topCount.toLocaleString("ko-KR")}건)를 빼면 총손익 <b data-dir={direction(h.withoutTop)}>{Math.round(h.withoutTop).toLocaleString("ko-KR")}원</b>, 전체는 {Math.round(h.total).toLocaleString("ko-KR")}원입니다.
      </p>
    </figure>
  );
}

function GridTable({ grid, label, rowsLabel }: { grid: Grid; label: string; rowsLabel: string }) {
  const most = grid.cells.flat().reduce((top, c) => Math.max(top, Math.abs(c.profit)), 1);
  return (
    <div className="bt-scroll">
      <table className="bt-diag-grid" aria-label={label}>
        <TableHead data-surface="page">
          <tr>
            <th scope="col">{rowsLabel}</th>
            {grid.cols.map((col, index) => (
              <th key={col} scope="col" data-group-edge={index === 0 ? "" : undefined}>
                {col}
              </th>
            ))}
          </tr>
        </TableHead>
        <tbody>
          {grid.rows.map((row, r) => (
            <tr key={row}>
              <th scope="row">{row}</th>
              {grid.cells[r]!.map((cell, c) => (
                <td key={grid.cols[c]} className="bt-num" data-dir={cell.count === 0 ? undefined : direction(cell.profit)} style={{ "--bt-cell": `${Math.round((Math.abs(cell.profit) / most) * 40)}%` } as CSSProperties}>
                  {cell.count === 0 ? "" : (
                    <>
                      <b>{tenThousands(cell.profit)}</b>
                      <span>{cell.count.toLocaleString("ko-KR")}건</span>
                    </>
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function TradeDiagnostics({ columns, onPick }: { columns: BacktestTradeColumns; onPick: (index: number) => void }) {
  const said = useMemo(() => findings(columns), [columns]);
  const hold = useMemo(() => holdByReason(columns), [columns]);
  const regime = useMemo(() => yearByRegime(columns), [columns]);
  if (columns.returnPct.length === 0) return <p className="bt-muted">닫힌 거래가 없어 거래 진단을 그릴 수 없습니다.</p>;
  return (
    <section className="bt-section bt-diag" aria-label="거래 진단">
      <h2 className="bt-section-title">
        <span className="page-section-title">거래 진단</span> <span className="bt-muted bt-num">{columns.closed > columns.returnPct.length ? `닫힌 거래 최근 ${columns.returnPct.length.toLocaleString("ko-KR")}건 / 전체 ${columns.closed.toLocaleString("ko-KR")}건` : `닫힌 거래 ${columns.closed.toLocaleString("ko-KR")}건`}</span>
      </h2>
      <Scatter columns={columns} onPick={onPick} />
      <ul className="bt-diag-findings">
        {said.map((f) => (
          <li key={f.key} data-finding={f.key}>
            {f.text}
          </li>
        ))}
      </ul>
      <Distribution columns={columns} />
      <h3 className="bt-diag-sub">보유 기간 × 청산 사유 <span className="bt-muted">칸 = 손익 합(만원), 아래 = 건수</span></h3>
      <GridTable grid={hold} label="보유 기간 × 청산 사유" rowsLabel="보유" />
      <h3 className="bt-diag-sub">연도 × 장세 <span className="bt-muted">장세 = 진입일 벤치마크 지수가 120일선 위/아래</span></h3>
      <GridTable grid={regime} label="연도 × 장세" rowsLabel="연도" />
    </section>
  );
}
