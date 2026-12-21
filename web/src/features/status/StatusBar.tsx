import type { CSSProperties } from "react";
import { usePublicMode } from "../../api/serverMode";
import { useCommPanelStore } from "../../stores/commPanel";
import { useKiwoomStore } from "../../stores/kiwoom";
import { RelayLimitChip } from "../relay-limits/RelayLimitChip";
import { ConnectionIndicator, useConnectionView } from "./ConnectionIndicator";
import { FinancialStatus } from "./FinancialStatus";
import { IndexTicker } from "./IndexTicker";
import { useSaveView } from "./SaveStatus";

export function StatusBar({ rail = false }: { readonly rail?: boolean }) {
  const stopped = useKiwoomStore((s) => s.stopped);
  const connection = useConnectionView();
  const publicMode = usePublicMode();
  const save = useSaveView().indicator.kind;
  const commOpen = useCommPanelStore((s) => s.open);
  const commWidth = useCommPanelStore((s) => s.width);
  const reserve = commOpen ? ({ "--status-comm": `calc(${commWidth}px + var(--island-gap))` } as CSSProperties) : undefined;
  return (
    <footer data-save-state={save} data-rail={rail ? "" : undefined} style={reserve} className="status-bar flex min-w-0 flex-none items-center gap-x-3 overflow-hidden whitespace-nowrap pl-3 text-s text-text-2 phone:hidden">
      {!publicMode && !stopped && connection.tone !== "red" && <ConnectionIndicator view={connection} short />}
      <RelayLimitChip />
      <FinancialStatus />
      <IndexTicker />
    </footer>
  );
}
