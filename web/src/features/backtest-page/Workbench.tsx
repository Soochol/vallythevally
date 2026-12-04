import { useId, useRef, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import type { BacktestBenchmark } from "../../api/generated/BacktestBenchmark";
import type { BacktestMetrics } from "../../api/generated/BacktestMetrics";
import { DialogFrame } from "../dialog/DialogParts";
import { benchmarkGroup } from "./benchmark";
import { direction, metricGroups } from "./compare";
import { clampSplit, SPLIT_PERCENT, SPLIT_STEP, trustGrade, type Check, type LayoutMode, type NarrowView, type WindowReturn } from "./workbench";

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

export function LayoutSwitch({ mode, onMode }: { mode: LayoutMode; onMode: (mode: LayoutMode) => void }) {
  return (
    <div className="bt-segment bt-mode" role="group" aria-label="배치" title="Ctrl+\로 레일을 접거나 펼칩니다">
      <button type="button" aria-pressed={mode === "studio"} onClick={() => onMode("studio")}>
        3단 스튜디오
      </button>
      <button type="button" aria-pressed={mode === "focus"} onClick={() => onMode("focus")}>
        2단 포커스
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

export function MetricsDrawer({ metrics, benchmark, onClose }: { metrics: BacktestMetrics; benchmark: BacktestBenchmark | null; onClose: () => void }) {
  const titleId = useId();
  return (
    <DialogFrame variant="drawer" solid panelClassName="dialog-raised bt-dialog bt-metrics-drawer" labelledBy={titleId} onClose={onClose} width="w-[min(560px,calc(100vw-24px))] h-full">
      <div className="bt-dialog-head">
        <h2 id={titleId}>전체 지표</h2>
        <button type="button" className="bt-tool" onClick={onClose}>
          닫기
        </button>
      </div>
      <div className="bt-dialog-body">
        <MetricSheet metrics={metrics} benchmark={benchmark} />
      </div>
    </DialogFrame>
  );
}

const TONE_LABEL: Record<Check["tone"], string> = { ok: "좋음", caution: "주의", info: "정보" };

const GRADE_LIGHT = { 좋음: "ok", 주의: "warn", 약함: "bad" } as const;

export function VerdictStrip({ checks, stale, onOpenVerify }: { checks: Check[]; stale: boolean; onOpenVerify: () => void }) {
  const grade = trustGrade(checks);
  const light = GRADE_LIGHT[grade];
  const cautions = checks.filter((check) => check.tone === "caution");
  const summary = cautions.length > 0 ? cautions.map((check) => `${check.title} 주의`).join(" · ") : "기본 신뢰도 점검을 통과했습니다.";
  return (
    <section className="bt-verdict" aria-label="판정 띠" data-light={light} data-grade={grade} data-stale={stale ? "" : undefined}>
      <div className="bt-verdict-lamp" aria-hidden="true">
        <i />
        <i />
        <i />
      </div>
      <div className="bt-verdict-main">
        <div className="bt-verdict-head">
          <strong>신뢰도 {grade}</strong>
          <span className="bt-verdict-summary">{summary}</span>
        </div>
        <div className="bt-verdict-sigs">
          {checks.map((check) => (
            <button key={check.key} type="button" className="bt-verdict-sig" data-tone={check.tone} title={check.text} onClick={onOpenVerify}>
              <span className="bt-dot" data-tone={check.tone} aria-hidden="true" />
              <span>{check.title}</span>
              <b>{TONE_LABEL[check.tone]}</b>
            </button>
          ))}
        </div>
      </div>
      <button type="button" className="bt-tool" onClick={onOpenVerify}>
        검증 열기
      </button>
    </section>
  );
}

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

const signedPct = (value: number) => `${value >= 0 ? "+" : "−"}${Math.abs(value).toFixed(1)}%`;

export function WindowReturns({ windows, benchName }: { windows: WindowReturn[]; benchName: string | null }) {
  if (windows.length === 0) return null;
  const peak = Math.max(5, ...windows.flatMap((w) => [Math.abs(w.returnPct), w.benchPct === null ? 0 : Math.abs(w.benchPct)]));
  const scale = (value: number) => `${Math.min(100, (Math.abs(value) / peak) * 100).toFixed(1)}%`;
  return (
    <section className="bt-section bt-windows" aria-label="구간별 수익률">
      <div className="bt-windows-head">
        <h2 className="bt-section-title">구간별 수익률</h2>
        <span className="bt-muted">전체 기간을 {windows.length}구간으로 나눈 수익률{benchName ? ` · ${benchName} 함께 표시` : ""}</span>
      </div>
      <ol className="bt-windows-grid">
        {windows.map((item) => (
          <li key={item.index} className="bt-window-card" data-window={item.index + 1}>
            <div className="bt-window-bars" aria-hidden="true">
              <div className="bt-window-half bt-window-pos">
                {item.returnPct >= 0 && <span className="bt-window-bar" data-dir="up" style={{ height: scale(item.returnPct) }} />}
                {item.benchPct !== null && item.benchPct >= 0 && <span className="bt-window-bar bt-window-bench" style={{ height: scale(item.benchPct) }} />}
              </div>
              <div className="bt-window-half bt-window-neg">
                {item.returnPct < 0 && <span className="bt-window-bar" data-dir="down" style={{ height: scale(item.returnPct) }} />}
                {item.benchPct !== null && item.benchPct < 0 && <span className="bt-window-bar bt-window-bench" style={{ height: scale(item.benchPct) }} />}
              </div>
            </div>
            <strong className="bt-num" data-dir={direction(item.returnPct)}>
              {signedPct(item.returnPct)}
            </strong>
            {item.benchPct !== null && <span className="bt-muted bt-num">{benchName ?? "지수"} {signedPct(item.benchPct)}</span>}
            <span className="bt-muted bt-num">구간 {item.index + 1} · {item.from.slice(0, 7)}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
