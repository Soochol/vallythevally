import { type FormEvent, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createOpsSanction,
  deleteOpsSanction,
  fetchOpsReports,
  fetchOpsSanctions,
  formatCommunityTime,
  formatFullDateTime,
  type OpsReportItem,
  resolvePostReports,
  type SanctionDuration,
  setPostEditorPick,
  setPostHidden,
} from "../../api/community";
import { ApiRequestError } from "../../api/http";
import { useSelectionStore } from "../../stores/selection";
import { SymbolChip } from "../community/SymbolChip";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { Badge } from "../ui/Badge";
import { Segmented } from "../ui/Segmented";
import "../community/community.css";
import "./opsCommunity.css";

const SANCTION_DURATIONS = [
  { value: "1d", label: "1일" },
  { value: "7d", label: "7일" },
  { value: "permanent", label: "영구" },
] as const;

const DURATION_LABELS: Record<SanctionDuration, string> = {
  "1d": "1일",
  "7d": "7일",
  permanent: "영구",
};

const TARGET_LABELS: Record<OpsReportItem["targetKind"], string> = {
  post: "게시글",
  comment: "댓글",
  chat: "채팅",
};

export function ModerationTab() {
  const queryClient = useQueryClient();
  const showToast = useSelectionStore((s) => s.showToast);

  const [hideReasons, setHideReasons] = useState<Readonly<Record<string, string>>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [sanctionAccountId, setSanctionAccountId] = useState("");
  const [sanctionDuration, setSanctionDuration] = useState<SanctionDuration>("1d");
  const [sanctionReason, setSanctionReason] = useState("");
  const [sanctionError, setSanctionError] = useState<string | null>(null);
  const [sanctionBusy, setSanctionBusy] = useState(false);

  const reportsQuery = useQuery({
    queryKey: ["ops", "community-reports"],
    queryFn: ({ signal }) => fetchOpsReports(signal),
    staleTime: 10_000,
  });

  const sanctionsQuery = useQuery({
    queryKey: ["ops", "community-sanctions"],
    queryFn: ({ signal }) => fetchOpsSanctions(signal),
    staleTime: 10_000,
  });

  const refreshReports = () => {
    void queryClient.invalidateQueries({ queryKey: ["ops", "community-reports"] });
  };

  const refreshSanctions = () => {
    void queryClient.invalidateQueries({ queryKey: ["ops", "community-sanctions"] });
  };

  const handleToggleHide = async (report: OpsReportItem) => {
    setBusyId(report.id);
    try {
      const nextHidden = !report.targetHidden;
      const reason = hideReasons[report.targetId]?.trim() || "신고 검토 후 숨김";
      await setPostHidden(report.targetId, nextHidden, nextHidden ? reason : undefined);
      showToast(nextHidden ? "글을 숨겼습니다" : "숨김을 해제했습니다", { tone: "info" });
      refreshReports();
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "숨김 처리에 실패했습니다", { tone: "error" });
    } finally {
      setBusyId(null);
    }
  };

  const handleResolveReports = async (report: OpsReportItem) => {
    setBusyId(report.id);
    try {
      await resolvePostReports(report.targetId);
      showToast("신고 접힘을 해제했습니다", { tone: "info" });
      refreshReports();
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "신고 해제에 실패했습니다", { tone: "error" });
    } finally {
      setBusyId(null);
    }
  };

  const handleTogglePick = async (report: OpsReportItem) => {
    setBusyId(report.id);
    try {
      const nextPicked = !report.targetEditorPick;
      const res = await setPostEditorPick(report.targetId, nextPicked);
      showToast(res.editorPick ? "운영 추천으로 지정했습니다" : "운영 추천을 해제했습니다", { tone: "info" });
      refreshReports();
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "추천 변경에 실패했습니다", { tone: "error" });
    } finally {
      setBusyId(null);
    }
  };

  const handleCreateSanction = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const accountId = sanctionAccountId.trim();
    const reason = sanctionReason.trim();
    if (!accountId) {
      setSanctionError("계정 ID를 입력하세요");
      return;
    }
    if (!reason) {
      setSanctionError("제재 사유를 입력하세요");
      return;
    }
    setSanctionBusy(true);
    setSanctionError(null);
    try {
      await createOpsSanction({ accountId, duration: sanctionDuration, reason });
      setSanctionAccountId("");
      setSanctionReason("");
      showToast("제재를 등록했습니다", { tone: "info" });
      refreshSanctions();
    } catch (err) {
      setSanctionError(err instanceof ApiRequestError ? err.message : "제재를 등록하지 못했습니다");
    } finally {
      setSanctionBusy(false);
    }
  };

  const handleLiftSanction = async (id: string) => {
    try {
      await deleteOpsSanction(id);
      showToast("제재를 해제했습니다", { tone: "info" });
      refreshSanctions();
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "제재를 해제하지 못했습니다", { tone: "error" });
    }
  };

  const spikes = reportsQuery.data?.symbolSpikes ?? [];
  const reports = reportsQuery.data?.reports ?? [];
  const sanctions = sanctionsQuery.data?.sanctions ?? [];

  return (
    <div className="ops-comm-wrap ops-moderation">
      <div className="ops-moderation-main">
      {spikes.length > 0 && (
        <section className="ops-comm-card" aria-label="최근 1시간 급증 종목">
          <h2 className="ops-comm-section-title page-part-title">최근 1시간 글 급증 종목</h2>
          <div className="ops-comm-spikes">
            {spikes.map((spike) => (
              <div key={spike.symbol} className="ops-comm-spike-item">
                <SymbolChip code={spike.symbol} />
                <span className="ops-comm-spike-count num">
                  {spike.postCount}건 · {spike.uniqueAuthors}명
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="ops-comm-card" aria-label="신고 목록">
        <h2 className="ops-comm-section-title page-part-title">신고 검토</h2>
        {reportsQuery.isPending ? (
          <Skeleton label="신고 목록을 불러오는 중" shape="card" rows={3} />
        ) : reportsQuery.isError ? (
          <ErrorState message="신고 목록을 불러오지 못했습니다" retry={() => void reportsQuery.refetch()} />
        ) : reports.length === 0 ? (
          <EmptyState title="열린 신고가 없습니다" />
        ) : (
          <ul className="ops-comm-report-list">
            {reports.map((report) => {
              const isPost = report.targetKind === "post";
              const isBusy = busyId === report.id;
              const isPicked = report.targetEditorPick;
              const isReviewed = report.status === "reviewed";
              const authorLabel = report.targetAuthorName ?? "알 수 없음";
              return (
                <li key={report.id} className="ops-comm-report-item">
                  <div className="ops-comm-report-top">
                    <Badge tone="neutral">{TARGET_LABELS[report.targetKind]}</Badge>
                    <Badge tone={isReviewed ? "success" : "warning"}>{isReviewed ? "검토 완료" : "미검토"}</Badge>
                    <Badge tone="warning">신고 {report.targetReportCount}건</Badge>
                    {report.targetFolded && <Badge tone="warning">접힘</Badge>}
                    {report.targetHidden && <Badge tone="danger">숨김</Badge>}
                    {isPicked && <Badge tone="accent">운영 추천</Badge>}
                    <span className="ops-comm-meta-text">
                      작성자: {authorLabel}
                      {report.targetAuthorAccount ? ` (${report.targetAuthorAccount})` : ""}
                    </span>
                    <span className="ops-comm-meta-text num">{formatCommunityTime(report.createdAtMs)}</span>
                  </div>
                  <p className="ops-comm-report-preview">{report.targetPreview ?? "(내용 없음)"}</p>
                  <p className="ops-comm-meta-text">
                    신고 사유: {report.reason} · 신고자: {report.reporterAccount}
                  </p>
                  <div className="ops-comm-report-actions">
                    {isPost && (
                      <>
                        <input
                          type="text"
                          className="ui-field ops-comm-reason-input"
                          value={hideReasons[report.targetId] ?? ""}
                          placeholder="숨김 사유"
                          aria-label="숨김 사유"
                          onChange={(event) =>
                            setHideReasons((prev) => ({ ...prev, [report.targetId]: event.target.value }))
                          }
                        />
                        <button
                          type="button"
                          className={report.targetHidden ? "btn btn-sm" : "btn-danger btn-sm"}
                          disabled={isBusy}
                          onClick={() => void handleToggleHide(report)}
                        >
                          {report.targetHidden ? "숨김 해제" : "숨기기"}
                        </button>
                        {report.targetFolded && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={isBusy}
                            onClick={() => void handleResolveReports(report)}
                          >
                            신고 해제
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={isBusy}
                          onClick={() => void handleTogglePick(report)}
                        >
                          {isPicked ? "추천 해제" : "운영 추천"}
                        </button>
                      </>
                    )}
                    {report.targetAuthorAccount !== null && (
                      <button
                        type="button"
                        className="btn-ghost btn-sm"
                        onClick={() => {
                          setSanctionAccountId(report.targetAuthorAccount!);
                          setSanctionReason(report.reason);
                        }}
                      >
                        작성자 제재 채우기
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      </div>

      <section className="ops-comm-card ops-moderation-sanctions" aria-label="사용자 제재">
        <h2 className="ops-comm-section-title page-part-title">사용자 제재</h2>
        <form className="ops-comm-form" onSubmit={(event) => void handleCreateSanction(event)}>
          <div className="ops-comm-sanction-row">
            <input
              type="text"
              className="ui-field ops-comm-account-input"
              value={sanctionAccountId}
              placeholder="계정 ID"
              aria-label="제재할 계정 ID"
              onChange={(event) => {
                setSanctionAccountId(event.target.value);
                if (sanctionError !== null) setSanctionError(null);
              }}
            />
            <Segmented
              label="제재 기간"
              variant="plain"
              size="sm"
              options={SANCTION_DURATIONS}
              value={sanctionDuration}
              onChange={(next) => setSanctionDuration(next)}
            />
          </div>
          <div className="ops-comm-sanction-row">
            <input
              type="text"
              className="ui-field ops-comm-reason-input"
              value={sanctionReason}
              placeholder="제재 사유"
              aria-label="제재 사유"
              onChange={(event) => {
                setSanctionReason(event.target.value);
                if (sanctionError !== null) setSanctionError(null);
              }}
            />
            <button type="submit" className="btn-danger" disabled={sanctionBusy}>
              제재 적용
            </button>
          </div>
          {sanctionError !== null && <p role="alert" className="ops-comm-error">{sanctionError}</p>}
        </form>

        {sanctionsQuery.isPending ? (
          <Skeleton label="제재 목록을 불러오는 중" shape="row" rows={3} />
        ) : sanctionsQuery.isError ? (
          <ErrorState message="제재 목록을 불러오지 못했습니다" retry={() => void sanctionsQuery.refetch()} />
        ) : sanctions.length === 0 ? (
          <EmptyState title="적용 중인 제재가 없습니다" />
        ) : (
          <div className="ops-comm-table-wrap">
            <table className="ops-comm-table">
              <thead className="ui-colhead" data-surface="page">
                <tr>
                  <th scope="col">계정</th>
                  <th scope="col">기간</th>
                  <th scope="col">사유</th>
                  <th scope="col">만료</th>
                  <th scope="col">작업</th>
                </tr>
              </thead>
              <tbody>
                {sanctions.map((item) => (
                  <tr key={item.id}>
                    <td>{item.accountId}</td>
                    <td>
                      <Badge tone={item.duration === "permanent" ? "danger" : "warning"}>
                        {DURATION_LABELS[item.duration]}
                      </Badge>
                    </td>
                    <td>{item.reason}</td>
                    <td className="num">
                      {item.expiresAtMs === null ? "영구" : formatFullDateTime(item.expiresAtMs)}
                    </td>
                    <td>
                      {item.active ? (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => void handleLiftSanction(item.id)}
                        >
                          해제
                        </button>
                      ) : (
                        <Badge tone="neutral">해제됨</Badge>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
