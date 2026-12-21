import { lazy, Suspense, useCallback, useId, useState } from "react";
import { Navigate } from "react-router";
import { useOpsStatus } from "../../api/ops";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { CollectorBoard } from "../collector-board/CollectorBoard";
import { receivedAtIso, receivedAtText } from "../collector-board/labels";
import { ErrorState, Skeleton } from "../overlay/State";
import { panelDomId, tabDomId, Tabs } from "../ui/Tabs";
import { ServiceStatus } from "./ServiceStatus";
import "./opsPage.css";

const LazyBroadcastTab = lazy(() => import("./BroadcastTab").then((module) => ({ default: module.BroadcastTab })));
const LazyModerationTab = lazy(() => import("./ModerationTab").then((module) => ({ default: module.ModerationTab })));

type OpsTabId = "status" | "collector" | "broadcast" | "moderation";

const OPS_TABS = [
  { id: "status", label: "서비스 상태" },
  { id: "collector", label: "수집 현황판" },
  { id: "broadcast", label: "공지·메시지" },
  { id: "moderation", label: "신고·제재" },
] as const satisfies readonly { readonly id: OpsTabId; readonly label: string }[];

function isOpsTabId(id: string): id is OpsTabId {
  return id === "status" || id === "collector" || id === "broadcast" || id === "moderation";
}

export function OpsPage() {
  const idPrefix = useId();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const [tab, setTab] = useState<OpsTabId>("status");
  const [collectorDenied, setCollectorDenied] = useState(false);
  const handleCollectorDenied = useCallback(() => setCollectorDenied(true), []);
  const statusQuery = useOpsStatus(tab === "status");
  const statusResult = statusQuery.data;

  if (collectorDenied || statusResult?.kind === "denied") {
    return <Navigate to="/" replace />;
  }

  const generatedAt = statusResult?.status.generatedAt ?? null;
  const updatedIso = generatedAt === null ? null : receivedAtIso(generatedAt);

  return (
    <div className="ops-page">
      {(desktop || generatedAt !== null) && (
        <header className="ops-head">
          {desktop && <h1 className="ops-title">운영</h1>}
          {generatedAt !== null && (
            <span className="ops-updated">
              마지막 갱신{" "}
              {updatedIso === null ? (
                <span className="num">{receivedAtText(generatedAt)}</span>
              ) : (
                <time className="num" dateTime={updatedIso}>{receivedAtText(generatedAt)}</time>
              )}
            </span>
          )}
        </header>
      )}

      <Tabs
        label="운영 탭"
        idPrefix={idPrefix}
        items={OPS_TABS}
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
          statusQuery.isPending ? (
            <Skeleton label="서비스 상태를 불러오는 중" />
          ) : statusQuery.isError || statusResult === undefined ? (
            <ErrorState message="서비스 상태를 불러오지 못했습니다" retry={() => void statusQuery.refetch()} />
          ) : (
            <ServiceStatus status={statusResult.status} />
          )
        ) : tab === "collector" ? (
          <CollectorBoard onDenied={handleCollectorDenied} />
        ) : tab === "broadcast" ? (
          <Suspense fallback={<Skeleton label="공지·메시지를 불러오는 중" shape="card" rows={3} />}>
            <LazyBroadcastTab />
          </Suspense>
        ) : (
          <Suspense fallback={<Skeleton label="신고·제재를 불러오는 중" shape="card" rows={3} />}>
            <LazyModerationTab />
          </Suspense>
        )}
      </div>
    </div>
  );
}
