import { type KeyboardEvent, type MouseEvent, type RefObject, useId, useRef, useState } from "react";
import { Select } from "../menu/Select";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { useSlidingPlate } from "../overlay/slidingPlate";
import { REPLAY_VENUE_TITLE, VENUE_LABEL, VENUES } from "../../lib/venue";
import { useUiStore, useVenue } from "../../stores/ui";
import { Popover } from "../../ui/Popover";
import { menuIndex } from "../../ui/position";
import "./railVenue.css";

const VENUE_OPTIONS = VENUES.map((value) => ({ value, label: VENUE_LABEL[value], group: "거래소" }));

const chosenVenue = (pill: HTMLElement) => pill.querySelector<HTMLElement>("[aria-checked=true]");

function VenuePill({ id, anchor, onClose }: { id: string; anchor: RefObject<HTMLButtonElement | null>; onClose(): void }) {
  const venue = useVenue();
  const setVenue = useUiStore((s) => s.setVenue);
  const { box, plate } = useSlidingPlate<HTMLDivElement>("x", chosenVenue);

  const picked = useRef(false);
  const closeWhenPlateArrives = () => requestAnimationFrame(() => {
    if (plate.current === null) return;
    const slides = plate.current.getAnimations();
    if (slides.length === 0) onClose();
    else void Promise.allSettled(slides.map((slide) => slide.finished)).then(closeWhenPlateArrives);
  });

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Tab") {
      onClose();
      return;
    }
    const step = { ArrowRight: "ArrowDown", ArrowLeft: "ArrowUp" }[e.key] ?? e.key;
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(step)) return;
    e.preventDefault();
    const choices = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("[role=menuitemradio]")];
    choices[menuIndex(VENUES, choices.findIndex((choice) => choice === document.activeElement), step)]?.focus();
  };

  return (
    <Popover solid data-drop="" id={id} anchor={anchor} placement="left-center" role="menu" aria-label="거래소" aria-orientation="horizontal" className="venue-pill" releasesClick={() => picked.current} onClose={onClose} onKeyDown={onKeyDown}>
      <PopoverFrame>
        <div ref={box} role="none" className="venue-pill-row">
          <span ref={plate} className="drop-plate" aria-hidden="true" />
          {VENUES.map((value) => (
            <button key={value} type="button" role="menuitemradio" aria-checked={value === venue} data-option-value={value} className="venue-pill-item" onClick={() => {
              picked.current = true;
              setVenue(value);
              closeWhenPlateArrives();
            }}>
              {VENUE_LABEL[value]}
            </button>
          ))}
        </div>
      </PopoverFrame>
    </Popover>
  );
}

function RailVenuePicker() {
  const venue = useVenue();
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const trigger = useRef<HTMLButtonElement>(null);

  return (
    <span className="page-rail-venue-wrap">
      <button
        ref={trigger}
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
          if (["ArrowDown", "ArrowUp", "ArrowLeft"].includes(e.key)) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span className="rail-venue-name">{VENUE_LABEL[venue]}</span>
      </button>
      {open && <VenuePill id={menuId} anchor={trigger} onClose={() => setOpen(false)} />}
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

export function VenueFallbackBadge({ replaying = false }: { readonly replaying?: boolean }) {
  return (
    <span className="pointer-events-auto inline-flex h-6 flex-none items-center rounded-s px-1.5 text-xs text-text-3" title={replaying ? REPLAY_VENUE_TITLE : NXT_FALLBACK_TITLE}>
      통합
    </span>
  );
}
