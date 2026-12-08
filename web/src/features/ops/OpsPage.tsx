import { useCallback, useId, useState } from "react";
import { Navigate } from "react-router";
import { useOpsStatus } from "../../api/ops";
import { CollectorBoard } from "../collector-board/CollectorBoard";
import { receivedAtIso, receivedAtText } from "../collector-board/labels";
import { ErrorState, Skeleton } from "../overlay/State";
import { panelDomId, tabDomId, Tabs } from "../ui/Tabs";
import { ServiceStatus } from "./ServiceStatus";
import "./opsPage.css";

type OpsTabId = "status" | "collector";

const OPS_TABS = [
  { id: "status", label: "서비스 상태" },
  { id: "collector", label: "수집 현황판" },
] as const satisfies readonly { readonly id: OpsTabId; readonly label: string }[];

function isOpsTabId(id: string): id is OpsTabId {
  return id === "status" || id === "collector";
}

export function OpsPage() {
  const idPrefix = useId();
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
      <header className="ops-head">
        <h1 className="ops-title">운영</h1>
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
        ) : (
          <CollectorBoard onDenied={handleCollectorDenied} />
        )}
      </div>
    </div>
  );
}
