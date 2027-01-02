import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Venue } from "../../api/generated/Venue";
import { useSymbolInfo } from "../../api/queries";
import type { WindowId } from "../../layout/kinds";
import { shownVenue, type ShownVenue } from "../../lib/venue";
import { useVenue } from "../../stores/ui";
import { useWindowReplayKey } from "../tick-replay/scope";

export function useReplayAwareVenue(code: SymbolCode, windowId?: WindowId): Venue {
  const appVenue = useVenue();
  return useWindowReplayKey(windowId, code) === null ? appVenue : "combined";
}

export function useChartVenue(code: SymbolCode, windowId?: WindowId): ShownVenue | null {
  return shownVenue(code, useReplayAwareVenue(code, windowId), useSymbolInfo(code).data);
}

export function useShownVenue(code: SymbolCode, windowId?: WindowId): Venue {
  return useChartVenue(code, windowId) ?? "combined";
}
