import { Fragment, type CSSProperties, useLayoutEffect, useRef, useState } from "react";
import type { Market } from "../../api/generated/Market";
import { formatKstClock } from "../../lib/time";
import { LineSwatch } from "./FlowPlot";
import { MarketSection } from "./MarketSection";
import { INSTITUTION_DETAIL_LINES, LINE_LABEL, OTHER_LINES, TOGGLE_LINES, type ToggleLine } from "./cumulativeLines";
import { MARKET_LABEL } from "./derivedFormat";
import type { DetailCoverage, FlowFigures } from "./flowFigures";
import { PERIOD_LABEL, type FlowPeriod } from "./flowPeriod";
import { signedEok, toneOf } from "./marketFormat";
import { sectionOf } from "./marketSections";
import { useFlowFigures } from "./useFlowFigures";
import { findScrollRoot } from "./useInView";

const DETAIL = sectionOf("detail");
const MISSING = "—";
const CELL_HEIGHT = 76;
const LABEL_PAD = 17;
const USABLE_HEIGHT = CELL_HEIGHT - LABEL_PAD * 2;
const LABEL_HEIGHT = 16;

interface RowScale {
  readonly range: number;
  readonly zero: number;
}

function rowScaleOf(figures: FlowFigures | null): RowScale {
  let max = 0;
  let min = 0;
  for (const line of TOGGLE_LINES) {
    const value = figures?.[line] ?? null;
    if (value === null) continue;
    if (value > max) max = value;
    if (value < min) min = value;
  }
  const range = max - min;
  if (range === 0) return { range: 0, zero: CELL_HEIGHT / 2 };
  return { range, zero: LABEL_PAD + (max / range) * USABLE_HEIGHT };
}

function formatCoverageText(kospi: DetailCoverage | null, kosdaq: DetailCoverage | null): string | null {
  if (kospi !== null && kosdaq !== null) {
    if (kospi.days === kosdaq.days && kospi.total === kosdaq.total) {
      return `${kospi.days}/${kospi.total}일`;
    }
    return `코스피 ${kospi.days}/${kospi.total}일 · 코스닥 ${kosdaq.days}/${kosdaq.total}일`;
  }
  if (kospi !== null) return `코스피 ${kospi.days}/${kospi.total}일`;
  if (kosdaq !== null) return `코스닥 ${kosdaq.days}/${kosdaq.total}일`;
  return null;
}

function formatCellValue(value: number | null): string {
  if (value === null) return MISSING;
  const rounded = Math.round(value);
  return rounded === 0 ? "0" : signedEok(rounded);
}

function MarketBarRow({
  market,
  figures,
  lines,
  hotLine,
  canToggle,
  onToggle,
  onHover,
}: {
  market: Market;
  figures: FlowFigures | null;
  lines: ReadonlySet<ToggleLine>;
  hotLine: ToggleLine | null;
  canToggle: (line: ToggleLine) => boolean;
  onToggle: (line: ToggleLine) => void;
  onHover: (line: ToggleLine | null) => void;
}) {
  const scale = rowScaleOf(figures);
  const instTotal = figures?.institution ?? null;
  const renderCell = (line: ToggleLine) => {
    const value = figures?.[line] ?? null;
    const on = lines.has(line);
    const hot = hotLine === line;
    const enabled = canToggle(line);
    const barHeight =
      value === null || value === 0 || scale.range === 0
        ? 0
        : Math.max(1.5, (Math.abs(value) / scale.range) * USABLE_HEIGHT);
    const up = value === null || value >= 0;
    const barTop = up ? scale.zero - barHeight : scale.zero;
    const labelTop = up ? scale.zero - barHeight - LABEL_HEIGHT : scale.zero + barHeight + 2;
    const cellStyle = { "--mk-dt-zero": `${scale.zero}px` } as CSSProperties;
    return (
      <div
        key={`${market}-${line}`}
        className="mk-dt-cell"
        data-market={market}
        data-line={line}
        data-on={on ? "" : undefined}
        data-hot={hot ? "" : undefined}
        data-disabled={!enabled ? "" : undefined}
        style={cellStyle}
        onClick={() => {
          if (enabled) onToggle(line);
        }}
        onPointerEnter={() => onHover(line)}
      >
        {barHeight > 0 && (
          <i
            data-dir={up ? "up" : "down"}
            style={{ height: `${barHeight}px`, top: `${barTop}px` }}
            aria-hidden="true"
          />
        )}
        <b
          className="mk-num"
          data-tone={value === null ? undefined : toneOf(value)}
          style={{ top: `${labelTop}px` }}
        >
          {formatCellValue(value)}
        </b>
      </div>
    );
  };

  return (
    <Fragment>
      <div className="mk-dt-market" data-market={market}>
        <b>{MARKET_LABEL[market]}</b>
        <span>
          기관계{" "}
          <em className="mk-num" data-tone={instTotal === null ? undefined : toneOf(instTotal)}>
            {instTotal === null ? MISSING : signedEok(Math.round(instTotal))}
          </em>
        </span>
      </div>
      {INSTITUTION_DETAIL_LINES.map(renderCell)}
      <div aria-hidden="true" />
      {OTHER_LINES.map(renderCell)}
    </Fragment>
  );
}

export function InstitutionDetailSection({
  period,
  lines,
  onToggle,
  enabled,
}: {
  period: FlowPeriod;
  lines: ReadonlySet<ToggleLine>;
  onToggle: (line: ToggleLine) => void;
  enabled: boolean;
}) {
  const isToday = period === "today";
  const kospi = useFlowFigures("kospi", period, enabled);
  const kosdaq = useFlowFigures("kosdaq", period, enabled);

  const [hotLine, setHotLine] = useState<ToggleLine | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const pendingAnchorRef = useRef<{ element: HTMLDivElement; top: number } | null>(null);

  const toggleWithAnchor = (line: ToggleLine) => {
    const element = wrapRef.current;
    if (element !== null) {
      pendingAnchorRef.current = { element, top: element.getBoundingClientRect().top };
    }
    onToggle(line);
  };

  useLayoutEffect(() => {
    const pending = pendingAnchorRef.current;
    if (pending === null) return;
    pendingAnchorRef.current = null;
    const delta = pending.element.getBoundingClientRect().top - pending.top;
    if (delta === 0) return;
    const root = findScrollRoot(pending.element) ?? document.scrollingElement;
    if (root !== null) root.scrollTop += delta;
  }, [lines]);

  const latestAt =
    kospi.latestAt === null
      ? kosdaq.latestAt
      : kosdaq.latestAt === null
        ? kospi.latestAt
        : Math.max(kospi.latestAt, kosdaq.latestAt);
  const clock = isToday && latestAt !== null ? formatKstClock(latestAt) : null;
  const coverageText = isToday ? null : formatCoverageText(kospi.detailCoverage, kosdaq.detailCoverage);

  const meta = isToday ? (
    clock !== null ? `오늘 누적 · ${clock}` : "오늘 누적"
  ) : (
    <>
      {`최근 ${PERIOD_LABEL[period]} 누적`}
      {coverageText !== null && (
        <>
          {" · "}
          <span className="mk-num" data-testid="institution-detail-coverage">{coverageText}</span>
        </>
      )}
    </>
  );

  const canToggle = (line: ToggleLine) =>
    lines.has(line) || (kospi.figures?.[line] ?? null) !== null || (kosdaq.figures?.[line] ?? null) !== null;

  const renderNameButton = (line: ToggleLine) => {
    const on = lines.has(line);
    const hot = hotLine === line;
    const interactive = canToggle(line);
    return (
      <button
        key={line}
        type="button"
        className="mk-dt-name"
        data-line={line}
        aria-pressed={on}
        data-on={on ? "" : undefined}
        data-hot={hot ? "" : undefined}
        disabled={!interactive}
        onClick={() => toggleWithAnchor(line)}
        onPointerEnter={() => setHotLine(line)}
      >
        {on && <LineSwatch line={line} />}
        {LINE_LABEL[line]}
      </button>
    );
  };

  return (
    <MarketSection section={DETAIL} meta={meta}>
      <div className="mk-dt-wrap" ref={wrapRef}>
        <div className="mk-dt" data-testid="institution-detail" onPointerLeave={() => setHotLine(null)}>
          <div aria-hidden="true" />
          <div className="mk-dt-group" data-group-span="inst">기관</div>
          <div aria-hidden="true" />
          <div className="mk-dt-group" data-group-span="other">그 밖의 주체</div>

          <div aria-hidden="true" />
          {INSTITUTION_DETAIL_LINES.map(renderNameButton)}
          <div aria-hidden="true" />
          {OTHER_LINES.map(renderNameButton)}

          <MarketBarRow
            market="kospi"
            figures={kospi.figures}
            lines={lines}
            hotLine={hotLine}
            canToggle={canToggle}
            onToggle={toggleWithAnchor}
            onHover={setHotLine}
          />
          <MarketBarRow
            market="kosdaq"
            figures={kosdaq.figures}
            lines={lines}
            hotLine={hotLine}
            canToggle={canToggle}
            onToggle={toggleWithAnchor}
            onHover={setHotLine}
          />

          <p className="mk-dt-hint">
            이름을 누르면 위 코스피·코스닥 그래프에 선이 켜집니다. 막대 길이는 같은 시장 안에서만 비교하세요.
          </p>
        </div>

        <table className="mk-dt-list mk-num" aria-label="기관 세부 순매수">
          <thead>
            <tr>
              <th scope="col">주체</th>
              <th scope="col">코스피</th>
              <th scope="col">코스닥</th>
            </tr>
          </thead>
          <tbody>
            {TOGGLE_LINES.map((line) => {
              const on = lines.has(line);
              const interactive = canToggle(line);
              const kp = kospi.figures?.[line] ?? null;
              const kq = kosdaq.figures?.[line] ?? null;
              return (
                <tr key={line} data-line={line} data-on={on ? "" : undefined}>
                  <th scope="row">
                    <button
                      type="button"
                      className="mk-dt-list-btn"
                      data-line={line}
                      aria-pressed={on}
                      disabled={!interactive}
                      onClick={() => toggleWithAnchor(line)}
                    >
                      {on && <LineSwatch line={line} />}
                      {LINE_LABEL[line]}
                    </button>
                  </th>
                  <td data-tone={kp === null ? undefined : toneOf(kp)}>{formatCellValue(kp)}</td>
                  <td data-tone={kq === null ? undefined : toneOf(kq)}>{formatCellValue(kq)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </MarketSection>
  );
}
