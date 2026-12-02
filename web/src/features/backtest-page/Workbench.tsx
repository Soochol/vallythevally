import { useRef, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import type { BacktestBenchmark } from "../../api/generated/BacktestBenchmark";
import type { BacktestMetrics } from "../../api/generated/BacktestMetrics";
import { benchmarkGroup } from "./benchmark";
import { metricGroups } from "./compare";
import { clampSplit, SPLIT_PERCENT, SPLIT_STEP, type Check, type Mode, type NarrowView } from "./workbench";

interface TabBarProps<T extends string> {
  label: string;
  idPrefix: string;
  tabs: ReadonlyArray<{ id: T; label: ReactNode }>;
  active: T;
  onPick: (id: T) => void;
}

const tabId = (prefix: string, id: string) => `${prefix}-tab-${id}`;
const panelId = (prefix: string, id: string) => `${prefix}-panel-${id}`;

function nextTab(key: string, at: number, count: number): number | null {
  switch (key) {
    case "Home":
      return 0;
    case "End":
      return count - 1;
    case "ArrowRight":
      return (at + 1) % count;
    case "ArrowLeft":
      return (at - 1 + count) % count;
    default:
      return null;
  }
}

export function TabBar<T extends string>({ label, idPrefix, tabs, active, onPick }: TabBarProps<T>) {
  const refs = useRef(new Map<T, HTMLButtonElement>());
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = nextTab(event.key, tabs.findIndex((tab) => tab.id === active), tabs.length);
    if (next === null) return;
    event.preventDefault();
    const id = tabs[next]!.id;
    onPick(id);
    refs.current.get(id)?.focus();
  };
  return (
    <div role="tablist" aria-label={label} className="bt-tabs" onKeyDown={move}>
      {tabs.map((tab) => (
        <button
          key={tab.id}
          ref={(node) => {
            if (node) refs.current.set(tab.id, node);
            else refs.current.delete(tab.id);
          }}
          type="button"
          role="tab"
          id={tabId(idPrefix, tab.id)}
          aria-selected={tab.id === active}
          aria-controls={panelId(idPrefix, tab.id)}
          tabIndex={tab.id === active ? 0 : -1}
          onClick={() => onPick(tab.id)}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}

export function TabPanel({ idPrefix, id, active, className, children }: { idPrefix: string; id: string; active: boolean; className?: string; children: ReactNode }) {
  return (
    <div role="tabpanel" id={panelId(idPrefix, id)} aria-labelledby={tabId(idPrefix, id)} hidden={!active} className={`bt-tabpanel ${className ?? ""}`}>
      {children}
    </div>
  );
}

export function ModeSwitch({ mode, onMode }: { mode: Mode; onMode: (mode: Mode) => void }) {
  return (
    <div className="bt-segment bt-mode" role="group" aria-label="화면 모드" title="Ctrl+\로 바꿉니다">
      <button type="button" aria-pressed={mode === "write"} onClick={() => onMode("write")}>
        작성
      </button>
      <button type="button" aria-pressed={mode === "analyze"} onClick={() => onMode("analyze")}>
        분석
      </button>
    </div>
  );
}

export function ViewSwitch({ view, onView }: { view: NarrowView; onView: (view: NarrowView) => void }) {
  return (
    <div className="bt-segment bt-views" role="group" aria-label="코드와 결과 전환">
      <button type="button" aria-pressed={view === "code"} onClick={() => onView("code")}>
        코드
      </button>
      <button type="button" aria-pressed={view === "result"} onClick={() => onView("result")}>
        결과
      </button>
    </div>
  );
}

export function Splitter({ split, container, onSplit }: { split: number; container: RefObject<HTMLElement | null>; onSplit: (split: number) => void }) {
  const at = (clientX: number) => {
    const box = container.current?.getBoundingClientRect();
    return box && box.width > 0 ? clampSplit((clientX - box.left) / box.width) : split;
  };
  return (
    <div
      className="bt-splitter"
      role="separator"
      aria-orientation="vertical"
      aria-label="코드와 결과 경계"
      aria-valuemin={SPLIT_PERCENT.min}
      aria-valuemax={SPLIT_PERCENT.max}
      aria-valuenow={Math.round(split * 100)}
      tabIndex={0}
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) onSplit(at(event.clientX));
      }}
      onPointerUp={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        onSplit(clampSplit(split + (event.key === "ArrowLeft" ? -SPLIT_STEP : SPLIT_STEP)));
      }}
    />
  );
}

export function MetricSheet({ metrics, benchmark }: { metrics: BacktestMetrics; benchmark: BacktestBenchmark | null }) {
  const groups = benchmark ? [...metricGroups(metrics), benchmarkGroup(benchmark)] : metricGroups(metrics);
  return (
    <section className="bt-section" aria-label="지표 전체">
      <h2 className="bt-section-title">지표 전체</h2>
      {groups.map((group) => (
        <section key={group.key} className="bt-sheet-group" aria-label={group.label} data-group={group.key}>
          <h3 className="bt-sheet-title">{group.label}</h3>
          <dl className="bt-sheet">
            {group.rows.map((row) => (
              <div key={row.key} data-metric={row.key}>
                <dt>{row.label}</dt>
                <dd className="bt-num">{row.value}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </section>
  );
}

const TONE_LABEL: Record<Check["tone"], string> = { ok: "좋음", caution: "주의", info: "정보" };

export function CheckList({ checks }: { checks: Check[] }) {
  return (
    <section className="bt-section" aria-label="신뢰도 점검">
      <h2 className="bt-section-title">신뢰도 점검</h2>
      <ul className="bt-checks">
        {checks.map((check) => (
          <li key={check.key} data-check={check.key} data-tone={check.tone}>
            <span className="bt-check-tone">{TONE_LABEL[check.tone]}</span>
            <b>{check.title}</b>
            <span>{check.text}</span>
            {check.lean && (
              <span className="bt-check-lean">
                결과가 기우는 쪽: <b>{check.lean}</b>
              </span>
            )}
            {check.remedy && <span className="bt-check-remedy">줄이려면: {check.remedy}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
