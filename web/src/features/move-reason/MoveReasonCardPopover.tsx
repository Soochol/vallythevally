import { useQueryClient } from "@tanstack/react-query";
import { type PointerEvent, type RefObject, useEffect, useRef, useState } from "react";
import type { KstDate } from "../../api/generated/KstDate";
import type { MoveReasonHistoryDay } from "../../api/generated/MoveReasonHistoryDay";
import type { Period } from "../../api/generated/Period";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { kstDateOf } from "../../chart/barJump";
import { isPastViewPeriod } from "../../chart/jumpBadge";
import type { WindowId } from "../../layout/kinds";
import { moveReasonDayQuery } from "../../session/moveReasons";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { StockPageLink } from "../page-rail/StockPageLink";
import { formatDayMove, MOVE_REASON_NAME, shownDayLabel, type ShownReasons } from "./moveReasonModel";
import { MoveReasonHistoryList } from "./MoveReasonHistoryList";
import { MoveReasonRows } from "./MoveReasonRows";
import type { ReasonCardOpen } from "./reasonCardOpen";
import { useShownReasons } from "./useShownReasons";
import "./moveReason.css";

const EMPTY_DAY: Readonly<Record<Exclude<ShownReasons["kind"], "found">, string>> = { none: "없음", waiting: "받는 중", failed: "받지 못함" };

interface Props {
  readonly cellId: WindowId;
  readonly symbol: SymbolCode;
  readonly period: Period;
  readonly pastDate: KstDate | null;
  readonly open: ReasonCardOpen;
  readonly badge: RefObject<HTMLButtonElement | null>;
  onPin(): void;
  onPickDate(date: KstDate): void;
  onPointerEnter(): void;
  onPointerLeave(): void;
  onClose(): void;
}

const keepInCard = (event: PointerEvent) => event.stopPropagation();

export function MoveReasonCardPopover({ cellId, symbol, period, pastDate, open, badge, onPin, onPickDate, onPointerEnter, onPointerLeave, onClose }: Props) {
  const queryClient = useQueryClient();
  const [pinnedOnMount] = useState(open === "pinned");
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (pinnedOnMount) panel.current?.focus({ preventScroll: true });
  }, [pinnedOnMount]);
  const [pickedWithoutPastView, setPickedWithoutPastView] = useState<KstDate | null>(null);
  const shownDate = pastDate ?? (isPastViewPeriod(period) ? null : pickedWithoutPastView);
  const shown = useShownReasons(symbol, shownDate);
  const today = kstDateOf(Math.floor(Date.now() / 1000));
  const dayLabel = shownDayLabel(shownDate, today);
  const jumpChipSelector = `[data-jump-chip="${CSS.escape(cellId)}"]`;
  const anchorBelowJumpChip = () => {
    const anchor = badge.current?.getBoundingClientRect();
    if (!anchor) return undefined;
    const chip = document.querySelector(jumpChipSelector)?.getBoundingClientRect();
    return { left: anchor.left, right: anchor.right, top: anchor.top, bottom: Math.max(anchor.bottom, chip?.bottom ?? 0) };
  };

  const pick = (day: MoveReasonHistoryDay) => {
    queryClient.setQueryData(moveReasonDayQuery(symbol, day.date).queryKey, day);
    setPickedWithoutPastView(day.date);
    onPin();
    onPickDate(day.date);
  };

  return (
    <Popover
      panelRef={panel}
      anchor={badge}
      anchorRect={anchorBelowJumpChip}
      follow
      focusTarget={badge}
      isInside={(target) => badge.current?.contains(target) === true || (target instanceof Element && target.closest(jumpChipSelector) !== null)}
      placement="bottom"
      focus={false}
      restoreFocus={pinnedOnMount}
      role="dialog"
      aria-label={MOVE_REASON_NAME}
      data-testid="move-reason-card"
      className="w-80"
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onPointerDown={keepInCard}
      onPointerMove={keepInCard}
      onPointerUp={keepInCard}
      onPointerCancel={keepInCard}
      onClose={onClose}
    >
      <PopoverFrame
        className="move-reason-frame"
        footer={<StockPageLink code={symbol} className="win-text-btn" onOpen={onClose} />}
        head={{
          title: MOVE_REASON_NAME,
          aside: shown.kind === "found" ? <span className={shown.card.direction === "up" ? "text-up" : "text-down"}>{formatDayMove(dayLabel, shown.card.direction)}</span> : undefined,
        }}
      >
        {shown.kind === "found" ? (
          <MoveReasonRows rows={shown.card.rows} />
        ) : (
          <div className="move-reason-shown flex justify-between gap-2 text-s" data-testid="move-reason-empty-day">
            <span className="font-medium text-text-2">{dayLabel}</span>
            <span className="text-text-3">{EMPTY_DAY[shown.kind]}</span>
          </div>
        )}
        <MoveReasonHistoryList symbol={symbol} today={today} shownDate={shownDate} hasReasons={shown.kind === "found"} onPick={pick} />
      </PopoverFrame>
    </Popover>
  );
}
