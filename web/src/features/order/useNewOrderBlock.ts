import { useEffect } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { useRealtimeStopsStore } from "../../stores/realtimeStops";
import { useIpRegistrationNeeded } from "../direct-feed/DirectIpCard";
import { IP_UNREGISTERED_TEXT, STALE_BOOK_TEXT } from "./statusText";

export const isNewOrderBlockText = (text: string | undefined): boolean => text === STALE_BOOK_TEXT || text === IP_UNREGISTERED_TEXT;

export function useNewOrderBlock(windowId: WindowId, code: SymbolCode, bookSilent: boolean): string | null {
  const ipNeeded = useIpRegistrationNeeded();
  useEffect(() => {
    const { reportBlockedBook } = useRealtimeStopsStore.getState();
    reportBlockedBook(windowId, bookSilent ? code : null);
    return () => reportBlockedBook(windowId, null);
  }, [windowId, code, bookSilent]);
  if (!bookSilent) return null;
  return ipNeeded ? IP_UNREGISTERED_TEXT : STALE_BOOK_TEXT;
}
