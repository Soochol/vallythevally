import { type CSSProperties, lazy, type RefObject, Suspense } from "react";
import { usePublicMode } from "../../api/serverMode";
import { useMediaQuery } from "../../lib/media";
import { useCommPanelStore } from "../../stores/commPanel";
import { useKiwoomStore } from "../../stores/kiwoom";
import { useLayoutStore } from "../../stores/layout";
import { useIsVisitor } from "../../stores/persist";
import { resolveSheetWidthPx, SHEET_PUSH_QUERY } from "../community/sheetLayout";
import { useAvailableSheetWidth } from "../community/useAvailableSheetWidth";
import { RelayLimitChip } from "../relay-limits/RelayLimitChip";
import { ConnectionIndicator, useConnectionView } from "./ConnectionIndicator";
import { FinancialStatus } from "./FinancialStatus";
import { IndexTicker } from "./IndexTicker";
import { useSaveView } from "./SaveStatus";

const TuckedTags = lazy(() => import("../workspace/TuckedTags").then((module) => ({ default: module.TuckedTags })));
const VisitorLimitStatus = lazy(() => import("../visitor/VisitorLimitStatus").then((module) => ({ default: module.VisitorLimitStatus })));

type StatusBarStyle = CSSProperties & { readonly "--status-comm": string };

export interface StatusBarProps {
  readonly sheetVisible?: boolean;
  readonly railShown?: boolean;
  readonly sheetContainerRef?: RefObject<HTMLElement | null>;
  readonly workspaceShown?: boolean;
}

export function StatusBar({ sheetVisible = true, railShown = true, sheetContainerRef, workspaceShown = false }: StatusBarProps) {
  const anyTucked = useLayoutStore((s) => (s.layout.placement.tucked?.length ?? 0) > 0);
  const stopped = useKiwoomStore((s) => s.stopped);
  const connection = useConnectionView();
  const publicMode = usePublicMode();
  const visitor = useIsVisitor();
  const save = useSaveView().indicator.kind;
  const commOpen = useCommPanelStore((s) => s.open);
  const sheetPreset = useCommPanelStore((s) => s.sheetWidths[s.tab]);
  const sheetDragWidth = useCommPanelStore((s) => s.sheetDragWidth);
  const isPush = useMediaQuery(SHEET_PUSH_QUERY);
  const pushActive = sheetVisible && commOpen && isPush;
  const availableWidth = useAvailableSheetWidth({ containerRef: sheetContainerRef, enabled: pushActive });
  const sheetWidth = pushActive ? (sheetDragWidth ?? resolveSheetWidthPx(sheetPreset, availableWidth)) : 0;
  const statusStyle: StatusBarStyle = {
    "--status-comm": sheetWidth > 0 ? `calc(${sheetWidth}px + var(--island-gap))` : "0px",
  };
  return (
    <footer data-save-state={save} data-rail={railShown ? "" : undefined} style={statusStyle} className="status-bar flex min-w-0 flex-none items-center gap-x-3 overflow-hidden whitespace-nowrap pl-3 text-s text-text-2 phone:hidden">
      {workspaceShown && anyTucked && (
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
