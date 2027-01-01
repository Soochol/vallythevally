import { type FormEvent, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type BroadcastKind,
  type BroadcastSeverity,
  createOpsBroadcast,
  fetchOpsBroadcasts,
  type OpsBroadcastItem,
  retractOpsBroadcast,
} from "../../api/community";
import { ApiRequestError } from "../../api/http";
import { useSelectionStore } from "../../stores/selection";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { ErrorState, Skeleton } from "../overlay/State";
import { HelpTip } from "../ui/HelpTip";
import { SlidingPlate } from "../overlay/PagePlate";
import { Segmented } from "../ui/Segmented";
import { BROADCAST_STATE_LABELS, broadcastPeriod, broadcastState, reachText } from "./communityModel";
import { SETTING_HELP } from "./settingHelp";
import { ReleaseNotesDesk } from "./ReleaseNotesDesk";
import { SplitRow, SplitView } from "./SplitView";

type DurationPreset = "1h" | "24h" | "7d" | "custom";
type MessageFilter = "live" | "past" | "releases";

const KIND_OPTIONS = [
  { value: "broadcast", label: "전체 메시지" },
  { value: "notice", label: "공지 글" },
  { value: "both", label: "둘 다" },
] as const;

const SEVERITY_OPTIONS = [
  { value: "normal", label: "일반" },
  { value: "important", label: "중요" },
] as const;

const DURATION_OPTIONS = [
  { value: "1h", label: "1시간" },
  { value: "24h", label: "24시간" },
  { value: "7d", label: "7일" },
  { value: "custom", label: "직접 입력" },
] as const;

const KIND_LABELS: Record<BroadcastKind, string> = {
  broadcast: "전체 메시지",
  notice: "공지 글",
  both: "둘 다",
};

const SEVERITY_LABELS: Record<BroadcastSeverity, string> = {
  normal: "일반",
  important: "중요",
};

function resolveDurationMs(preset: DurationPreset, customHours: string): number | null {
  if (preset === "1h") return 3_600_000;
  if (preset === "24h") return 24 * 3_600_000;
  if (preset === "7d") return 7 * 24 * 3_600_000;
  const parsed = Number(customHours);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 24 * 90) return null;
  return Math.round(parsed * 3_600_000);
}

export function BroadcastTab() {
  const queryClient = useQueryClient();
  const showToast = useSelectionStore((s) => s.showToast);

  const [filter, setFilter] = useState<MessageFilter>("live");
  const [viewingId, setViewingId] = useState<string | null>(null);
  const [opened, setOpened] = useState(false);
  const [kind, setKind] = useState<BroadcastKind>("broadcast");
  const [severity, setSeverity] = useState<BroadcastSeverity>("normal");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [durationPreset, setDurationPreset] = useState<DurationPreset>("24h");
  const [customHours, setCustomHours] = useState("48");
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmSendOpen, setConfirmSendOpen] = useState(false);
  const [sendBusy, setSendBusy] = useState(false);
  const [retractTarget, setRetractTarget] = useState<OpsBroadcastItem | null>(null);
  const [retractBusy, setRetractBusy] = useState(false);

  const broadcastsQuery = useQuery({
    queryKey: ["ops", "broadcasts"],
    queryFn: ({ signal }) => fetchOpsBroadcasts(signal),
    staleTime: 10_000,
  });

  const handlePrepareSend = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!title.trim()) {
      setFormError("제목을 입력하세요");
      return;
    }
    if (!body.trim()) {
      setFormError("본문을 입력하세요");
      return;
    }
    if (resolveDurationMs(durationPreset, customHours) === null) {
      setFormError("표시 기간은 1시간 이상 2160시간 이하로 입력하세요");
      return;
    }
    setFormError(null);
    setConfirmSendOpen(true);
  };

  const handleConfirmSend = async () => {
    const durationMs = resolveDurationMs(durationPreset, customHours);
    if (durationMs === null) return;
    setSendBusy(true);
    try {
      await createOpsBroadcast({
        kind,
        severity,
        title: title.trim(),
        body: body.trim(),
        visibleUntilMs: Date.now() + durationMs,
      });
      setTitle("");
      setBody("");
      setFilter("live");
      setConfirmSendOpen(false);
      showToast("메시지를 발송했습니다", { tone: "success" });
      void queryClient.invalidateQueries({ queryKey: ["ops", "broadcasts"] });
    } catch (err) {
      setFormError(err instanceof ApiRequestError ? err.message : "발송에 실패했습니다");
      setConfirmSendOpen(false);
    } finally {
      setSendBusy(false);
    }
  };

  const handleConfirmRetract = async () => {
    if (retractTarget === null) return;
    setRetractBusy(true);
    try {
      await retractOpsBroadcast(retractTarget.id);
      setRetractTarget(null);
      showToast("메시지를 거두었습니다", { tone: "info" });
      void queryClient.invalidateQueries({ queryKey: ["ops", "broadcasts"] });
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "거두기에 실패했습니다", { tone: "error" });
    } finally {
      setRetractBusy(false);
    }
  };

  const nowMs = Date.now();
  const broadcasts = broadcastsQuery.data?.broadcasts ?? [];
  const live = broadcasts.filter((item) => broadcastState(item, nowMs) === "live");
  const past = broadcasts.filter((item) => broadcastState(item, nowMs) !== "live");
  const listed = filter === "live" ? live : past;
  const viewing = broadcasts.find((item) => item.id === viewingId) ?? null;
  const view = (id: string | null) => {
    setViewingId(id);
    setOpened(true);
  };

  const filterBar = (
    <Segmented<MessageFilter>
      label="보기"
      variant="plain"
      size="sm"
      value={filter}
      options={[
        { value: "live", label: `게시 중 ${live.length}` },
        { value: "past", label: `지난 메시지 ${past.length}` },
        { value: "releases", label: "업데이트" },
      ]}
      onChange={setFilter}
    />
  );
  if (filter === "releases") return <ReleaseNotesDesk filter={filterBar} />;

  const list = (
    <>
      <div className="ops-filter">
        {filterBar}
        <button type="button" className="btn btn-sm" onClick={() => view(null)}>
          새 메시지
        </button>
      </div>
      {broadcastsQuery.isPending ? (
        <Skeleton label="발송 기록을 불러오는 중" shape="row" rows={4} />
      ) : broadcastsQuery.isError ? (
        <ErrorState message="발송 기록을 불러오지 못했습니다" retry={() => void broadcastsQuery.refetch()} />
      ) : listed.length === 0 ? (
        <p className="ops-none">{filter === "live" ? "게시 중인 메시지가 없습니다" : "지난 메시지가 없습니다"}</p>
      ) : (
        <ul className="ops-rows" aria-label="보낸 메시지">
          <SlidingPlate as="li" soft />
          {listed.map((item) => {
            const state = broadcastState(item, nowMs);
            return (
              <SplitRow
                key={item.id}
                title={item.title}
                state={BROADCAST_STATE_LABELS[state]}
                tone={state === "live" ? "ok" : undefined}
                detail={SEVERITY_LABELS[item.severity]}
                aside={broadcastPeriod(item, nowMs)}
                current={item.id === viewingId}
                onSelect={() => view(item.id)}
              />
            );
          })}
        </ul>
      )}
    </>
  );

  const message = viewing !== null && (
    <article className="ops-message">
      <div className="ops-pane-head">
        <div>
          <h2 className="page-part-title ops-pane-title">{viewing.title}</h2>
          <p className="ops-note">
            {KIND_LABELS[viewing.kind]}, {SEVERITY_LABELS[viewing.severity]}, {broadcastPeriod(viewing, nowMs)}
          </p>
        </div>
        {viewing.retractedAtMs === null && (
          <button type="button" className="btn-danger btn-sm" onClick={() => setRetractTarget(viewing)}>
            거두기
          </button>
        )}
      </div>
      <p className="ops-body">{viewing.body}</p>
    </article>
  );

  const form = (
    <>
      <h2 className="page-part-title ops-pane-title">새 메시지</h2>
      <form className="ops-form" onSubmit={handlePrepareSend}>
        <div className="ops-form-choice" data-help-row>
          <span className="ops-form-label">
            종류
            <HelpTip name="종류" help={SETTING_HELP.kind} />
          </span>
          <Segmented<BroadcastKind> label="종류" variant="plain" size="sm" options={KIND_OPTIONS} value={kind} onChange={setKind} />
        </div>
        <div className="ops-form-choice" data-help-row>
          <span className="ops-form-label">
            중요도
            <HelpTip name="중요도" help={SETTING_HELP.sev} />
          </span>
          <Segmented<BroadcastSeverity> label="중요도" variant="plain" size="sm" options={SEVERITY_OPTIONS} value={severity} onChange={setSeverity} />
        </div>
        <div className="ops-form-choice" data-help-row>
          <span className="ops-form-label">
            표시 기간
            <HelpTip name="표시 기간" help={SETTING_HELP.dur} />
          </span>
          <div className="ops-actions">
            <Segmented<DurationPreset> label="표시 기간" variant="plain" size="sm" options={DURATION_OPTIONS} value={durationPreset} onChange={setDurationPreset} />
            {durationPreset === "custom" && (
              <label className="ops-actions">
                <input
                  type="number"
                  className="ui-field ops-hours num"
                  min={1}
                  max={2160}
                  value={customHours}
                  aria-label="직접 입력 시간"
                  onChange={(event) => setCustomHours(event.target.value)}
                />
                <span>시간</span>
              </label>
            )}
          </div>
        </div>

        <label htmlFor="ops-broadcast-title" className="ops-form-label">제목</label>
        <input
          id="ops-broadcast-title"
          type="text"
          className="ui-field ops-form-field"
          maxLength={100}
          value={title}
          placeholder="메시지 제목"
          onChange={(event) => {
            setTitle(event.target.value);
            if (formError !== null) setFormError(null);
          }}
        />

        <label htmlFor="ops-broadcast-body" className="ops-form-label" data-top>본문</label>
        <textarea
          id="ops-broadcast-body"
          className="ui-field ops-form-field ops-textarea"
          rows={5}
          maxLength={5000}
          value={body}
          placeholder="전달할 내용"
          onChange={(event) => {
            setBody(event.target.value);
            if (formError !== null) setFormError(null);
          }}
        />

        {formError !== null && <p role="alert" className="ops-error ops-form-field">{formError}</p>}

        <div className="ops-form-field">
          <button type="submit" className="btn-primary">발송</button>
        </div>
      </form>

      <section aria-label="사용자에게 보이는 모습">
        <h3 className="ops-subtitle">사용자에게 보이는 모습</h3>
        <p className="ops-band" data-important={severity === "important" || undefined}>
          <strong>{title.trim() || "메시지 제목"}</strong>
          <span>{body.trim() || "전달할 내용"}</span>
        </p>
        <p className="ops-note">{reachText(kind, severity)}</p>
      </section>
    </>
  );

  return (
    <>
      <SplitView opened={opened} onBack={() => setOpened(false)} list={list} detail={message || form} />

      {confirmSendOpen && (
        <ConfirmDialog
          title="메시지를 발송할까요?"
          confirmLabel="발송"
          tone="primary"
          busy={sendBusy}
          onConfirm={() => void handleConfirmSend()}
          onCancel={() => setConfirmSendOpen(false)}
        >
          <p className="ops-confirm-line">
            종류: {KIND_LABELS[kind]} · 중요도: {SEVERITY_LABELS[severity]}
          </p>
          <p className="ops-confirm-line">제목: {title.trim()}</p>
          {severity === "important" && (
            <p className="ops-error">중요 메시지는 접속한 사용자의 상단에 공지 띠로 한 번 표시됩니다.</p>
          )}
        </ConfirmDialog>
      )}

      {retractTarget !== null && (
        <ConfirmDialog
          title="발송한 메시지를 거둘까요?"
          confirmLabel="거두기"
          tone="danger"
          busy={retractBusy}
          onConfirm={() => void handleConfirmRetract()}
          onCancel={() => setRetractTarget(null)}
        >
          <p className="ops-confirm-line">{retractTarget.title}</p>
          <p className="ops-confirm-line">거둔 메시지는 공지 띠와 알림 목록에서 즉시 내려갑니다.</p>
        </ConfirmDialog>
      )}
    </>
  );
}
