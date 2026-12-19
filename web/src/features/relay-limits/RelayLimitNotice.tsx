import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useServerMarketClosed, useSymbolRegularClosed } from "../../stores/marketClosed";
import { useRelayLimit } from "../../stores/relayLimits";
import { MarketStatusLine } from "../market-window/MarketStatusBar";
import { notRealtimeLine } from "./copy";
import { useKeylessRelay } from "./useKeylessRelay";

export function RelayLimitNotice({ code }: { code: SymbolCode }) {
  const keyless = useKeylessRelay();
  const marketClosed = useServerMarketClosed();
  const regularClosed = useSymbolRegularClosed(code);
  const reason = useRelayLimit(code);
  if (!keyless || marketClosed === true || regularClosed || reason === null) return null;
  return <MarketStatusLine tone="info" testId="relay-limit-notice" kind={reason} text={notRealtimeLine(reason)} />;
}
