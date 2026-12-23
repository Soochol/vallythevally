import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { fetchSymbolInfo } from "../../api/queries";
import { useServerCalendarStore } from "../../api/serverMode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { type MarketSession, tradingHoursForTime } from "../../lib/marketSession";
import { PULSE_MS, reducesMotion } from "../../lib/motion";
import { allWatchlistSymbols } from "../../lib/watchlist";
import { liveTradedQuoteOf } from "../../stores/quoteBook";
import { quoteBook } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { useWatchlists } from "../../stores/watchlist";
import { Popover } from "../../ui/Popover";
import {
  AUCTION_NOTE,
  AUCTION_NOTE_MS,
  CLOSE_SETTLE_MS,
  type ClosedRow,
  closeSummary,
  flashStrengthOf,
  momentOnEnter,
  OPEN_NOTE,
  OPEN_NOTE_MS,
  regularOpenCountdown,
  type SessionMoment,
} from "./moments";

const IGNORE_CLOSE = () => undefined;
const PULSE_FRAMES: Keyframe[] = [
  { boxShadow: "0 0 0 0 color-mix(in srgb, var(--accent) 55%, transparent)" },
  { boxShadow: "0 0 0 3px transparent" },
];
const HELD_RING: Keyframe[] = [{ outline: "2px solid var(--accent)" }, { outline: "2px solid var(--accent)" }];
const WARNING_SURFACE: Keyframe[] = [{ backgroundColor: "var(--warning-soft)" }, { backgroundColor: "var(--warning-soft)" }];
const SESSION_LABEL_ON_WARNING: Keyframe[] = [{ color: "var(--text-2)" }, { color: "var(--text-2)" }];

function playOnChip(chip: HTMLElement | null, frames: Keyframe[], duration: number): void {
  if (chip === null || typeof chip.animate !== "function") return;
  chip.animate(frames, { duration, easing: "ease-out" });
}

function useRootFlashStrength(session: MarketSession): void {
  const strength = flashStrengthOf(session);
  useEffect(() => {
    const root = document.documentElement;
    if (strength === "normal") delete root.dataset.flash;
    else root.dataset.flash = strength;
    return () => {
      delete root.dataset.flash;
    };
  }, [strength]);
}

function useCloseSummaryToast(): () => () => void {
  const client = useQueryClient();
  const lists = useWatchlists();
  const listsRef = useRef(lists);
  listsRef.current = lists;
  const showToast = useSelectionStore((s) => s.showToast);
  return () => {
    const timer = setTimeout(async () => {
      const quoted = [...allWatchlistSymbols(listsRef.current)].flatMap((code) => {
        const quote = liveTradedQuoteOf(quoteBook.get(code));
        return quote === undefined ? [] : [{ code, changeRate: quote.changeRate }];
      });
      const top = quoted.reduce<(typeof quoted)[number] | null>((best, row) => (row.changeRate > 0 && (best === null || row.changeRate > best.changeRate) ? row : best), null);
      const topName = top === null ? null : await client.ensureQueryData({ queryKey: ["symbol", top.code], queryFn: ({ signal }) => fetchSymbolInfo(top.code, signal), staleTime: Infinity }).then((info) => info.name, () => top.code);
      const rows: ClosedRow[] = quoted.map((row) => ({ name: row.code === top?.code && topName !== null ? topName : row.code, changeRate: row.changeRate }));
      const text = closeSummary(rows);
      if (text !== null) showToast(text);
    }, CLOSE_SETTLE_MS);
    return () => clearTimeout(timer);
  };
}

export function SessionMoments({ nowSec, session, closedToday }: { readonly nowSec: UnixSeconds; readonly session: MarketSession; readonly closedToday: boolean }) {
  const marker = useRef<HTMLSpanElement>(null);
  const previous = useRef<MarketSession | null>(null);
  const [note, setNote] = useState<{ readonly moment: SessionMoment; readonly text: string } | null>(null);
  const scheduleCloseSummary = useCloseSummaryToast();
  const scheduleRef = useRef(scheduleCloseSummary);
  scheduleRef.current = scheduleCloseSummary;
  const closedTodayRef = useRef(closedToday);
  closedTodayRef.current = closedToday;
  useRootFlashStrength(session);

  useEffect(() => {
    const before = previous.current;
    previous.current = session;
    if (before === null) return;
    const moment = closedTodayRef.current ? null : momentOnEnter(before, session);
    if (moment === null) return;
    const chip = marker.current?.parentElement ?? null;
    if (moment === "regular-close") return scheduleRef.current();
    const held = moment === "regular-open" ? OPEN_NOTE_MS : AUCTION_NOTE_MS;
    if (moment === "regular-open") playOnChip(chip, reducesMotion() ? HELD_RING : PULSE_FRAMES, reducesMotion() ? held : PULSE_MS);
    else {
      playOnChip(chip, WARNING_SURFACE, held);
      playOnChip(chip?.querySelector<HTMLElement>(".topbar-clock-session") ?? null, SESSION_LABEL_ON_WARNING, held);
    }
    setNote({ moment, text: moment === "regular-open" ? OPEN_NOTE : AUCTION_NOTE });
    const timer = setTimeout(() => setNote(null), held);
    return () => {
      clearTimeout(timer);
      setNote(null);
    };
  }, [session]);

  const tradingHours = useServerCalendarStore((state) => state.tradingHours);
  const countdown = closedToday ? null : regularOpenCountdown(nowSec, session, tradingHoursForTime(nowSec, tradingHours));
  const shown = countdown !== null ? { moment: "countdown" as const, text: `정규장까지 ${countdown}` } : note;
  return (
    <>
      <span ref={marker} hidden />
      {shown !== null && (
        <Popover
          anchorRect={() => marker.current?.parentElement?.getBoundingClientRect()}
          placement="bottom"
          dismiss={false}
          focus={false}
          blockChartKeys={false}
          restoreFocus={false}
          onClose={IGNORE_CLOSE}
          data-layer-passthrough=""
          role={shown.moment === "countdown" ? undefined : "status"}
          aria-hidden={shown.moment === "countdown" || undefined}
          data-testid="session-note"
          data-moment={shown.moment}
          className="session-note px-2 py-1 text-xs font-semibold tabular-nums"
        >
          {shown.text}
        </Popover>
      )}
    </>
  );
}
