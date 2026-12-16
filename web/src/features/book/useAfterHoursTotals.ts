import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import type { AfterHoursClose } from "../../api/generated/AfterHoursClose";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { getJson } from "../../api/http";
import { askUntilSettled, type Received, receivedFrom } from "../../api/received";
import { type AfterHoursSlot, afterHoursValue, slotDate, type ShownAfterHours } from "./afterHoursSlot";
import { readAfterHours, recordAfterHours } from "./afterHoursCache";
import type { AfterHoursState } from "./bookModel";
import { type AfterHoursTotals, AFTER_HOURS_CLOSES } from "./sessionWindows";

const SETTLE_GRACE_SECONDS = 300;

function isSettled(received: Received<AfterHoursClose>, slot: AfterHoursSlot, live: boolean): boolean {
  if (live) return received.data.totals !== null;
  return receivedFrom(received.receivedAt, slot.day, AFTER_HOURS_CLOSES[slot.session].until + SETTLE_GRACE_SECONDS);
}

const askedSameClose = (key: readonly unknown[], code: SymbolCode, date: string, session: AfterHoursSlot["session"]): boolean =>
  key[1] === code && key[2] === date && key[3] === session;

const afterHoursCloseQuery = (code: SymbolCode, slot: AfterHoursSlot, live: boolean) => {
  const date = slotDate(slot);
  return {
    queryKey: ["after-hours-close", code, date, slot.session, live] as const,
    ...askUntilSettled(
      (signal) => getJson<AfterHoursClose>(`/api/symbols/${encodeURIComponent(code)}/after-hours?date=${date}&session=${slot.session}`, signal),
      (received) => isSettled(received, slot, live),
    ),
    placeholderData: (previous: Received<AfterHoursClose> | undefined, previousQuery: { readonly queryKey: readonly unknown[] } | undefined) =>
      previousQuery !== undefined && askedSameClose(previousQuery.queryKey, code, date, slot.session) ? previous : undefined,
    select: (received: Received<AfterHoursClose>): AfterHoursTotals | null => received.data.totals,
  };
};

export interface AfterHoursInput {
  readonly code: SymbolCode;
  readonly shown: ShownAfterHours;
  readonly feed: AfterHoursState | null;
  readonly asking: boolean;
}

export function useAfterHoursTotals({ code, shown, feed, asking }: AfterHoursInput): AfterHoursTotals | null {
  useEffect(() => {
    if (feed?.source === "live") recordAfterHours(code, feed.totals);
  }, [code, feed]);
  const served = useQuery({ ...afterHoursCloseQuery(code, shown.slot, shown.live), enabled: asking }).data ?? null;
  const stored = readAfterHours(code, shown.slot.session);
  return useMemo(() => afterHoursValue(shown, { feed, stored, served }), [shown, feed, stored, served]);
}
