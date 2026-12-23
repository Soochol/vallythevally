import { type MouseEvent, useId, useRef, useState } from "react";
import { Menu, type MenuItem } from "../menu/Menu";
import { Select } from "../menu/Select";
import { VENUE_LABEL, VENUES } from "../../lib/venue";
import { useUiStore, useVenue } from "../../stores/ui";
import { VenueIcon } from "./VenueIcon";

const VENUE_HINT = { combined: "KRX와 NXT를 합친 시세", krx: "한국거래소 시세 (애프터마켓 포함)", nxt: "넥스트레이드 시세 · 없는 종목은 통합" } as const;
const VENUE_SCOPE = "모든 차트와 관심종목에 적용";
const VENUE_MENU_HEADING = `거래소 · ${VENUE_SCOPE}`;
const VENUE_OPTIONS = VENUES.map((value) => ({ value, label: VENUE_LABEL[value], hint: VENUE_HINT[value], group: VENUE_MENU_HEADING }));

function RailVenuePicker() {
  const venue = useVenue();
  const setVenue = useUiStore((s) => s.setVenue);
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const root = useRef<HTMLSpanElement>(null);
  const items: MenuItem[] = VENUES.map((value) => ({
    kind: "radio",
    label: VENUE_LABEL[value],
    icon: <VenueIcon venue={value} />,
    hint: VENUE_HINT[value],
    value,
    checked: value === venue,
    onSelect: () => setVenue(value),
  }));

  return (
    <span ref={root} className="page-rail-venue-wrap">
      <button
        type="button"
        role="combobox"
        aria-label="거래소"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        data-value={venue}
        title={open ? undefined : `거래소 · ${VENUE_LABEL[venue]}`}
        data-hover-tooltip="icon"
        className="page-rail-item"
        onClick={() => setOpen((prev) => !prev)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <VenueIcon venue={venue} size={20} />
        <span className="sr-only">{VENUE_LABEL[venue]}</span>
      </button>
      {open && <Menu id={menuId} label="거래소" root={root} items={items} frame={{ title: "거래소", aside: VENUE_SCOPE }} className="venue-menu" placement="left-end" onClose={() => setOpen(false)} />}
    </span>
  );
}

export function VenuePicker({ variant }: { variant: "desktop" | "phone" | "rail" }) {
  const venue = useVenue();
  const setVenue = useUiStore((s) => s.setVenue);

  if (variant === "rail") {
    return <RailVenuePicker />;
  }

  if (variant === "desktop") {
    const openFromLabel = (e: MouseEvent<HTMLDivElement>) => {
      if (e.target === e.currentTarget || (e.target as Element).closest(".venue-picker-prefix")) e.currentTarget.querySelector<HTMLButtonElement>("[role=combobox]")?.click();
    };
    return (
      <div className="venue-picker" onClick={openFromLabel}>
        <span aria-hidden className="venue-picker-prefix">거래소</span>
        <Select label="거래소" value={venue} options={VENUE_OPTIONS} onChange={setVenue} className="venue-picker-select" />
      </div>
    );
  }
  return (
    <Select
      label="거래소"
      value={venue}
      options={VENUE_OPTIONS}
      onChange={setVenue}
      className="h-11 min-w-11 flex-none rounded-pill border border-line bg-hover px-3 text-s font-[600] text-text"
    />
  );
}

export const NXT_FALLBACK_TITLE = "NXT에서 거래되지 않는 종목이라 통합 시세로 보입니다";

export function VenueFallbackBadge() {
  return (
    <span className="pointer-events-auto inline-flex h-6 flex-none items-center rounded-s px-1.5 text-xs text-text-3" title={NXT_FALLBACK_TITLE}>
      통합
    </span>
  );
}
