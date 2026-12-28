import { Link, Navigate } from "react-router";
import { collectorAllowed, useCollectorAccess } from "../../session/collectorApi";
import { usePublicMode } from "../../api/serverMode";
import { useIsOperator } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import { usePersistStore } from "../../stores/persist";
import { AccountMenuButton } from "../account-menu/AccountMenuButton";
import { pathOfPage } from "../page-rail/pages";
import { RouteShell } from "../shell/RouteShell";
import { ConnectionViewHost } from "../status/ConnectionViewHost";
import { CollectorBoard } from "./CollectorBoard";

export function CollectorPage() {
  const publicMode = usePublicMode();
  const account = useAccountStore((s) => s.status);
  const operator = useIsOperator();
  const access = useCollectorAccess();
  const restoring = usePersistStore((s) => s.phase.kind === "restoring");
  return (
    <RouteShell signedOutRedirect overlaysEnabled={!restoring}>
      {publicMode ? (
        account === null ? (
          <div className="h-dvh bg-bg" aria-busy="true" aria-label="시세 수신 현황판 권한을 확인하는 중" />
        ) : (
          <Navigate to={operator ? "/ops" : "/"} replace />
        )
      ) : access.isPending ? (
        <div className="h-dvh bg-bg" aria-busy="true" aria-label="시세 수신 현황판 권한을 확인하는 중" />
      ) : !collectorAllowed(access) ? (
        <Navigate to="/" replace />
      ) : (
        <main className="h-dvh overflow-y-auto bg-bg text-text">
          <ConnectionViewHost />
          <div className="mx-auto flex max-w-[64rem] flex-col gap-4 px-4 py-4">
            <header className="flex items-center gap-3">
              <Link to={pathOfPage("workspace")} className="btn btn-sm">‹ 차트</Link>
              <h1 className="text-l font-semibold">시세 수신 현황판</h1>
              <div className="flex-1" />
              <AccountMenuButton disabled={restoring} />
            </header>
            <CollectorBoard />
          </div>
        </main>
      )}
    </RouteShell>
  );
}
