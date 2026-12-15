import { useEffect, useState } from "react";
import type { LiveCadence } from "../../api/generated/LiveCadence";
import { serverNow, useServerClock } from "../../api/serverClock";
import { PlayIcon, SpinnerIcon, StopIcon } from "../../ui/icons";
import { isLiveActive, type LivePhase } from "./useScreenerLive";

const CADENCE_LABEL: Record<LiveCadence, string> = {
  snapshot: "자료 따라(30초)",
  micro_live: "자료 따라(5초)",
  minute_confirmed: "분봉 확정 시",
  minute_current: "분봉 진행 중",
  local_collect: "로컬(60초)",
  closed: "장 마감",
};

function useSecondTick(enabled: boolean): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => setTick((n) => n + 1), 1_000);
    return () => clearInterval(timer);
  }, [enabled]);
  return tick;
}

export interface LiveControlProps {
  phase: LivePhase;
  disabled: boolean;
  title?: string;
  showShortcut?: boolean;
  compact?: boolean;
  onToggle(): void;
}

export function LiveControl({ phase, disabled, title, showShortcut = false, compact = true, onToggle }: LiveControlProps) {
  const active = isLiveActive(phase);
  const label = active ? "중지" : "실행";
  const buttonTitle = active ? "중지 (Ctrl+Enter)" : (title ?? "실행 (Ctrl+Enter)");
  const sizeClass = compact ? "btn-sm gap-1" : "h-[var(--ctl-m)] gap-2 px-4 text-s";
  const toneClass = active
    ? "btn border-accent bg-accent-soft text-accent hover:bg-raised"
    : "btn";

  return (
    <button
      type="button"
      title={buttonTitle}
      aria-label={label}
      aria-pressed={active}
      aria-keyshortcuts="Control+Enter Meta+Enter"
      data-live-state={phase.kind}
      className={`${toneClass} flex flex-none items-center ${sizeClass} disabled:cursor-not-allowed disabled:text-[var(--text-off)] phone:h-11 phone:min-w-11`}
      disabled={!active && disabled}
      onClick={onToggle}
    >
      {phase.kind === "polling" ? <SpinnerIcon /> : active ? <StopIcon /> : <PlayIcon />}
      {label}
      {showShortcut && <kbd className="ml-1 text-xs phone:hidden">Ctrl+↵</kbd>}
    </button>
  );
}

export function LiveStatusLine({ phase }: { phase: LivePhase }) {
  const needsTick = phase.kind === "waiting" || phase.kind === "backoff";
  useSecondTick(needsTick);
  const serverTimeOrigin = useServerClock((s) => s.serverTimeOrigin);
  const nowMs = serverNow(serverTimeOrigin);

  if (phase.kind === "idle") return null;

  if (phase.kind === "polling") {
    return (
      <span data-live-status="polling" role="status" className="inline-flex min-w-0 items-center gap-1 truncate text-xs text-accent">
        <SpinnerIcon size={11} />
        <span className="truncate">자동 갱신 중</span>
      </span>
    );
  }

  if (phase.kind === "waiting") {
    const ageSecs = Math.max(0, Math.floor((nowMs - phase.lastCheckedAt) / 1_000));
    const remainSecs = Math.max(0, Math.ceil((phase.nextCheckAt - nowMs) / 1_000));
    return (
      <span data-live-status="waiting" role="status" title={`자동 갱신 · ${CADENCE_LABEL[phase.cadence]} · 다음 약 ${remainSecs}초`} className="inline-flex min-w-0 items-center gap-2 truncate text-xs text-text-2">
        <span aria-hidden="true" className="h-1.5 w-1.5 flex-none rounded-full bg-accent" />
        <span className="truncate">{ageSecs}초 전</span>
      </span>
    );
  }

  if (phase.kind === "paused_dirty") {
    return (
      <span data-live-status="paused_dirty" role="status" className="inline-flex min-w-0 items-center gap-1 truncate text-xs text-warning">
        <span className="truncate">편집 중 · 자동 갱신 일시정지</span>
      </span>
    );
  }

  if (phase.kind === "paused_hidden") {
    return (
      <span data-live-status="paused_hidden" role="status" className="inline-flex min-w-0 items-center gap-1 truncate text-xs text-text-2">
        <span className="truncate">탭 숨김 · 자동 갱신 일시정지</span>
      </span>
    );
  }

  if (phase.kind === "paused_status") {
    return (
      <span data-live-status="paused_status" role="status" className="inline-flex min-w-0 items-center gap-1 truncate text-xs text-accent">
        <SpinnerIcon size={11} />
        <span className="truncate">자료 업데이트 대기 중</span>
      </span>
    );
  }

  if (phase.kind === "closed") {
    return (
      <span data-live-status="closed" role="status" title="다음 장 08:00에 자동으로 다시 갱신합니다" className="inline-flex min-w-0 items-center gap-1 truncate text-xs text-text-2">
        <span className="truncate">장 마감</span>
      </span>
    );
  }

  if (phase.kind === "backoff") {
    const remainSecs = Math.max(1, Math.ceil((phase.retryAt - nowMs) / 1_000));
    const prefix = phase.fromServerRetryAt ? "요청 대기" : "갱신 실패";
    return (
      <span data-live-status="backoff" role="status" title={`${prefix}: ${phase.message}`} className="inline-flex min-w-0 items-center gap-1 truncate text-xs text-warning">
        <span className="truncate">{remainSecs}초 뒤 재시도</span>
      </span>
    );
  }

  return (
    <span data-live-status="stopped" role="status" title={phase.message} className="inline-flex min-w-0 items-center gap-1 truncate text-xs text-danger">
      <span className="truncate">자동 갱신 멈춤</span>
    </span>
  );
}
