import { useEffect, useMemo, useRef, useState } from "react";
import { sweepEvents } from "../../api/backtest";
import type { BacktestParamSpec } from "../../api/generated/BacktestParamSpec";
import type { SweepAxis } from "../../api/generated/SweepAxis";
import { largestFirst, previewCells } from "./report/neighborMap";
import type { NeighborCell } from "./verdict";
import { failureText } from "./failureText";
import { shapeOf, type Located } from "./codeText";
import { emptyGrid, metricText, metricValue, shades, SWEEP_METRICS, verdict, type Grid, type SweepMetric } from "./sensitivity";
import { terrainOfSweep, type TerrainSummary } from "./verdict";
import { newId } from "./drawer";

interface Props {
  source: string;
  written: Located | null;
  params: (BacktestParamSpec & { value: number })[];
  neighbors: NeighborCell[] | null;
  neighborParams: (BacktestParamSpec & { value: number })[];
  outdated: boolean;
  checking: boolean;
  onApply: (x: { id: number; value: number }, y: { id: number; value: number } | null) => void;
  onTerrain?: (terrain: TerrainSummary | null) => void;
}

interface SweepMap {
  basis: string | null;
  x: SweepAxis;
  y: SweepAxis | null;
  grid: Grid;
  errors: number;
}

const nameOf = (param: BacktestParamSpec) => param.label ?? param.name ?? `param ${param.id + 1}`;

const axesOf = (map: Pick<SweepMap, "x" | "y">) => [map.x.id, ...(map.y ? [map.y.id] : [])];

export function SweepPanel({ source, written, params, neighbors, neighborParams, outdated, checking, onApply, onTerrain }: Props) {
  const [session] = useState(newId);
  const [xId, setXId] = useState<number | null>(null);
  const [yId, setYId] = useState<number | null>(null);
  const [metric, setMetric] = useState<SweepMetric>("cagr");
  const [map, setMap] = useState<SweepMap | null>(null);
  const shownMap = map && (written === null || shapeOf(written, axesOf(map)) === map.basis) ? map : null;
  const current = written !== null;
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [state, setState] = useState<{ tone: "info" | "error"; text: string } | null>(null);
  const [running, setRunning] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const terrain = useMemo(() => (params.length > 0 && shownMap ? terrainOfSweep(shownMap.grid, metric, shownMap.x, shownMap.y) : null), [params.length, shownMap, metric]);
  const onTerrainRef = useRef(onTerrain);
  useEffect(() => {
    onTerrainRef.current = onTerrain;
  }, [onTerrain]);
  useEffect(() => {
    onTerrainRef.current?.(terrain);
  }, [terrain]);
  const ids = params.map((p) => p.id);
  const x = xId !== null && ids.includes(xId) ? xId : (params[0]?.id ?? null);
  const yFallback = params.find((p) => p.id !== x)?.id ?? null;
  const y = yId !== null && ids.includes(yId) && yId !== x ? yId : yId === -1 ? null : yFallback;
  if (params.length === 0) return null;
  const start = async () => {
    if (x === null) return;
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    setRunning(true);
    setState(null);
    setMap(null);
    let done = 0;
    let total = 0;
    try {
      for await (const event of sweepEvents({ source, x, y, session, segment: "in_sample" }, abort.signal)) {
        if (event.kind === "started") {
          total = event.cells;
          setProgress({ done: 0, total });
          setMap({ basis: written ? shapeOf(written, axesOf(event)) : null, x: event.x, y: event.y, grid: emptyGrid(event.x.values.length, event.y?.values.length ?? 1), errors: 0 });
        } else if (event.kind === "cell") {
          done += 1;
          setProgress({ done, total });
          setMap((m) => {
            if (!m) return m;
            const grid = m.grid.map((row) => row.slice());
            grid[event.y]![event.x] = event.metrics;
            return { ...m, grid, errors: m.errors + (event.error ? 1 : 0) };
          });
        } else if (event.kind === "done") {
          setState({ tone: "info", text: `${event.cells}칸을 ${(event.elapsedMs / 1000).toFixed(1)}초에 계산했습니다` });
        } else {
          setState({ tone: "error", text: `${event.reason}. ${event.cells}칸까지 계산했습니다` });
        }
      }
    } catch (error: unknown) {
      if (abort.signal.aborted) setState({ tone: "info", text: `취소했습니다. ${done}칸까지 계산했습니다` });
      else setState({ tone: "error", text: failureText(error, "둘레 값을 계산하지 못했습니다") });
    } finally {
      if (controller.current === abort) controller.current = null;
      setRunning(false);
    }
  };
  const cancel = () => controller.current?.abort();
  const valueOf = (id: number) => params.find((param) => param.id === id)?.value;
  const fits = (id: number, value: number) => params.some((param) => param.id === id && value >= param.low && value <= param.high);
  const shaded = shownMap ? shades(shownMap.grid, metric) : null;
  const judged = shownMap ? verdict(shownMap.grid, metric, shownMap.x, shownMap.y) : null;
  return (
    <section className="bt-sweep" aria-label="감도 지도">
      <div className="bt-sweep-head">
        <h2 className="bt-section-title page-part-title">{judged === null ? "다른 숫자였다면 어땠을까요" : judged.kind === "plateau" ? "둘레 값도 비슷하게 나왔습니다" : "한 값에서만 잘 나왔습니다"}</h2>
        <span className="bt-muted">칸마다 그 숫자로 다시 돌린 값입니다. 떼어 둔 구간은 빼고 셈하며, 누르면 그 값으로 바뀝니다.</span>
      </div>
      {!shownMap &&
        (neighbors ? (
          <div className="bt-preview" data-stale={outdated ? "" : undefined} role="group" aria-label="바로 둘레 값" data-rows={neighbors.some((cell) => cell.dy !== 0) ? 3 : 1}>
            {previewCells(neighbors, neighborParams).map((cell) => (
              <button
                key={cell.key}
                type="button"
                className="bt-preview-cell bt-num"
                data-dir={cell.dir}
                data-level={cell.level}
                aria-current={cell.current ? "true" : undefined}
                aria-label={cell.where ? `${cell.where}: ${cell.text}` : cell.text}
                title={cell.where ?? undefined}
                disabled={!current || outdated || cell.move === null}
                onClick={() => cell.move && onApply(cell.move.x, cell.move.y)}
              >
                {cell.text}
              </button>
            ))}
          </div>
        ) : (
          <div className="bt-preview-empty" role="status">
            {checking ? "둘레 값을 확인하고 있습니다." : "전체 지도를 계산하면 여기에 보입니다."}
          </div>
        ))}
      {!shownMap && neighbors && neighborParams.length > 0 && (
        <p className="bt-muted">
          가로는 {nameOf(neighborParams[0]!)}{neighborParams[1] ? `, 세로는 ${nameOf(neighborParams[1])}` : ""}입니다. {outdated ? "고치기 전 결과의 둘레 값입니다." : "테두리가 지금 값입니다."}
        </p>
      )}
      <div className="bt-sweep-controls">
        <label>
          가로 축
          <select aria-label="가로 축" value={x ?? ""} disabled={running} onChange={(event) => setXId(Number(event.target.value))}>
            {params.map((p) => (
              <option key={p.id} value={p.id}>
                {nameOf(p)}
              </option>
            ))}
          </select>
        </label>
        <label>
          세로 축
          <select aria-label="세로 축" value={y ?? -1} disabled={running} onChange={(event) => setYId(Number(event.target.value))}>
            <option value={-1}>없음</option>
            {params
              .filter((p) => p.id !== x)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {nameOf(p)}
                </option>
              ))}
          </select>
        </label>
        <label>
          지표
          <select aria-label="지표" value={metric} onChange={(event) => setMetric(event.target.value as SweepMetric)}>
            {SWEEP_METRICS.map((m) => (
              <option key={m.key} value={m.key}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        {running ? (
          <button type="button" className="bt-tool" onClick={cancel}>
            취소
          </button>
        ) : (
          <button type="button" className="bt-tool" disabled={!current || x === null} onClick={() => void start()}>
            전체 지도 계산
          </button>
        )}
        {progress && (running || !map || shownMap) && (
          <span className="bt-muted bt-num" role="progressbar" aria-label="계산 진행" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}>
            {progress.done}/{progress.total}칸
          </span>
        )}
      </div>
      {state && (running || !map || shownMap) && (
        <p className={state.tone === "info" ? "bt-muted" : "bt-banner bt-banner-warning"} role="status" aria-label="계산 상태">
          {state.text}
        </p>
      )}
      {judged && (
        <p className="bt-sweep-verdict" data-kind={judged.kind} aria-label="감도 판정">
          {judged.text}
        </p>
      )}
      {shownMap && shaded && (
        <div className="bt-sweep-scroll">
          <table className="bt-sweep-grid" aria-label={`${shownMap.y ? `${shownMap.y.label} × ` : ""}${shownMap.x.label} 감도`}>
            <thead className="sr-only">
              <tr>
                <th scope="col">
                  <span className="sr-only">{shownMap.y ? `${shownMap.y.label} ↓ · ${shownMap.x.label} →` : shownMap.x.label}</span>
                </th>
                {shownMap.x.values.map((v) => (
                  <th key={v} scope="col">
                    <span className="sr-only">{v}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(shownMap.y ? largestFirst(shownMap.y.values) : [0]).map((cy) => (
                <tr key={cy}>
                  <th scope="row" className="bt-num">
                    {shownMap.y ? shownMap.y.values[cy] : ""}
                  </th>
                  {shownMap.grid[cy]!.map((cell, cx) => {
                    const value = cell ? metricValue(metric, cell) : null;
                    const shade = shaded[cy]?.[cx] ?? null;
                    const where = shownMap.y ? `${shownMap.x.label} ${shownMap.x.values[cx]}, ${shownMap.y.label} ${shownMap.y.values[cy]}` : `${shownMap.x.label} ${shownMap.x.values[cx]}`;
                    const here = shownMap.x.values[cx] === valueOf(shownMap.x.id) && (!shownMap.y || shownMap.y.values[cy] === valueOf(shownMap.y.id));
                    return (
                      <td key={cx} data-dir={shade?.dir} data-level={shade?.level} data-best={judged && judged.x === cx && judged.y === cy ? "" : undefined} data-current={here ? "" : undefined}>
                        {cell ? (
                          <button
                            type="button"
                            className="bt-num"
                            disabled={!current || !fits(shownMap.x.id, shownMap.x.values[cx]!) || (shownMap.y !== null && !fits(shownMap.y.id, shownMap.y.values[cy]!))}
                            aria-label={`${where}: ${metricText(metric, value)}`}
                            aria-current={here ? "true" : undefined}
                            onClick={() => onApply({ id: shownMap.x.id, value: shownMap.x.values[cx]! }, shownMap.y ? { id: shownMap.y.id, value: shownMap.y.values[cy]! } : null)}
                          >
                            {metricText(metric, value)}
                          </button>
                        ) : (
                          <span className="bt-muted">·</span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
            <tfoot aria-hidden="true">
              <tr>
                <td />
                {shownMap.x.values.map((v) => (
                  <td key={v} className="bt-num">
                    {v}
                  </td>
                ))}
              </tr>
              <tr>
                <td />
                <td colSpan={shownMap.x.values.length}>{shownMap.y ? `가로 ${shownMap.x.label}, 세로 ${shownMap.y.label}` : shownMap.x.label}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </section>
  );
}
