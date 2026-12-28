import { lazy, Suspense } from "react";
import { useLayoutStore } from "../../stores/layout";
import { useIsVisitor } from "../../stores/persist";
import { RelayLimitChip } from "../relay-limits/RelayLimitChip";
import { FinancialStatus } from "./FinancialStatus";
import { IndexTicker } from "./IndexTicker";
import { useSaveView } from "./SaveStatus";

const TuckedTags = lazy(() => import("../workspace/TuckedTags").then((module) => ({ default: module.TuckedTags })));
const VisitorLimitStatus = lazy(() => import("../visitor/VisitorLimitStatus").then((module) => ({ default: module.VisitorLimitStatus })));

export interface StatusBarProps {
  readonly workspaceShown?: boolean;
}

export function StatusBar({ workspaceShown = false }: StatusBarProps) {
  const anyTucked = useLayoutStore((s) => (s.layout.placement.tucked?.length ?? 0) > 0);
  const tagsShown = workspaceShown && anyTucked;
  const visitor = useIsVisitor();
  const save = useSaveView().indicator.kind;
  return (
    <footer data-save-state={save} data-tucked={tagsShown ? "" : undefined} className="status-bar flex min-w-0 flex-none items-center gap-x-3 overflow-hidden whitespace-nowrap pl-3 text-s text-text-2 phone:hidden">
      {tagsShown && (
        <Suspense fallback={null}>
          <TuckedTags />
        </Suspense>
      )}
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
