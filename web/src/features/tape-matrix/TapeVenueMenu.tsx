import { useQueryClient } from "@tanstack/react-query";
import type { RefObject } from "react";
import type { Venue } from "../../api/generated/Venue";
import { useSymbolInfo } from "../../api/queries";
import type { WindowId } from "../../layout/kinds";
import type { TapeCell } from "../../layout/windows/tapeMatrixConfig";
import { NXT_UNAVAILABLE, VENUE_LABEL } from "../../lib/venue";
import { useVenue } from "../../stores/ui";
import { Menu, type MenuItem } from "../menu/Menu";
import { chooseTapeCellVenue, tapeSymbolName } from "./tapeGridActions";

interface Props {
  readonly windowId: WindowId;
  readonly index: number;
  readonly cell: NonNullable<TapeCell>;
  readonly anchor: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
}

export function TapeVenueMenu({ windowId, index, cell, anchor, onClose }: Props) {
  const queryClient = useQueryClient();
  const appVenue = useVenue();
  const info = useSymbolInfo(cell.symbol).data;
  const nxtTrades = info?.nxtEnabled === true;
  const choose = (venue: Venue | null) => () => chooseTapeCellVenue(windowId, index, venue);
  const items: MenuItem[] = [
    { kind: "heading", label: `${tapeSymbolName(queryClient, cell.symbol)} · ${index + 1}번 칸 거래소` },
    { kind: "radio", label: "앱 전체 따름", hint: `지금 ${VENUE_LABEL[appVenue]}`, checked: cell.venue === undefined, onSelect: choose(null) },
    { kind: "radio", label: VENUE_LABEL.combined, hint: "KRX+NXT", checked: cell.venue === "combined", onSelect: choose("combined") },
    { kind: "radio", label: VENUE_LABEL.krx, checked: cell.venue === "krx", onSelect: choose("krx") },
    { kind: "radio", label: VENUE_LABEL.nxt, hint: nxtTrades ? undefined : NXT_UNAVAILABLE, disabled: !nxtTrades, checked: cell.venue === "nxt", onSelect: choose("nxt") },
  ];
  return <Menu label="이 칸의 거래소" items={items} root={anchor} onClose={onClose} className="tm-venue-menu" />;
}
