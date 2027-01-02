import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  deleteOpsSanction,
  formatCommunityTime,
  type OpsReportItem,
  resolveReports,
  type SanctionDuration,
  type SanctionItem,
  setPostEditorPick,
  setPostHidden,
} from "../../api/community";
import { ApiRequestError } from "../../api/http";
import { useSelectionStore } from "../../stores/selection";
import { SymbolChip } from "../community/SymbolChip";
import { ErrorState, Skeleton } from "../overlay/State";
import { Badge } from "../ui/Badge";
import { SlidingPlate } from "../overlay/PagePlate";
import { Segmented } from "../ui/Segmented";
import { isDeletedPost, isReviewed, sanctionEndedLabel, sanctionUntil } from "./communityModel";
import { OPS_REPORTS_KEY, OPS_SANCTIONS_KEY, useOpsReports, useOpsSanctions } from "./communityQueries";
import { PauseDetail, PauseRows } from "./ChatPauses";
import { ChatModeration } from "./ChatModeration";
import { SanctionForm } from "./SanctionForm";
import { SplitRow, SplitView } from "./SplitView";
import "../community/community.css";

type ModerationView = "reports" | "chat" | "sanctions";
type SanctionPick = { readonly kind: "none" } | { readonly kind: "new" } | { readonly kind: "sanction" | "pause"; readonly id: string };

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

  const [view, setView] = useState<ModerationView>("reports");
  const [reportId, setReportId] = useState<string | null>(null);
  const [sanctionPick, setSanctionPick] = useState<SanctionPick>({ kind: "none" });
  const [opened, setOpened] = useState(false);
  const [hideReasons, setHideReasons] = useState<Readonly<Record<string, string>>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const reportsQuery = useOpsReports();
  const sanctionsQuery = useOpsSanctions();

  const act = async (report: OpsReportItem, run: () => Promise<string>, failure: string) => {
    setBusyId(report.id);
    try {
      showToast(await run(), { tone: "info" });
      void queryClient.invalidateQueries({ queryKey: OPS_REPORTS_KEY });
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : failure, { tone: "error" });
    } finally {
      setBusyId(null);
    }
  };

  const toggleHide = (report: OpsReportItem) =>
    act(report, async () => {
      const nextHidden = !report.targetHidden;
      const reason = hideReasons[report.targetId]?.trim() || "신고 검토 후 숨김";
      await setPostHidden(report.targetId, nextHidden, nextHidden ? reason : undefined);
      return nextHidden ? "글을 숨겼습니다" : "숨김을 해제했습니다";
    }, "숨김 처리에 실패했습니다");

  const resolve = (report: OpsReportItem) =>
    act(report, async () => {
      await resolveReports(report.targetKind, report.targetId);
      return report.targetFolded ? "신고 접힘을 해제했습니다" : "신고를 해제했습니다";
    }, "신고 해제에 실패했습니다");

  const togglePick = (report: OpsReportItem) =>
    act(report, async () => {
      const { editorPick } = await setPostEditorPick(report.targetId, !report.targetEditorPick);
      return editorPick ? "운영 추천으로 지정했습니다" : "운영 추천을 해제했습니다";
    }, "추천 변경에 실패했습니다");

  const liftSanction = async (id: string) => {
    try {
      await deleteOpsSanction(id);
      showToast("제재를 해제했습니다", { tone: "info" });
      setSanctionPick({ kind: "sanction", id });
      void queryClient.invalidateQueries({ queryKey: OPS_SANCTIONS_KEY });
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "제재를 해제하지 못했습니다", { tone: "error" });
    }
  };

  const spikes = reportsQuery.data?.symbolSpikes ?? [];
  const reports = reportsQuery.data?.reports ?? [];
  const openReports = reports.filter((report) => !isReviewed(report));
  const reviewedReports = reports.filter(isReviewed);
  const report = reports.find((item) => item.id === reportId) ?? null;
  const firstReport = openReports[0] ?? reviewedReports[0];
  if (reportId === null && firstReport !== undefined) setReportId(firstReport.id);

  const sanctions = sanctionsQuery.data?.sanctions ?? [];
  const activeSanctions = sanctions.filter((item) => item.active);
  const endedSanctions = sanctions.filter((item) => !item.active);
  const sanction = sanctions.find((item) => sanctionPick.kind === "sanction" && item.id === sanctionPick.id) ?? null;
  const pauses = sanctionsQuery.data?.chatPauses ?? [];
  const activePauses = pauses.filter((item) => item.active);
  const endedPauses = pauses.filter((item) => !item.active);
  const pause = pauses.find((item) => sanctionPick.kind === "pause" && item.id === sanctionPick.id) ?? null;
  const pickPause = (id: string) => {
    setSanctionPick({ kind: "pause", id });
    setOpened(true);
  };
  const firstSanction = activeSanctions[0] ?? endedSanctions[0];
  if (sanctionPick.kind === "none" && firstSanction !== undefined) setSanctionPick({ kind: "sanction", id: firstSanction.id });

  const reportRows = (items: readonly OpsReportItem[], label: string) => (
    <ul className="ops-rows" aria-label={label}>
      <SlidingPlate as="li" soft />
      {items.map((item) => (
        <SplitRow
          key={item.id}
          title={item.targetPreview ?? "(내용 없음)"}
          state={isReviewed(item) ? "검토 완료" : `신고 ${item.targetReportCount}건`}
          tone={isReviewed(item) ? undefined : "warn"}
          detail={`${TARGET_LABELS[item.targetKind]}, ${item.targetAuthorName ?? "알 수 없음"}`}
          aside={formatCommunityTime(item.createdAtMs)}
          current={item.id === report?.id}
          onSelect={() => {
            setReportId(item.id);
            setOpened(true);
          }}
        />
      ))}
    </ul>
  );

  const sanctionRows = (items: readonly SanctionItem[], label: string) => (
    <ul className="ops-rows" aria-label={label}>
      <SlidingPlate as="li" soft />
      {items.map((item) => (
        <SplitRow
          key={item.id}
          title={item.accountId}
          state={item.active ? DURATION_LABELS[item.duration] : sanctionEndedLabel(item)}
          tone={item.active && item.duration === "permanent" ? "warn" : undefined}
          detail={item.reason}
          aside={sanctionUntil(item)}
          current={item.id === sanction?.id}
          onSelect={() => {
            setSanctionPick({ kind: "sanction", id: item.id });
            setOpened(true);
          }}
        />
      ))}
    </ul>
  );

  const reportList = reportsQuery.isPending ? (
    <Skeleton label="신고 목록을 불러오는 중" shape="row" rows={3} />
  ) : reportsQuery.isError ? (
    <ErrorState message="신고 목록을 불러오지 못했습니다" retry={() => void reportsQuery.refetch()} />
  ) : (
    <>
      {openReports.length === 0 ? <p className="ops-none">열린 신고가 없습니다</p> : reportRows(openReports, "열린 신고")}
      {reviewedReports.length > 0 && (
        <section className="ops-group">
          <h2 className="ops-subtitle">검토한 신고</h2>
          {reportRows(reviewedReports, "검토한 신고")}
        </section>
      )}
      {spikes.length > 0 && (
        <section className="ops-group" aria-label="최근 1시간 급증 종목">
          <h2 className="ops-subtitle">최근 1시간 글 급증 종목</h2>
          <ul className="ops-spikes">
            {spikes.map((spike) => (
              <li key={spike.symbol}>
                <SymbolChip code={spike.symbol} />
                <span className="ops-note num">
                  {spike.postCount}건 · {spike.uniqueAuthors}명
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );

  const sanctionList = sanctionsQuery.isPending ? (
    <Skeleton label="제재 목록을 불러오는 중" shape="row" rows={3} />
  ) : sanctionsQuery.isError ? (
    <ErrorState message="제재 목록을 불러오지 못했습니다" retry={() => void sanctionsQuery.refetch()} />
  ) : (
    <>
      {activeSanctions.length === 0 ? <p className="ops-none">적용 중인 제재가 없습니다</p> : sanctionRows(activeSanctions, "적용 중인 제재")}
      {activePauses.length > 0 && <PauseRows title="도배로 멈춘 채팅" pauses={activePauses} chosenId={pause?.id ?? null} onPick={pickPause} />}
      {endedSanctions.length > 0 && (
        <section className="ops-group">
          <h2 className="ops-subtitle">끝난 제재</h2>
          {sanctionRows(endedSanctions, "끝난 제재")}
        </section>
      )}
      {endedPauses.length > 0 && <PauseRows title="최근 7일에 멈췄던 채팅" pauses={endedPauses} chosenId={pause?.id ?? null} onPick={pickPause} />}
    </>
  );

  const resolveButton = report !== null && (report.targetFolded || !isReviewed(report)) && (
    <button type="button" className="btn" disabled={busyId === report.id} onClick={() => void resolve(report)}>
      신고 해제
    </button>
  );

  const canModeratePost = report !== null && report.targetKind === "post" && !isDeletedPost(report);

  const reportDetail =
    report === null ? (
      <p className="ops-none">고른 신고가 없습니다</p>
    ) : (
      <article className="ops-message">
        <div>
          <h2 className="page-part-title ops-pane-title">
            {report.targetAuthorName ?? "알 수 없음"}의 {TARGET_LABELS[report.targetKind]}
          </h2>
          <p className="ops-note num">
            신고 {report.targetReportCount}건, 사유 {report.reason}, {formatCommunityTime(report.createdAtMs)}
          </p>
          <p className="ops-note">
            신고자 {report.reporterAccount}
            {report.targetAuthorAccount === null ? "" : `, 작성자 계정 ${report.targetAuthorAccount}`}
          </p>
          <div className="ops-flags">
            <Badge tone={isReviewed(report) ? "success" : "warning"}>{isReviewed(report) ? "검토 완료" : "미검토"}</Badge>
            {report.targetFolded && <Badge tone="warning">접힘</Badge>}
            {report.targetHidden && <Badge tone="danger">숨김</Badge>}
            {report.targetEditorPick && <Badge tone="accent">운영 추천</Badge>}
          </div>
        </div>
        <p className="ops-body">{report.targetPreview ?? "(내용 없음)"}</p>
        {report.targetImageUrl && <img className="ops-image" src={report.targetImageUrl} alt="신고된 그림" />}
        {!canModeratePost && resolveButton && <div className="ops-actions">{resolveButton}</div>}
        {canModeratePost && (
          <div className="ops-actions">
            <input
              type="text"
              className="ui-field ops-grow"
              value={hideReasons[report.targetId] ?? ""}
              placeholder="숨김 사유"
              aria-label="숨김 사유"
              onChange={(event) => setHideReasons((prev) => ({ ...prev, [report.targetId]: event.target.value }))}
            />
            <button
              type="button"
              className={report.targetHidden ? "btn" : "btn-danger"}
              disabled={busyId === report.id}
              onClick={() => void toggleHide(report)}
            >
              {report.targetHidden ? "숨김 해제" : "숨기기"}
            </button>
            {resolveButton}
            <button type="button" className="btn-ghost" disabled={busyId === report.id} onClick={() => void togglePick(report)}>
              {report.targetEditorPick ? "추천 해제" : "운영 추천"}
            </button>
          </div>
        )}
        {report.targetAuthorAccount !== null && (
          <section className="ops-divided" aria-label="작성자 제재">
            <h3 className="ops-subtitle">작성자 제재</h3>
            <SanctionForm key={report.id} accountId={report.targetAuthorAccount} initialReason={report.reason} />
          </section>
        )}
      </article>
    );

  const sanctionDetail =
    sanctionPick.kind === "new" ? (
      <>
        <h2 className="page-part-title ops-pane-title">새 제재</h2>
        <SanctionForm accountId={null} onCreated={(id) => setSanctionPick({ kind: "sanction", id })} />
      </>
    ) : pause !== null ? (
      <PauseDetail key={pause.id} pause={pause} onSanctioned={(id) => setSanctionPick({ kind: "sanction", id })} />
    ) : sanction === null ? (
      <p className="ops-none">고른 제재가 없습니다</p>
    ) : (
      <article className="ops-message">
        <div className="ops-pane-head">
          <div>
            <h2 className="page-part-title ops-pane-title">{sanction.accountId}</h2>
            <p className="ops-note num">
              {DURATION_LABELS[sanction.duration]}, {sanction.active ? sanctionUntil(sanction) : sanctionEndedLabel(sanction)}
            </p>
          </div>
          {sanction.active && (
            <button type="button" className="btn btn-sm" onClick={() => void liftSanction(sanction.id)}>
              해제
            </button>
          )}
        </div>
        <p className="ops-body">{sanction.reason}</p>
      </article>
    );

  const viewSwitch = (
    <Segmented<ModerationView>
      label="보기"
      variant="plain"
      size="sm"
      value={view}
      options={[
        { value: "reports", label: `신고 ${openReports.length}` },
        { value: "chat", label: "채팅" },
        { value: "sanctions", label: `제재 중 ${activeSanctions.length + activePauses.length}` },
      ]}
      onChange={setView}
    />
  );

  if (view === "chat") return <ChatModeration viewSwitch={viewSwitch} />;

  return (
    <SplitView
      opened={opened}
      onBack={() => setOpened(false)}
      list={
        <>
          <div className="ops-filter">
            {viewSwitch}
            {view === "sanctions" && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setSanctionPick({ kind: "new" });
                  setOpened(true);
                }}
              >
                새 제재
              </button>
            )}
          </div>
          {view === "reports" ? reportList : sanctionList}
        </>
      }
      detail={view === "reports" ? reportDetail : sanctionDetail}
    />
  );
}
