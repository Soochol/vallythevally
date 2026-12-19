import { usePublicMode } from "../../api/serverMode";
import { useKiwoomStore } from "../../stores/kiwoom";
import { RelayLimitChip } from "../relay-limits/RelayLimitChip";
import { ConnectionIndicator, useConnectionView } from "./ConnectionIndicator";
import { FinancialStatus } from "./FinancialStatus";
import { IndexTicker } from "./IndexTicker";
import { SaveStatus } from "./SaveStatus";

export function StatusBar() {
  const stopped = useKiwoomStore((s) => s.stopped);
  const connection = useConnectionView();
  const publicMode = usePublicMode();
  return (
    <footer className="status-bar flex min-w-0 flex-none items-center gap-x-3 overflow-hidden whitespace-nowrap px-3 text-s text-text-2 phone:hidden">
      {!publicMode && !stopped && connection.tone !== "red" && <ConnectionIndicator view={connection} short />}
      <RelayLimitChip />
      <SaveStatus />
      <FinancialStatus />
      <IndexTicker />
    </footer>
  );
}
