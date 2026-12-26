import type { Location } from "react-router";
import type { PageVisibility } from "../page-rail/pages";
import { isPlaceShown, placeById, type PhoneLocationFallbacks, type PhoneStockRoute, resolvePhoneLocation } from "./places";
import type { PhoneStockContext } from "./registry";

export interface PhoneBackground {
  readonly pathname: string;
  readonly search: string;
}

export interface SheetHistory {
  readonly background: PhoneBackground | null;
  readonly pushed: boolean;
}

export interface SheetEntry {
  readonly location: Location;
  readonly route: PhoneStockRoute;
  readonly context: PhoneStockContext | null;
}

export type SheetState =
  | { readonly phase: "closed" }
  | { readonly phase: "opening" | "open" | "dragging" | "closing"; readonly entry: SheetEntry };

export type SheetPhase = SheetState["phase"];

export const CLOSED_SHEET: SheetState = { phase: "closed" };

export function initialSheet(entry: SheetEntry | null): SheetState {
  return entry === null ? CLOSED_SHEET : { phase: "open", entry };
}

export function routeSheet(state: SheetState, entry: SheetEntry | null): SheetState {
  if (entry === null) {
    return state.phase === "closed" || state.phase === "closing" ? state : { phase: "closing", entry: state.entry };
  }
  if (state.phase === "closed" || state.phase === "closing") return { phase: "opening", entry };
  return state.entry.location === entry.location ? state : { phase: state.phase, entry };
}

export function settleSheet(state: SheetState): SheetState {
  if (state.phase === "opening") return { phase: "open", entry: state.entry };
  return state.phase === "closing" ? CLOSED_SHEET : state;
}

export function dragSheet(state: SheetState, dragging: boolean): SheetState {
  if (dragging) return state.phase === "opening" || state.phase === "open" ? { phase: "dragging", entry: state.entry } : state;
  return state.phase === "dragging" ? { phase: "open", entry: state.entry } : state;
}

export function readSheetHistory(state: unknown): SheetHistory {
  const record = typeof state === "object" && state !== null ? (state as { readonly phoneBackground?: unknown; readonly phonePushed?: unknown }) : {};
  const background = record.phoneBackground as Partial<PhoneBackground> | null | undefined;
  return {
    background:
      typeof background?.pathname === "string" && typeof background.search === "string"
        ? { pathname: background.pathname, search: background.search }
        : null,
    pushed: record.phonePushed === true,
  };
}

export function backgroundHref(location: PhoneBackground): string {
  return `${location.pathname}${location.search}`;
}

export function locationOfHref(href: string, key: string): Location {
  const url = new URL(href, "https://phone.local");
  return { pathname: url.pathname, search: url.search, hash: "", state: null, key };
}

const TODAY_BACKGROUND = locationOfHref(placeById("today").href, "phone-background");

export function pickBackground(history: PhoneBackground | null, seen: Location | null, lastHref: string | null): Location {
  if (history !== null) {
    return seen !== null && seen.pathname === history.pathname && seen.search === history.search
      ? seen
      : locationOfHref(backgroundHref(history), "phone-background");
  }
  if (seen !== null) return seen;
  return lastHref === null ? TODAY_BACKGROUND : locationOfHref(lastHref, "phone-background");
}

export function shownBackground(background: Location, fallbacks: PhoneLocationFallbacks, publicMode: boolean, visibility: PageVisibility): Location {
  const resolved = resolvePhoneLocation(background.pathname, background.search, fallbacks);
  return resolved.kind === "place" && isPlaceShown(placeById(resolved.place), publicMode, visibility) ? background : TODAY_BACKGROUND;
}
