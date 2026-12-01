import { useRef, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import type { BacktestMetrics } from "../../api/generated/BacktestMetrics";
import { metricSheet } from "./compare";
import { clampSplit, SPLIT_STEP, type Check, type Mode, type NarrowView } from "./workbench";

interface TabBarProps<T extends string> {
  label: string;
  idPrefix: string;
  tabs: ReadonlyArray<{ id: T; label: ReactNode }>;
  active: T;
  onPick: (id: T) => void;
  className?: string;
}

export const tabId = (prefix: string, id: string) => `${prefix}-tab-${id}`;
export const panelId = (prefix: string, id: string) => `${prefix}-panel-${id}`;

export function TabBar<T extends string>({ label, idPrefix, tabs, active, onPick, className }: TabBarProps<T>) {
  const refs = useRef(new Map<T, HTMLButtonElement>());
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const steps: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1 };
    const at = tabs.findIndex((tab) => tab.id === active);
    const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : steps[event.key] === undefined ? null : (at + steps[event.key]! + tabs.length) % tabs.length;
    if (next === null) return;
    event.preventDefault();
    const id = tabs[next]!.id;
    onPick(id);
    refs.current.get(id)?.focus();
  };
  return (
    <div role="tablist" aria-label={label} className={`bt-tabs ${className ?? ""}`} onKeyDown={move}>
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
      aria-valuemin={25}
      aria-valuemax={70}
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
        const step = event.key === "ArrowLeft" ? -SPLIT_STEP : event.key === "ArrowRight" ? SPLIT_STEP : 0;
        if (step === 0) return;
        event.preventDefault();
        onSplit(clampSplit(split + step));
      }}
    />
  );
}

export function MetricSheet({ metrics }: { metrics: BacktestMetrics }) {
  return (
    <section className="bt-section" aria-label="지표 전체">
      <h2 className="bt-section-title">지표 전체</h2>
      <dl className="bt-sheet">
        {metricSheet(metrics).map((row) => (
          <div key={row.key} data-metric={row.key}>
            <dt>{row.label}</dt>
            <dd className="bt-num">{row.value}</dd>
          </div>
        ))}
      </dl>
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
          </li>
        ))}
      </ul>
    </section>
  );
}
