import { type Dispatch, type SetStateAction, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { KstDate } from "../../api/generated/KstDate";
import type { Period } from "../../api/generated/Period";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { useViewedPastDate } from "../../stores/jumpBadge";
import { MoveReasonCardPopover } from "./MoveReasonCardPopover";
import { MOVE_REASON_VERB, MOVE_REASON_WHY, type MoveReasonCard } from "./moveReasonModel";
import type { ReasonCardOpen } from "./reasonCardOpen";
import { useShownReasons } from "./useShownReasons";

const LEAVE_GRACE_MS = 120;
const TONE: Readonly<Record<MoveReasonCard["direction"], string>> = { up: "bg-up-soft text-up", down: "bg-down-soft text-down" };

interface Props {
  readonly cellId: WindowId;
  readonly symbol: SymbolCode;
  readonly period: Period;
  readonly open: ReasonCardOpen;
  readonly onOpen: Dispatch<SetStateAction<ReasonCardOpen>>;
  readonly onPickDate: (date: KstDate) => void;
  readonly fallbackAnchor: HTMLElement | null;
}

export function MoveReasonBadge({ cellId, symbol, period, open, onOpen, onPickDate, fallbackAnchor }: Props) {
  const pastDate = useViewedPastDate(cellId);
  const card = useShownReasons(symbol, pastDate);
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
  const badgeShown = card !== null;
  useEffect(() => {
    if (!badgeShown) onOpen((current) => (current === "hovered" ? "closed" : current));
  }, [badgeShown, onOpen]);
  return (
    <>
      {card !== null && (
        <button
          ref={button}
          type="button"
          data-testid="move-reason-badge"
          data-move-reason-badge
          aria-label={MOVE_REASON_WHY[card.direction]}
          aria-haspopup="dialog"
          aria-expanded={open !== "closed"}
          className={`h-[var(--win-legend-row-h)] flex-none self-center whitespace-nowrap rounded-s px-1 text-xs leading-[var(--win-legend-row-h)] font-medium ${TONE[card.direction]}`}
          onPointerEnter={enter}
          onPointerLeave={leave}
          onClick={() => {
            cancelLeave();
            onOpen((current) => (current === "pinned" ? "closed" : "pinned"));
          }}
        >
          왜<span data-move-reason-verb> {MOVE_REASON_VERB[card.direction]}</span>?
        </button>
      )}
      {open !== "closed" && createPortal(
        <MoveReasonCardPopover
          key={symbol}
          cellId={cellId}
          symbol={symbol}
          period={period}
          pastDate={pastDate}
          open={open}
          badge={button}
          fallbackAnchor={fallbackAnchor}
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
