import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { moveReasonQuery } from "../../session/moveReasons";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { MOVE_REASON_VERB, MOVE_REASON_WHY, moveReasonCard, type MoveReasonCard } from "./moveReasonModel";

const LEAVE_GRACE_MS = 120;
const TONE: Readonly<Record<MoveReasonCard["direction"], string>> = { up: "bg-up-soft text-up", down: "bg-down-soft text-down" };

export function MoveReasonBadge({ symbol }: { readonly symbol: SymbolCode }) {
  const { data } = useQuery(moveReasonQuery(symbol));
  const card = data ? moveReasonCard(data) : null;
  return card ? <MoveReasonChip card={card} /> : null;
}

function MoveReasonChip({ card }: { readonly card: MoveReasonCard }) {
  const button = useRef<HTMLButtonElement>(null);
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const leaveTimer = useRef<number | null>(null);
  const cancelLeave = () => {
    if (leaveTimer.current !== null) window.clearTimeout(leaveTimer.current);
    leaveTimer.current = null;
  };
  const enter = () => {
    cancelLeave();
    setHovered(true);
  };
  const leave = () => {
    cancelLeave();
    leaveTimer.current = window.setTimeout(() => setHovered(false), LEAVE_GRACE_MS);
  };
  useEffect(() => cancelLeave, []);
  const open = hovered || pinned;
  return (
    <>
      <button
        ref={button}
        type="button"
        data-testid="move-reason-badge"
        data-move-reason-badge
        aria-label={MOVE_REASON_WHY[card.direction]}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={`h-[var(--win-legend-row-h)] flex-none self-center whitespace-nowrap rounded-s px-1 text-xs leading-[var(--win-legend-row-h)] font-medium ${TONE[card.direction]}`}
        onPointerEnter={enter}
        onPointerLeave={leave}
        onClick={() => setPinned((value) => !value)}
      >
        왜<span data-move-reason-verb> {MOVE_REASON_VERB[card.direction]}</span>?
      </button>
      {open && createPortal(
        <Popover
          anchor={button}
          placement="bottom"
          focus={false}
          restoreFocus={false}
          role="dialog"
          aria-label={card.title}
          data-testid="move-reason-card"
          className="w-80"
          onPointerEnter={enter}
          onPointerLeave={leave}
          onClose={() => {
            cancelLeave();
            setPinned(false);
            setHovered(false);
          }}
        >
          <PopoverFrame head={{ title: card.title }}>
            <ul className="flex flex-col gap-3">
              {card.rows.map((row) => (
                <li key={row.key} data-testid="move-reason-row" className="flex flex-col gap-1">
                  <div className="flex items-baseline justify-between gap-2 text-xs text-text-3">
                    <span className="font-medium">{row.label}</span>
                    <span>{row.since}</span>
                  </div>
                  <p className="text-b font-medium text-text">{row.message}</p>
                  <p className="text-s text-text-2">{row.source}</p>
                  {row.peers.length > 0 && (
                    <p className="text-s text-text-2">
                      {row.peers.map((peer, index) => (
                        <span key={peer.name}>
                          {index > 0 && " · "}
                          <span className="whitespace-nowrap">
                            {peer.name} <span className={peer.up ? "text-up" : "text-down"}>{peer.change}</span>
                          </span>
                        </span>
                      ))}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </PopoverFrame>
        </Popover>,
        document.body,
      )}
    </>
  );
}
