import { useUpdateCommands } from "../../api/screener";
import {
  dayLabel,
  formatMismatchSample,
  formatPendingSample,
  hasPendingRefetch,
  PHASE_LABEL,
  PHASE_NOTE,
  progressLabel,
  progressPercent,
  progressText,
  PUBLIC_UPDATE_TOOLTIP,
  todayConfirmed,
} from "../../lib/screener";
import { usePublicMode } from "../../api/serverMode";
import { useScreenerStore } from "../../stores/screener";
import { SpinnerIcon } from "../../ui/icons";
import { confirmAction } from "../overlay/Confirm";
import { ErrorState, Skeleton } from "../overlay/State";
import { showUpdateCommandError, STATUS_POLL_MS, useAutoRetryClock, useStoreStatus, useUpdateRetry } from "../screener/useScreenerStatusHooks";
import { useFeedBeforeConnect } from "../status/beforeConnect";
import { SCREENER_REFRESH_TOOLTIP, useScreenerRefreshNeedsKiwoom } from "../status/marketFeed";
import "./data-tab.css";

const count = (n: number) => n.toLocaleString("ko-KR");
const FULL_RELOAD_CONFIRM =
  "모든 종목의 전체 이력을 처음부터 다시 받습니다. 2시간 가까이 걸릴 수 있고, 최근 관측일을 채우는 동안에는 스크리너가 찾지 않습니다. 받는 동안에도 차트는 그대로 쓸 수 있습니다.";

export function ScreenerStorageSection() {
  const statusQuery = useStoreStatus(STATUS_POLL_MS);
  const status = statusQuery.data;
  const { start, cancel } = useUpdateCommands();
  const offline = useFeedBeforeConnect() !== null;
  const needsKiwoom = useScreenerRefreshNeedsKiwoom();
  const publicMode = usePublicMode();
  const cancelAutoRerun = useScreenerStore((s) => s.cancelAutoRerun);
  const retry = useUpdateRetry(status?.update?.error ?? null);
  const autoRetryFrom = useAutoRetryClock(status?.refetch.autoRetryAt ?? null);

  if (statusQuery.isPending && !status) {
    return (
      <section aria-label="KRX 일봉 저장소" className="sys-card sys-flat">
        <Skeleton label="저장소 상태를 읽는 중" rows={2} />
      </section>
    );
  }

  if (statusQuery.isError && !status) {
    return (
      <section aria-label="KRX 일봉 저장소" className="sys-card sys-flat">
        <ErrorState message={`저장소 상태를 읽지 못했습니다: ${statusQuery.error.message}`} retry={() => void statusQuery.refetch()} />
      </section>
    );
  }

  if (!status) return null;

  const update = status.update;
  const updating = update !== null && update.error === null;
  const stopped = update !== null && update.error !== null;
  const cannotUpdate = offline || needsKiwoom || publicMode;
  const refreshTitle = publicMode ? PUBLIC_UPDATE_TOOLTIP : needsKiwoom ? SCREENER_REFRESH_TOOLTIP : undefined;
  const disabledNotice = publicMode
    ? PUBLIC_UPDATE_TOOLTIP
    : offline
      ? "증권사에 연결한 뒤에 업데이트할 수 있습니다"
      : needsKiwoom
        ? SCREENER_REFRESH_TOOLTIP
        : null;

  const today = status.todayAvailable;
  const mismatchCount = status.refetch.persistentMismatchCount;
  const missingDay = status.needDay !== null && (status.lastDay === null || status.lastDay < status.needDay);
  const pendingRefetch = hasPendingRefetch(status);
  const dotTone = stopped ? "red" : status.lastDay === null || missingDay || pendingRefetch || today || mismatchCount > 0 ? "amber" : "mint";

  const reference = status.needDay ?? status.lastDay;
  const coverageText = status.lastDay && reference ? `KRX 일봉 · ${dayLabel(status.lastDay, reference)}까지` : "아직 받은 KRX 일봉이 없습니다";
  const dayStatusNote = today ? "오늘 자료를 받을 수 있습니다" : todayConfirmed(status) ? "빠진 관측일 없음" : "확정 일봉 20:00 뒤 적재";

  const historyText =
    status.fullHistory.total > 0
      ? status.fullHistory.done < status.fullHistory.total
        ? `과거 이력 ${count(status.fullHistory.done)}/${count(status.fullHistory.total)}종목`
        : `전체 ${count(status.fullHistory.total)}종목 완료`
      : "없음";

  const unconfirmedText =
    status.unconfirmed > 0
      ? mismatchCount > 0
        ? `확인 안 됨 ${count(status.unconfirmed)}종목 (불일치 지속 ${count(mismatchCount)}종목)`
        : `확인 안 됨 ${count(status.unconfirmed)}종목`
      : mismatchCount > 0
        ? `불일치 지속 ${count(mismatchCount)}종목`
        : null;

  const reloadAll = async () => {
    if (await confirmAction(FULL_RELOAD_CONFIRM, { action: "전체 다시 받기" })) void start(true).catch(showUpdateCommandError);
  };
  const showDisabledNotice = !updating && disabledNotice !== null && !(stopped && retry?.kind === "operator");

  return (
    <section aria-label="KRX 일봉 저장소" className="sys-card sys-flat">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <span aria-hidden="true" className="conn-dot flex-none" data-tone={dotTone} />
          <h3 className="text-m font-semibold">KRX 일봉 저장소</h3>
        </div>
        {updating && update ? (
          <button
            type="button"
            className="btn flex-none"
            onClick={() => {
              cancelAutoRerun();
              void cancel().catch(showUpdateCommandError);
            }}
          >
            취소
          </button>
        ) : stopped && update?.error && retry ? (
          retry.kind !== "operator" ? (
            <button
              type="button"
              className="btn-primary flex-none"
              disabled={retry.kind === "waiting" || cannotUpdate}
              title={refreshTitle}
              aria-label={offline ? "다시 시도 (연결 뒤에 쓸 수 있습니다)" : undefined}
              onClick={() => void start(update.full).catch(showUpdateCommandError)}
            >
              {offline ? "연결 뒤" : "다시 시도"}
              {!offline && retry.kind === "waiting" && <span className="font-[400]"> · {retry.from}</span>}
            </button>
          ) : null
        ) : (
          <div className="flex flex-none items-center gap-2">
            {status.writer === undefined && status.lastDay !== null && (
              <button type="button" className="btn-ghost" disabled={cannotUpdate} title={refreshTitle} onClick={() => void reloadAll()}>
                전체 다시 받기…
              </button>
            )}
            <button
              type="button"
              className={`${today || pendingRefetch || missingDay || status.lastDay === null ? "btn-primary" : "btn"} flex-none`}
              disabled={cannotUpdate}
              title={refreshTitle}
              aria-label={offline ? "업데이트 (연결 뒤에 쓸 수 있습니다)" : undefined}
              onClick={() => void start(false).catch(showUpdateCommandError)}
            >
              {offline ? "연결 뒤" : "업데이트"}
            </button>
          </div>
        )}
      </div>

      {statusQuery.isError && (
        <div role="alert" className="text-s flex flex-wrap items-center justify-between gap-2 rounded-s bg-raised px-3 py-2 text-danger">
          <span className="min-w-0 flex-1">저장소 상태를 다시 읽지 못했습니다: {statusQuery.error.message}</span>
          <button type="button" className="btn btn-sm flex-none" onClick={() => void statusQuery.refetch()}>
            다시 시도
          </button>
        </div>
      )}

      {updating && update && (
        <div role="status" className="flex flex-col gap-1 rounded-s bg-raised px-3 py-2">
          <div className="text-s flex items-center gap-2">
            <span className="text-accent">
              <SpinnerIcon />
            </span>
            <span className="min-w-0 flex-1 truncate font-semibold">
              {update.full ? "전체 다시 받기 · " : update.origin === "auto_refetch" ? "자동 · " : ""}
              {PHASE_LABEL[update.phase]}
            </span>
            <span className="flex-none tabular-nums text-text-2">{progressLabel(update)}</span>
          </div>
          <div
            role="progressbar"
            aria-label={`${PHASE_LABEL[update.phase]} 진행률`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progressPercent(update)}
            className="h-1 overflow-hidden rounded-full bg-bg"
          >
            <span className="block h-full origin-left bg-accent" style={{ transform: `scaleX(${progressPercent(update) / 100})` }} />
          </div>
          <p className="text-xs leading-[1.45] text-text-2">{PHASE_NOTE[update.phase]}</p>
        </div>
      )}

      {stopped && update?.error && retry && (
        <div role="alert" className="text-s flex flex-col gap-1 rounded-s bg-raised px-3 py-2">
          <p className="font-semibold text-danger">
            {PHASE_LABEL[update.phase]} {progressText(update)}에서 업데이트가 멈췄습니다: {update.error.message}
          </p>
          <p className="text-xs text-text-2">
            {retry.kind === "operator" ? "운영자가 확인하고 서버를 다시 켤 때까지 요청을 멈춥니다." : retry.note}
          </p>
        </div>
      )}

      <dl className="text-m grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-x-4 gap-y-3 max-md:grid-cols-1 max-md:gap-y-1">
        <div className="contents">
          <dt className="text-text-2">저장 기준</dt>
          <dd className="min-w-0 text-text max-md:mb-2">
            <span>{coverageText}</span>
            {status.lastDay !== null && <span className={today ? "text-accent" : "text-text-2"}> · {dayStatusNote}</span>}
          </dd>
        </div>
        <div className="contents">
          <dt className="text-text-2">과거 이력</dt>
          <dd className="min-w-0 text-text max-md:mb-2">{historyText}</dd>
        </div>
        {unconfirmedText !== null && (
          <div className="contents">
            <dt className="text-text-2">확인 상태</dt>
            <dd className="min-w-0 text-warning max-md:mb-2">
              <span>{unconfirmedText}</span>
              {mismatchCount > 0 && status.refetch.persistentMismatches.length > 0 && (
                <span className="text-text-2"> ({formatMismatchSample(status.refetch.persistentMismatches, mismatchCount)})</span>
              )}
            </dd>
          </div>
        )}
        {pendingRefetch && !updating && (
          <div className="contents">
            <dt className="text-text-2">수정 이력</dt>
            <dd className="min-w-0 text-warning max-md:mb-2">
              {status.refetch.fullRefetchPending
                ? "중단된 전체 다시 받기를 마쳐야 합니다"
                : `확인 필요 ${count(status.refetch.pendingCount)}종목 (${formatPendingSample(status.refetch.pendingSample, status.refetch.pendingCount)})${autoRetryFrom ? ` · 자동 재시도 ${autoRetryFrom}` : ""}`}
            </dd>
          </div>
        )}
      </dl>

      {showDisabledNotice && <p className="text-s text-text-2">{disabledNotice}</p>}
    </section>
  );
}
