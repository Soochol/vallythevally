import { type FormEvent, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type BroadcastKind,
  type BroadcastSeverity,
  createOpsBroadcast,
  fetchOpsBroadcasts,
  formatFullDateTime,
  type OpsBroadcastItem,
  retractOpsBroadcast,
} from "../../api/community";
import { ApiRequestError } from "../../api/http";
import { useSelectionStore } from "../../stores/selection";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { Badge } from "../ui/Badge";
import { Segmented } from "../ui/Segmented";
import "./opsCommunity.css";

type DurationPreset = "1h" | "24h" | "7d" | "custom";

const KIND_OPTIONS = [
  { value: "broadcast", label: "전체 메시지" },
  { value: "notice", label: "공지 글" },
  { value: "both", label: "둘 다" },
] as const;

const SEVERITY_OPTIONS = [
  { value: "normal", label: "일반 · 알림 목록에만" },
  { value: "important", label: "중요 · 띠 한 번" },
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

  return (
    <div className="ops-comm-wrap ops-broadcast">
      <section className="ops-comm-card" aria-label="공지 및 전체 메시지 발송">
        <h2 className="ops-comm-section-title page-part-title">공지 · 전체 메시지 발송</h2>
        <form className="ops-comm-form" onSubmit={handlePrepareSend}>
          <div className="ops-comm-choices">
            <div className="ops-comm-field">
              <span className="ops-comm-label">종류</span>
              <Segmented
                label="발송 종류"
                variant="plain"
                size="sm"
                options={KIND_OPTIONS}
                value={kind}
                onChange={(next) => setKind(next)}
              />
            </div>
            <div className="ops-comm-field">
              <span className="ops-comm-label">중요도</span>
              <Segmented
                label="메시지 중요도"
                variant="plain"
                size="sm"
                options={SEVERITY_OPTIONS}
                value={severity}
                onChange={(next) => setSeverity(next)}
              />
            </div>
          </div>

          <div className="ops-comm-field">
            <label htmlFor="ops-broadcast-title" className="ops-comm-label">제목</label>
            <input
              id="ops-broadcast-title"
              type="text"
              className="ui-field"
              maxLength={100}
              value={title}
              placeholder="공지 또는 메시지 제목"
              onChange={(event) => {
                setTitle(event.target.value);
                if (formError !== null) setFormError(null);
              }}
            />
          </div>

          <div className="ops-comm-field">
            <label htmlFor="ops-broadcast-body" className="ops-comm-label">본문</label>
            <textarea
              id="ops-broadcast-body"
              className="ui-field ops-comm-textarea"
              rows={4}
              maxLength={5000}
              value={body}
              placeholder="전달할 내용"
              onChange={(event) => {
                setBody(event.target.value);
                if (formError !== null) setFormError(null);
              }}
            />
          </div>

          <div className="ops-comm-field">
            <span className="ops-comm-label">표시 기간</span>
            <div className="ops-comm-duration-row">
              <Segmented
                label="표시 기간"
                variant="plain"
                size="sm"
                options={DURATION_OPTIONS}
                value={durationPreset}
                onChange={(next) => setDurationPreset(next)}
              />
              {durationPreset === "custom" && (
                <label className="ops-comm-custom-hours">
                  <input
                    type="number"
                    className="ui-field ops-comm-hours-input num"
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

          {formError !== null && <p role="alert" className="ops-comm-error">{formError}</p>}

          <div className="ops-comm-actions">
            <button type="submit" className="btn-primary">발송 확인</button>
          </div>
        </form>
      </section>

      <section className="ops-comm-card" aria-label="발송 기록">
        <h2 className="ops-comm-section-title page-part-title">발송 기록</h2>
        {broadcastsQuery.isPending ? (
          <Skeleton label="발송 기록을 불러오는 중" shape="row" rows={4} />
        ) : broadcastsQuery.isError ? (
          <ErrorState message="발송 기록을 불러오지 못했습니다" retry={() => void broadcastsQuery.refetch()} />
        ) : broadcasts.length === 0 ? (
          <EmptyState title="발송 기록이 없습니다" />
        ) : (
          <div className="ops-comm-table-wrap">
            <table className="ops-comm-table">
              <thead className="ui-colhead" data-surface="page">
                <tr>
                  <th scope="col">제목</th>
                  <th scope="col">종류</th>
                  <th scope="col">중요도</th>
                  <th scope="col">표시 기한</th>
                  <th scope="col">상태</th>
                  <th scope="col">작업</th>
                </tr>
              </thead>
              <tbody>
                {broadcasts.map((item) => {
                  const retracted = item.retractedAtMs !== null;
                  const expired = !retracted && item.visibleUntilMs <= nowMs;
                  return (
                    <tr key={item.id}>
                      <td className="ops-comm-cell-title">{item.title}</td>
                      <td>{KIND_LABELS[item.kind]}</td>
                      <td>
                        <Badge tone={item.severity === "important" ? "warning" : "neutral"}>
                          {SEVERITY_LABELS[item.severity]}
                        </Badge>
                      </td>
                      <td className="num">{formatFullDateTime(item.visibleUntilMs)}</td>
                      <td>
                        {retracted ? (
                          <Badge tone="danger">거둠</Badge>
                        ) : expired ? (
                          <Badge tone="neutral">만료</Badge>
                        ) : (
                          <Badge tone="success">게시 중</Badge>
                        )}
                      </td>
                      <td>
                        {!retracted && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => setRetractTarget(item)}
                          >
                            거두기
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {confirmSendOpen && (
        <ConfirmDialog
          title="메시지를 발송할까요?"
          confirmLabel="발송"
          tone="primary"
          busy={sendBusy}
          onConfirm={() => void handleConfirmSend()}
          onCancel={() => setConfirmSendOpen(false)}
        >
          <p className="ops-comm-confirm-line">
            종류: {KIND_LABELS[kind]} · 중요도: {SEVERITY_LABELS[severity]}
          </p>
          <p className="ops-comm-confirm-line">제목: {title.trim()}</p>
          {severity === "important" && (
            <p className="ops-comm-confirm-warn">중요 메시지는 접속한 사용자의 상단에 공지 띠로 한 번 표시됩니다.</p>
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
          <p className="ops-comm-confirm-line">{retractTarget.title}</p>
          <p className="ops-comm-confirm-line">거둔 메시지는 공지 띠와 알림 목록에서 즉시 내려갑니다.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
