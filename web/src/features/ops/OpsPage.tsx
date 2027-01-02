import { lazy, Suspense, useId, useState } from "react";
import { Navigate } from "react-router";
import { useOpsServiceSettings, useOpsStatus } from "../../api/ops";
import { useOpsPendingRequestsCount } from "../../api/requests";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { formatKstClockSeconds } from "../../lib/time";
import { isOpsDeniedError, useCollectorCoverage, useCollectorDisk, useCollectorStatus } from "../../session/collectorApi";
import { receivedAtIso, receivedAtText } from "../collector-board/labels";
import { Skeleton } from "../overlay/State";
import { panelDomId, tabDomId, type TabItem, Tabs } from "../ui/Tabs";
import { CollectorTab } from "./CollectorTab";
import { isReviewed, needsOperator } from "./communityModel";
import { useOpsReports, useOpsSanctions } from "./communityQueries";
import { collectorTopics } from "./collectorTopics";
import { StatusTab } from "./StatusTab";
import { statusTopics } from "./statusTopics";
import { attentionCount } from "./topics";
import { PageDrop, PageFloat } from "../pages/PageDrop";
import "../pages/pageFrame.css";
import "./opsPage.css";

const LazyBroadcastTab = lazy(() => import("./BroadcastTab").then((module) => ({ default: module.BroadcastTab })));
const LazyModerationTab = lazy(() => import("./ModerationTab").then((module) => ({ default: module.ModerationTab })));
const LazyRequestsTab = lazy(() => import("./RequestsTab").then((module) => ({ default: module.RequestsTab })));

type OpsTabId = "status" | "collector" | "broadcast" | "moderation" | "requests";

function isOpsTabId(id: string): id is OpsTabId {
  return id === "status" || id === "collector" || id === "broadcast" || id === "moderation" || id === "requests";
}

const countOf = (value: number): number | undefined => (value > 0 ? value : undefined);

export function OpsPage() {
  const idPrefix = useId();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const [tab, setTab] = useState<OpsTabId>("status");
  const statusQuery = useOpsStatus();
  const settingsQuery = useOpsServiceSettings();
  const collectorStatus = useCollectorStatus();
  const coverage = useCollectorCoverage();
  const disk = useCollectorDisk();
  const reportsQuery = useOpsReports();
  const sanctionsQuery = useOpsSanctions();
  const pendingRequestsCount = useOpsPendingRequestsCount(true);

  const denied =
    statusQuery.data?.kind === "denied" ||
    settingsQuery.data?.kind === "denied" ||
    [collectorStatus, coverage, disk].some((query) => isOpsDeniedError(query.error));
  if (denied) return <Navigate to="/" replace />;

  const status = statusQuery.isError || statusQuery.data?.kind !== "ok" ? null : statusQuery.data.status;
  const settings = settingsQuery.data?.kind === "ok" ? settingsQuery.data.settings : null;
  const openReports = reportsQuery.data?.reports.filter((report) => !isReviewed(report)).length ?? 0;
  const repeatOffenders = sanctionsQuery.data?.chatPauses.filter(needsOperator).length ?? 0;
  const items: readonly TabItem[] = [
    { id: "status", label: "상태", count: status === null ? undefined : countOf(attentionCount(statusTopics(status, settings))) },
    { id: "collector", label: "시세 수신", count: countOf(attentionCount(collectorTopics(collectorStatus.data ?? null, coverage.data ?? null, disk.data ?? null))) },
    { id: "broadcast", label: "공지·메시지" },
    { id: "moderation", label: "신고·제재", count: countOf(openReports + repeatOffenders) },
    { id: "requests", label: "요청사항", count: countOf(pendingRequestsCount) },
  ];

  const generatedAt = tab === "status" ? (status?.generatedAt ?? null) : null;
  const updatedIso = generatedAt === null ? null : receivedAtIso(generatedAt);

  return (
    <div className="page-frame ops-page" data-page-drop="">
      <PageDrop>
        <header className="page-frame-bar ops-head">
          {desktop && <h1 className="page-frame-title">운영</h1>}
          <PageFloat>
            <Tabs
              label="운영 탭"
              idPrefix={idPrefix}
              items={items}
              value={tab}
              onChange={(next) => {
                if (isOpsTabId(next)) setTab(next);
              }}
              className="ops-tabs"
            />
          </PageFloat>
          {generatedAt !== null && (
            <span className="ops-updated">
              {updatedIso === null ? (
                <span className="num">{receivedAtText(generatedAt)}</span>
              ) : (
                <time className="num" dateTime={updatedIso}>{formatKstClockSeconds(generatedAt)}</time>
              )}{" "}
              갱신
            </span>
          )}
        </header>

        <div role="tabpanel" id={panelDomId(idPrefix, tab)} aria-labelledby={tabDomId(idPrefix, tab)} className="page-frame-body ops-panel">
          {tab === "status" ? (
            <StatusTab statusQuery={statusQuery} settingsQuery={settingsQuery} />
          ) : tab === "collector" ? (
            <CollectorTab status={collectorStatus} coverage={coverage} disk={disk} />
          ) : tab === "broadcast" ? (
            <Suspense fallback={<Skeleton label="공지·메시지를 불러오는 중" shape="card" rows={3} />}>
              <LazyBroadcastTab />
            </Suspense>
          ) : tab === "moderation" ? (
            <Suspense fallback={<Skeleton label="신고·제재를 불러오는 중" shape="card" rows={3} />}>
              <LazyModerationTab />
            </Suspense>
          ) : (
            <Suspense fallback={<Skeleton label="요청사항을 불러오는 중" shape="card" rows={3} />}>
              <LazyRequestsTab />
            </Suspense>
          )}
        </div>
      </PageDrop>
    </div>
  );
}
