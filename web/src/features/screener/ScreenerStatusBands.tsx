import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { ScreenerStatus } from "../../api/generated/ScreenerStatus";
import type { Screens } from "../../api/generated/Screens";
import { useUpdateCommands } from "../../api/screener";
import {
  dayLabel,
  formatKstHm,
  formatPendingSample,
  hasPendingRefetch,
  PHASE_LABEL,
  PHASE_NOTE,
  progressLabel,
  progressPercent,
  progressText,
  PUBLIC_UPDATE_TOOLTIP,
  SCREENER_QUICK_PRESETS,
  type ScreenerQuickPreset,
  todayConfirmed,
  updateBandKind,
} from "../../lib/screener";
import { usePublicMode } from "../../public-mode/serverMode";
import { useScreenerStore } from "../../stores/screener";
import { EmptyBoxIcon, PlusIcon, SpinnerIcon, WarningIcon } from "../icons";
import { Skeleton } from "../overlay/State";
import { useFeedBeforeConnect } from "../status/beforeConnect";
import { SCREENER_REFRESH_TOOLTIP, useScreenerRefreshNeedsKiwoom } from "../status/marketFeed";
import { showUpdateCommandError, useAutoRetryClock, useUpdateRetry } from "./useScreenerStatusHooks";

export const RETRY = "다시 시도";

const count = (n: number) => n.toLocaleString("ko-KR");
const todayNote = (status: ScreenerStatus) => (todayConfirmed(status) ? "오늘 자료까지 받습니다." : "당일 봉은 20:00 뒤에 받습니다.");

export function StatePanel({ title, children, action, tone, icon, busy }: { title: string; children?: ReactNode; action?: ReactNode; tone?: "danger" | "info" | "warning"; icon?: ReactNode; busy?: boolean }) {
  const role = tone === "danger" || tone === "warning" ? "alert" : tone === "info" || busy ? "status" : undefined;
  const defaultIcon = tone === "danger" || tone === "warning" ? <WarningIcon size={24} /> : tone === "info" ? <SpinnerIcon size={20} /> : <EmptyBoxIcon />;
  return (
    <div role={role} data-tone={tone} className="ui-state min-h-0 flex-1 justify-start pt-10">
      <span className={`ui-state-icon ${tone === "info" ? "text-accent" : tone === "warning" ? "text-warning" : ""}`}>{icon ?? defaultIcon}</span>
      <p className="ui-state-title">{title}</p>
      {children && <div className="ui-state-body">{children}</div>}
      {action}
    </div>
  );
}

export function RetryButton({ onClick, label = RETRY, disabled = false }: { onClick(): void; label?: ReactNode; disabled?: boolean }) {
  return (
    <button type="button" className="btn btn-sm flex-none phone:h-11 phone:min-w-11" disabled={disabled} onClick={onClick}>
      {label}
    </button>
  );
}

export function NoScreen({ query, onCreate, onPreset }: { query: UseQueryResult<Screens>; onCreate(): void; onPreset(preset: ScreenerQuickPreset): void }) {
  if (query.isPending) return <Skeleton label="조건식을 불러오는 중" rows={6} />;
  if (query.isError) {
    return (
      <StatePanel title="조건식을 불러오지 못했습니다" tone="danger" action={<RetryButton onClick={() => void query.refetch()} />}>
        {query.error.message}
      </StatePanel>
    );
  }
  return (
    <StatePanel
      title="저장한 조건식이 없습니다"
      action={
        <div className="flex flex-col items-center gap-2.5">
          <button type="button" className="btn-primary btn-sm phone:h-11 phone:px-4" onClick={onCreate}>
            <PlusIcon size={14} />새 조건식
          </button>
          <div role="group" aria-label="추천 프리셋" className="flex max-w-[260px] flex-wrap justify-center gap-1 phone:max-w-full phone:gap-2">
            {SCREENER_QUICK_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="h-6 rounded-s border border-line bg-raised px-2 text-xs text-text-2 hover:border-accent hover:text-text phone:h-11 phone:min-w-11 phone:px-3 phone:text-s"
                onClick={() => onPreset(preset)}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>
      }
    >
      조건식에 이름과 조건을 정해 저장하면 여기서 골라 실행합니다.
    </StatePanel>
  );
}

export function StatusErrorBand({ message, onRetry }: { message: string; onRetry(): void }) {
  return (
    <section aria-label="저장소 상태 오류" role="alert" className="flex-none border-b border-line bg-surface px-3 py-2.5">
      <div className="flex items-center gap-2">
        <span className="conn-dot flex-none" data-tone="red" />
        <span className="min-w-0 flex-1 text-s font-[600] text-danger">저장소 상태를 읽지 못했습니다</span>
        <RetryButton onClick={onRetry} />
      </div>
      {message && <p className="mt-1 text-xs leading-[1.45] text-text-2">{message}</p>}
    </section>
  );
}

type ScreenerWriter = NonNullable<ScreenerStatus["writer"]>;

export function WriterBand({ status, writer }: { status: ScreenerStatus; writer: ScreenerWriter }) {
  const reference = status.needDay ?? status.lastDay;
  const stored = status.lastDay && reference ? `${dayLabel(status.lastDay, reference)}까지 있습니다.` : "받은 자료가 없습니다.";
  const stamp = writer.at !== null ? formatKstHm(writer.at) : null;
  const frame = "flex-none border-b border-line bg-surface px-3 py-2.5";

  if (writer.state === "updating") {
    return (
      <section aria-label="업데이트" role="status" data-writer-state="updating" className={frame}>
        <div className="flex items-center gap-2">
          <span className="text-accent">
            <SpinnerIcon />
          </span>
          <span className="min-w-0 truncate text-s font-[600]">수집기 데몬 업데이트 중</span>
          <span className="flex-1" />
          {stamp && <span className="flex-none text-xs tabular-nums text-text-2">{stamp}</span>}
        </div>
        <p className="mt-1.5 text-xs leading-[1.45] text-text-2">
          {stored} 수집기 데몬이 자료를 갱신하고 있습니다. 끝나면 사본이 자동으로 반영됩니다.
        </p>
      </section>
    );
  }

  if (writer.state === "failed") {
    return (
      <section aria-label="업데이트" role="alert" data-writer-state="failed" className={frame}>
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className="conn-dot" data-tone="red" />
          <span className="min-w-0 truncate text-s font-[600]">수집기 데몬 업데이트가 멈췄습니다</span>
          <span className="flex-1" />
          {stamp && <span className="flex-none text-xs tabular-nums text-text-2">{stamp}</span>}
        </div>
        <p className="mt-1.5 text-xs leading-[1.45] text-text-2">
          {stored} 수집기 데몬에서 오류가 발생했습니다. 서버에서 수집기 상태를 확인하세요.
        </p>
      </section>
    );
  }

  if (writer.state === "not_running") {
    return (
      <section aria-label="업데이트" role="alert" data-writer-state="not_running" className={frame}>
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className="conn-dot" data-tone="red" />
          <span className="min-w-0 truncate text-s font-[600]">수집기 데몬이 응답하지 않습니다</span>
          <span className="flex-1" />
          {stamp && <span className="flex-none text-xs tabular-nums text-text-2">{stamp}</span>}
        </div>
        <p className="mt-1.5 text-xs leading-[1.45] text-text-2">
          {stored} 상태 응답이 2분 넘게 끊겼습니다. 서버에서 수집기 데몬을 확인하세요.
        </p>
      </section>
    );
  }

  if (writer.state === "stale") {
    const title = status.lastDay === null
      ? "아직 받은 KRX 일봉이 없습니다"
      : hasPendingRefetch(status)
        ? "수정 이력 확인 대기 중"
        : "수집기 자료가 최신이 아닙니다";
    const needText = status.needDay !== null ? ` ${dayLabel(status.needDay, status.needDay)} 자료가 필요합니다.` : "";
    return (
      <section aria-label="업데이트" role="status" data-writer-state="stale" className={frame}>
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className="conn-dot" data-tone="amber" />
          <span className="min-w-0 truncate text-s font-[600]">{title}</span>
          <span className="flex-1" />
          {stamp && <span className="flex-none text-xs tabular-nums text-text-2">{stamp}</span>}
        </div>
        <p className="mt-1.5 text-xs leading-[1.45] text-text-2">
          {stored}{needText} 수집기 데몬이 갱신을 마치면 자동으로 반영됩니다.
        </p>
      </section>
    );
  }

  if (hasPendingRefetch(status)) {
    return (
      <section aria-label="업데이트" role="status" data-writer-state="ready" className={frame}>
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className="conn-dot" data-tone="amber" />
          <span className="min-w-0 truncate text-s font-[600]">수정 이력 확인 대기 중</span>
          <span className="flex-1" />
          {stamp && <span className="flex-none text-xs tabular-nums text-text-2">{stamp}</span>}
        </div>
        <p className="mt-1.5 text-xs leading-[1.45] text-text-2">
          {stored} 수집기 데몬이 수정 이력을 확인하면 자동으로 반영됩니다.
        </p>
      </section>
    );
  }

  return (
    <section aria-label="업데이트" data-writer-state="ready" className="flex flex-none items-center gap-2 border-b border-line bg-surface px-3 py-1.5">
      <span aria-hidden="true" className="conn-dot" data-tone="mint" />
      <span className="min-w-0 truncate text-xs text-text-2">
        수집기 최신{status.lastDay && reference ? ` · ${dayLabel(status.lastDay, reference)}까지` : ""}
      </span>
      <span className="flex-1" />
      {stamp && <span className="flex-none text-xs tabular-nums text-text-2">{stamp}</span>}
    </section>
  );
}

export function UpdateBand({ status }: { status: ScreenerStatus }) {
  const { start, cancel } = useUpdateCommands();
  const offline = useFeedBeforeConnect() !== null;
  const needsKiwoom = useScreenerRefreshNeedsKiwoom();
  const publicMode = usePublicMode();
  const autoRerunScreenId = useScreenerStore((s) => s.autoRerunScreenId);
  const cancelAutoRerun = useScreenerStore((s) => s.cancelAutoRerun);
  const cannotUpdate = offline || needsKiwoom || publicMode;
  const refreshTitle = publicMode ? PUBLIC_UPDATE_TOOLTIP : needsKiwoom ? SCREENER_REFRESH_TOOLTIP : undefined;
  const waitLabel = (label: string) => (offline ? "연결 뒤" : label);
  const run = (full: boolean) => void start(full).catch(showUpdateCommandError);
  const update = status.update;
  const retry = useUpdateRetry(update?.error ?? null);
  const autoRetryFrom = useAutoRetryClock(status.refetch.autoRetryAt);
  const reference = status.needDay ?? status.lastDay;
  const stored = status.lastDay && reference ? `${dayLabel(status.lastDay, reference)}까지 있습니다.` : "받은 자료가 없습니다.";
  const frame = "flex-none border-b border-line bg-surface px-3 py-2.5";
  const kind = updateBandKind(status);

  if (kind === "running" && update) {
    const percent = progressPercent(update);
    const isAutoRefetch = update.origin === "auto_refetch";
    const runningNote =
      update.phase === "refetch" && isAutoRefetch
        ? `${stored} 기준가 차이가 큰 종목의 확정 이력을 자동으로 다시 받습니다.${autoRerunScreenId !== null ? " 끝나면 자동으로 다시 실행합니다." : ""}`
        : update.phase === "refetch"
          ? `${stored} ${PHASE_NOTE.refetch}`
          : `${stored} ${PHASE_NOTE[update.phase]} ${todayNote(status)}`;
    return (
      <section aria-label="업데이트" role="status" className={frame}>
        <div className="flex items-center gap-2">
          <span className="text-accent">
            <SpinnerIcon />
          </span>
          <span className="min-w-0 truncate text-s font-[600]">
            {update.full ? "전체 다시 받기 · " : isAutoRefetch ? "자동 · " : ""}
            {PHASE_LABEL[update.phase]}
          </span>
          <span className="flex-none text-s tabular-nums text-text-2">{progressLabel(update)}</span>
          <span className="flex-1" />
          <button
            type="button"
            className="btn btn-sm flex-none phone:h-11 phone:min-w-11"
            onClick={() => {
              cancelAutoRerun();
              void cancel().catch(showUpdateCommandError);
            }}
          >
            취소
          </button>
        </div>
        <div
          role="progressbar"
          aria-label={`${PHASE_LABEL[update.phase]} 진행률`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="mt-2 h-1.5 overflow-hidden rounded-full bg-raised"
        >
          <span className="block h-full origin-left bg-accent" style={{ transform: `scaleX(${percent / 100})` }} />
        </div>
        <p className="mt-1.5 text-xs leading-[1.45] text-text-2">
          {runningNote}
        </p>
      </section>
    );
  }

  if (kind === "stopped" && update?.error && retry) {
    return (
      <section aria-label="업데이트" role="alert" className={frame}>
        <div className="flex items-center gap-2">
          <span className="conn-dot" data-tone="red" />
          <span className="text-s font-[600]">업데이트가 멈췄습니다</span>
          <span className="flex-1" />
          {retry.kind !== "operator" && (
            <button
              type="button"
              className="btn-primary btn-sm flex-none phone:h-11 phone:min-w-11"
              disabled={retry.kind === "waiting" || cannotUpdate}
              title={refreshTitle}
              onClick={() => run(update.full)}
            >
              {waitLabel(RETRY)}
              {!offline && retry.kind === "waiting" && <span className="font-[400]">· {retry.from}</span>}
            </button>
          )}
        </div>
        <p className="mt-1.5 text-xs leading-[1.45] text-danger">
          {PHASE_LABEL[update.phase]} {progressText(update)}에서 멈춤: {update.error.message}
        </p>
        <p className="mt-0.5 text-xs leading-[1.45] text-text-2">
          {stored}
          {retry.kind === "ready" && ` ${retry.note}`}
        </p>
      </section>
    );
  }

  if (kind === "refetch_pending") {
    const { refetch } = status;
    const sample = formatPendingSample(refetch.pendingSample, refetch.pendingCount);
    const title = refetch.fullRefetchPending
      ? "중단된 전체 다시 받기를 마쳐야 합니다"
      : `수정 이력 확인이 필요합니다 (${count(refetch.pendingCount)}종목)`;
    const description = refetch.fullRefetchPending
      ? `${stored} 이전 전체 다시 받기가 끝나지 않아 실행이 막혀 있습니다. 위 버튼으로 남은 종목을 이어 받으세요.`
      : publicMode
        ? `${stored} 대상 종목(${sample})의 수정 이력을 운영자 서버에서 확인해야 합니다.`
        : needsKiwoom
          ? `${stored} 대상 종목(${sample})의 수정 이력을 확인해야 하지만 ${SCREENER_REFRESH_TOOLTIP}.`
          : autoRetryFrom !== null
            ? `${stored} 대상 종목(${sample})의 수정 이력을 확인해야 합니다. 자동 재시도는 ${autoRetryFrom} 열리며 지금 업데이트로 바로 받을 수 있습니다.`
            : refetch.pendingCount > 20
              ? `${stored} 기준가 차이가 큰 종목이 20종목을 넘어 자동 업데이트를 건너뛰었습니다(${sample}). 확인 후 위 버튼으로 업데이트하세요.`
              : `${stored} 대상 종목(${sample})의 수정 이력을 먼저 확인해야 실행할 수 있습니다. 위 버튼으로 업데이트하세요.`;
    return (
      <section aria-label="업데이트" className={frame}>
        <div className="flex items-center gap-2">
          <span className="conn-dot" data-tone="amber" />
          <span className="min-w-0 truncate text-s font-[600]">{title}</span>
          <span className="flex-1" />
          <button
            type="button"
            className="btn-primary btn-sm flex-none phone:h-11 phone:min-w-11"
            disabled={cannotUpdate}
            title={refreshTitle}
            aria-label={offline ? "지금 업데이트 (연결 뒤에 쓸 수 있습니다)" : undefined}
            onClick={() => run(false)}
          >
            {waitLabel("지금 업데이트")}
          </button>
        </div>
        <p className="mt-1.5 text-xs leading-[1.45] text-text-2">{description}</p>
      </section>
    );
  }

  if (kind === "empty") {
    return (
      <section aria-label="업데이트" className={frame}>
        <div className="flex items-center gap-2">
          <span className="conn-dot" data-tone="amber" />
          <span className="text-s font-[600]">아직 받은 KRX 일봉이 없습니다</span>
          <span className="flex-1" />
          <button type="button" className="btn-primary btn-sm flex-none phone:h-11 phone:min-w-11" disabled={cannotUpdate} title={refreshTitle} aria-label={offline ? "처음 받기 (연결 뒤에 쓸 수 있습니다)" : undefined} onClick={() => run(false)}>
            {waitLabel("처음 받기")}
          </button>
        </div>
        <p className="mt-1.5 text-xs leading-[1.45] text-text-2">
          스크리너는 서버에 모아 둔 KRX 일봉으로 찾습니다. 처음에는 종목마다 최근 600관측일을 먼저 받아 짧은 조건부터 쓸 수 있고, 전체 과거는 그 뒤에 이어 받습니다.
        </p>
      </section>
    );
  }

  if (kind === "missing_day" && status.needDay !== null) {
    return (
      <section aria-label="업데이트" className={frame}>
        <div className="flex items-center gap-2">
          <span className="conn-dot" data-tone="amber" />
          <span className="text-s font-[600]">자료가 모자랍니다</span>
          <span className="flex-1" />
          <button type="button" className="btn-primary btn-sm flex-none phone:h-11 phone:min-w-11" disabled={cannotUpdate} title={refreshTitle} aria-label={offline ? "업데이트 (연결 뒤에 쓸 수 있습니다)" : undefined} onClick={() => run(false)}>
            {waitLabel("업데이트")}
          </button>
        </div>
        <p className="mt-1.5 text-xs leading-[1.45] text-text-2">
          {stored} 실행하려면 {dayLabel(status.needDay, status.needDay)} 자료가 있어야 합니다. {todayNote(status)}
        </p>
      </section>
    );
  }

  return null;
}
