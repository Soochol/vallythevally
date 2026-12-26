import { lazy, Suspense, useCallback, useId, useMemo, useState } from "react";
import { Navigate } from "react-router";
import { useOpsStatus } from "../../api/ops";
import { useOpsPendingRequestsCount } from "../../api/requests";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { formatKstClockSeconds } from "../../lib/time";
import { CollectorBoard } from "../collector-board/CollectorBoard";
import { receivedAtIso, receivedAtText } from "../collector-board/labels";
import { ErrorState, Skeleton } from "../overlay/State";
import { panelDomId, tabDomId, type TabItem, Tabs } from "../ui/Tabs";
import { ServiceStatus } from "./ServiceStatus";
import "../pages/pageFrame.css";
import "./opsPage.css";

const LazyBroadcastTab = lazy(() => import("./BroadcastTab").then((module) => ({ default: module.BroadcastTab })));
const LazyModerationTab = lazy(() => import("./ModerationTab").then((module) => ({ default: module.ModerationTab })));
const LazyRequestsTab = lazy(() => import("./RequestsTab").then((module) => ({ default: module.RequestsTab })));

type OpsTabId = "status" | "collector" | "broadcast" | "moderation" | "requests";

function isOpsTabId(id: string): id is OpsTabId {
  return id === "status" || id === "collector" || id === "broadcast" || id === "moderation" || id === "requests";
}

export function OpsPage() {
  const idPrefix = useId();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const [tab, setTab] = useState<OpsTabId>("status");
  const [collectorDenied, setCollectorDenied] = useState(false);
  const handleCollectorDenied = useCallback(() => setCollectorDenied(true), []);
  const statusQuery = useOpsStatus(tab === "status");
  const statusResult = statusQuery.data;
  const pendingRequestsCount = useOpsPendingRequestsCount(true);
  const opsTabs = useMemo<readonly TabItem[]>(
    () => [
      { id: "status", label: "서비스 상태" },
      { id: "collector", label: "시세 수신 현황판" },
      { id: "broadcast", label: "공지·메시지" },
      { id: "moderation", label: "신고·제재" },
      { id: "requests", label: "요청사항", count: pendingRequestsCount > 0 ? pendingRequestsCount : undefined },
    ],
    [pendingRequestsCount],
  );

  if (collectorDenied || statusResult?.kind === "denied") {
    return <Navigate to="/" replace />;
  }

  const generatedAt = tab === "status" ? (statusResult?.status.generatedAt ?? null) : null;
  const updatedIso = generatedAt === null ? null : receivedAtIso(generatedAt);

  return (
    <div className="page-frame ops-page">
      {(desktop || generatedAt !== null) && (
        <header className="page-frame-bar ops-head">
          {desktop && <h1 className="page-frame-title">운영</h1>}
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
      )}

      <div className="page-frame-body ops-body">
        <Tabs
          label="운영 탭"
          idPrefix={idPrefix}
          items={opsTabs}
          value={tab}
          onChange={(next) => {
            if (isOpsTabId(next)) setTab(next);
          }}
          className="ops-tabs"
        />

        <div
          role="tabpanel"
          id={panelDomId(idPrefix, tab)}
          aria-labelledby={tabDomId(idPrefix, tab)}
          className="ops-panel"
        >
          {tab === "status" ? (
            <ServiceStatus
              status={statusQuery.isError ? null : (statusResult?.status ?? null)}
              fallback={
                statusQuery.isPending ? (
                  <Skeleton label="서비스 상태를 불러오는 중" />
                ) : (
                  <ErrorState message="서비스 상태를 불러오지 못했습니다" retry={() => void statusQuery.refetch()} />
                )
              }
            />
          ) : tab === "collector" ? (
            <CollectorBoard onDenied={handleCollectorDenied} />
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
      </div>
    </div>
  );
}
