import type { AfterHoursSession } from "../../api/generated/AfterHoursSession";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Venue } from "../../api/generated/Venue";
import { AFTER_HOURS_SESSION_LABEL, type ShownAfterHours } from "../book/afterHoursSlot";
import { type StripTotals, stripTotals } from "../book/bookModel";
import { type AfterHoursTotals, tradesAlongsideNxt } from "../book/sessionWindows";
import { formatQuantity } from "./format";

export type TotalsChoice = "clock" | "afterHours";

export type FooterReplay =
  | { readonly kind: "live" }
  | { readonly kind: "past"; readonly at: UnixSeconds }
  | { readonly kind: "none"; readonly at: UnixSeconds | null; readonly gap: boolean };

export type FooterView =
  | { readonly kind: "clock"; readonly session: AfterHoursSession }
  | { readonly kind: "fixedClock" }
  | { readonly kind: "afterHours"; readonly session: AfterHoursSession }
  | { readonly kind: "replay"; readonly at: UnixSeconds; readonly gap: boolean };

export interface FooterViewInput {
  readonly replay: FooterReplay;
  readonly venue: Venue;
  readonly nxtEnabled: boolean | null;
  readonly shown: ShownAfterHours;
  readonly choice: TotalsChoice | null;
}

export function footerViewOf({ replay, venue, nxtEnabled, shown, choice }: FooterViewInput): FooterView {
  if (replay.kind === "past") return { kind: "replay", at: replay.at, gap: false };
  if (replay.kind === "none") return replay.at !== null ? { kind: "replay", at: replay.at, gap: replay.gap } : { kind: "fixedClock" };
  if (venue === "nxt") return { kind: "fixedClock" };
  const session = shown.slot.session;
  const showsAfterHoursByDefault = shown.live && nxtEnabled !== null && !tradesAlongsideNxt(venue, nxtEnabled);
  const wanted = choice ?? (showsAfterHoursByDefault ? "afterHours" : "clock");
  return wanted === "afterHours" ? { kind: "afterHours", session } : { kind: "clock", session };
}

export function footerTotals(view: FooterView, regular: StripTotals, afterHours: AfterHoursTotals | null): StripTotals {
  if (view.kind !== "afterHours") return regular;
  if (afterHours === null) return { ask: null, bid: null, source: "afterHours", description: null };
  return stripTotals(regular, afterHours);
}

export type TotalSide = "ask" | "bid";

const SIDE_NAME: Readonly<Record<TotalSide, string>> = { ask: "매도", bid: "매수" };

export function totalLabel(side: TotalSide, view: FooterView, value: number | null): string {
  const lead = view.kind === "afterHours" ? `${AFTER_HOURS_SESSION_LABEL[view.session]} ` : "";
  return `${lead}${SIDE_NAME[side]} 총잔량 ${value === null ? "없음" : formatQuantity(value)}`;
}
