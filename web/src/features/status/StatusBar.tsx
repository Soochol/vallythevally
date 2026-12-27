import { lazy, Suspense } from "react";
import { usePublicMode } from "../../api/serverMode";
import { useKiwoomStore } from "../../stores/kiwoom";
import { useLayoutStore } from "../../stores/layout";
import { useIsVisitor } from "../../stores/persist";
import { RelayLimitChip } from "../relay-limits/RelayLimitChip";
import { ConnectionIndicator, useConnectionView } from "./ConnectionIndicator";
import { FinancialStatus } from "./FinancialStatus";
import { IndexTicker } from "./IndexTicker";
import { useSaveView } from "./SaveStatus";

const TuckedTags = lazy(() => import("../workspace/TuckedTags").then((module) => ({ default: module.TuckedTags })));
const VisitorLimitStatus = lazy(() => import("../visitor/VisitorLimitStatus").then((module) => ({ default: module.VisitorLimitStatus })));

export interface StatusBarProps {
  readonly railShown?: boolean;
  readonly workspaceShown?: boolean;
}

export function StatusBar({ railShown = true, workspaceShown = false }: StatusBarProps) {
  const anyTucked = useLayoutStore((s) => (s.layout.placement.tucked?.length ?? 0) > 0);
  const tagsShown = workspaceShown && anyTucked;
  const stopped = useKiwoomStore((s) => s.stopped);
  const connection = useConnectionView();
  const publicMode = usePublicMode();
  const visitor = useIsVisitor();
  const save = useSaveView().indicator.kind;
  return (
    <footer data-save-state={save} data-rail={railShown ? "" : undefined} data-tucked={tagsShown ? "" : undefined} className="status-bar flex min-w-0 flex-none items-center gap-x-3 overflow-hidden whitespace-nowrap pl-3 text-s text-text-2 phone:hidden">
      {tagsShown && (
        <Suspense fallback={null}>
          <TuckedTags />
        </Suspense>
      )}
      {!publicMode && !stopped && connection.tone !== "red" && <ConnectionIndicator view={connection} short />}
      {visitor && (
        <Suspense fallback={null}>
          <VisitorLimitStatus />
        </Suspense>
      )}
      <RelayLimitChip />
      <FinancialStatus />
      <IndexTicker />
    </footer>
  );
}
