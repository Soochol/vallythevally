import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Venue } from "../../api/generated/Venue";
import { useSymbolRegularClosed } from "../../stores/marketClosed";
import { useRelayLimit } from "../../stores/relayLimits";
import { MarketStatusLine } from "../market-window/MarketStatusBar";
import { COMBINED_BOOK_ONLY_TEXT, notRealtimeLine } from "./copy";
import { useKeylessRelay } from "./useKeylessRelay";

export function RelayLimitNotice({ code, venue }: { code: SymbolCode; venue?: Venue }) {
  const keyless = useKeylessRelay();
  const regularClosed = useSymbolRegularClosed(code);
  const reason = useRelayLimit(code);
  if (!keyless || regularClosed) return null;
  if (reason !== null) return <MarketStatusLine tone="info" testId="relay-limit-notice" kind={reason} text={notRealtimeLine(reason)} />;
  if (venue !== undefined && venue !== "combined") return <MarketStatusLine tone="info" testId="relay-limit-notice" kind="venue" text={COMBINED_BOOK_ONLY_TEXT} />;
  return null;
}
