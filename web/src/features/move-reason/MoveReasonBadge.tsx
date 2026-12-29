import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { KstDate } from "../../api/generated/KstDate";
import type { Period } from "../../api/generated/Period";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { kstDateOf } from "../../chart/barJump";
import { useViewedPastDate } from "../../stores/jumpBadge";
import { MoveReasonCardPopover } from "./MoveReasonCardPopover";
import { formatDayMove, MOVE_REASON_NAME, type MoveReasonCard, shownDayLabel } from "./moveReasonModel";
import { useReasonCardOpen } from "./reasonCardOpen";
import { useShownReasons } from "./useShownReasons";

const LEAVE_GRACE_MS = 120;
const TONE: Readonly<Record<MoveReasonCard["direction"], string>> = { up: "bg-up-soft text-up", down: "bg-down-soft text-down" };
const NO_REASON_TONE = "bg-accent-soft text-text-2";

interface Props {
  readonly cellId: WindowId;
  readonly symbol: SymbolCode;
  readonly period: Period;
  readonly onPickDate: (date: KstDate) => void;
}

export function MoveReasonBadge({ cellId, symbol, period, onPickDate }: Props) {
  const pastDate = useViewedPastDate(cellId);
  const [open, onOpen] = useReasonCardOpen(symbol);
  const shown = useShownReasons(symbol, pastDate);
  const direction = shown.kind === "found" ? shown.card.direction : null;
  const dayLabel = shownDayLabel(pastDate, kstDateOf(Math.floor(Date.now() / 1000)));
  const button = useRef<HTMLButtonElement>(null);
  const leaveTimer = useRef<number | null>(null);
  const cancelLeave = () => {
    if (leaveTimer.current !== null) window.clearTimeout(leaveTimer.current);
    leaveTimer.current = null;
  };
  const enter = () => {
    cancelLeave();
    onOpen((current) => (current === "closed" ? "hovered" : current));
  };
  const leave = () => {
    cancelLeave();
    leaveTimer.current = window.setTimeout(() => onOpen((current) => (current === "hovered" ? "closed" : current)), LEAVE_GRACE_MS);
  };
  useEffect(() => cancelLeave, []);
  return (
    <>
      <button
        ref={button}
        type="button"
        data-testid="move-reason-badge"
        data-move-reason-badge
        data-direction={direction ?? undefined}
        aria-label={direction === null ? MOVE_REASON_NAME : `${MOVE_REASON_NAME} ${formatDayMove(dayLabel, direction)}`}
        aria-haspopup="dialog"
        aria-expanded={open !== "closed"}
        className={`h-[var(--win-legend-row-h)] flex-none self-center whitespace-nowrap rounded-s px-1 text-xs leading-[var(--win-legend-row-h)] font-medium ${direction === null ? NO_REASON_TONE : TONE[direction]}`}
        onPointerEnter={enter}
        onPointerLeave={leave}
        onClick={() => {
          cancelLeave();
          onOpen((current) => (current === "pinned" ? "closed" : "pinned"));
        }}
      >
        왜<span data-move-reason-verb> 움직였지</span>?
      </button>
      {open !== "closed" && createPortal(
        <MoveReasonCardPopover
          key={symbol}
          cellId={cellId}
          symbol={symbol}
          period={period}
          pastDate={pastDate}
          open={open}
          badge={button}
          onPin={() => {
            cancelLeave();
            onOpen("pinned");
          }}
          onPickDate={onPickDate}
          onPointerEnter={enter}
          onPointerLeave={leave}
          onClose={() => {
            cancelLeave();
            onOpen("closed");
          }}
        />,
        document.body,
      )}
    </>
  );
}
