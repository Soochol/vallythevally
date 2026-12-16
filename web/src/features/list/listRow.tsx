import type { ReactNode } from "react";
import { MINUS } from "../../lib/format";

export type ChangeDirection = "up" | "down" | "flat";

export const LIST_PRICE_WIDTH = 76;
export const LIST_QUOTE_WIDTH = 112;
export const LIST_MARK_WIDTH = 30;
export const LIST_NAME_MIN = 96;
export const LIST_NAME_COMFORT = 150;
export const LIST_COLUMN_GAP = 8;
export const LIST_EDGE = 12;

export const LIST_PAIR_ROW_HEIGHT = "h-[var(--row-pair-h)]";

export const DIRECTION_TEXT: Record<ChangeDirection, string> = { up: "text-up", down: "text-down", flat: "text-text-2" };

const RATE_BADGE: Record<ChangeDirection, string> = {
  up: "text-up font-[500]",
  down: "text-down font-[500]",
  flat: "text-text-2 font-[500]",
};
const RATE_MARK: Record<ChangeDirection, string> = { up: "▲", down: "▼", flat: "" };

export const listRowFill = (active: boolean) => (active ? "bg-accent-soft" : "hover:bg-[var(--hover)]");

export function SymbolName({ name, id }: { name: string; id?: string }) {
  return <b id={id} title={name} className="block min-w-0 truncate text-row font-[500] tracking-[-0.01em] text-text-name">{name}</b>;
}

export function PriceText({ children, direction, id }: { children: ReactNode; direction?: ChangeDirection; id?: string }) {
  return <span id={id} className={`block whitespace-nowrap text-right text-row font-[500] ${direction ? DIRECTION_TEXT[direction] : "text-text-price"}`}>{children}</span>;
}

const PAIR_LINE = "flex min-w-0 items-center gap-1";

export function PairCell({ top, bottom, align = "start" }: { top: ReactNode; bottom?: ReactNode; align?: "start" | "end" }) {
  const justify = align === "end" ? "justify-end" : "";
  return (
    <span className="flex min-w-0 flex-col justify-center gap-0.5 leading-[1.25]">
      <span className={`${PAIR_LINE} ${justify}`}>{top}</span>
      {bottom !== undefined && bottom !== null && <span className={`${PAIR_LINE} ${justify} whitespace-nowrap text-row-sub text-text-2`}>{bottom}</span>}
    </span>
  );
}

export function SignedText({ direction, children: signed, id, cell }: { direction: ChangeDirection; children: string; id?: string; cell?: string }) {
  return <span id={id} data-cell={cell} data-direction={direction} className={`whitespace-nowrap font-[500] ${DIRECTION_TEXT[direction]}`}>{signed}</span>;
}

const SIGN_PREFIX = new RegExp(`^[+${MINUS}]`);

export function stripSignPrefix(signed: string): string {
  return signed.replace(SIGN_PREFIX, "");
}

export function RateBadge({ direction, children: signed, id, cell, className }: { direction: ChangeDirection; children: string; id?: string; cell?: string; className?: string }) {
  const magnitude = stripSignPrefix(signed);
  if (className) {
    return (
      <span id={id} data-cell={cell} data-direction={direction} className={className}>
        <span aria-hidden="true">{RATE_MARK[direction] ? `${RATE_MARK[direction]} ${magnitude}` : magnitude}</span>
        <span className="sr-only">{signed}</span>
      </span>
    );
  }
  return (
    <span
      id={id}
      data-cell={cell}
      data-direction={direction}
      className={`rate-badge inline-flex h-[var(--row-ctl-h)] w-full items-center justify-end gap-0.5 whitespace-nowrap rounded-s px-1 text-right text-row-sub leading-none ${RATE_BADGE[direction]}`}
    >
      <span aria-hidden="true" className="inline-flex items-center gap-0.5">
        {RATE_MARK[direction] && <span className="text-row-sub leading-none">{RATE_MARK[direction]}</span>}
        <span>{magnitude}</span>
      </span>
      <span className="sr-only">{signed}</span>
    </span>
  );
}
