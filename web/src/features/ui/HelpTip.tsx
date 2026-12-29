import { useEffect, useId, useRef, useState } from "react";
import { InfoIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { OVERLAY_GAP, type Placement, type Rect } from "../../ui/position";
import { TipNote } from "../overlay/TipContent";
import "./help-tip.css";

const HOVER_DELAY_MS = 200;
const BUBBLE_MAX_W = 300;

export interface HelpText {
  readonly lead: string;
  readonly terms?: readonly (readonly [term: string, meaning: string])[];
  readonly note?: string;
}

type Opened = "hover" | "focus" | "pinned";

interface Spot {
  readonly placement: Placement;
  readonly anchorRect: () => Rect;
}

function spotFor(button: HTMLElement): Spot {
  const row = button.closest("[data-help-row]") ?? button;
  const beside = row.getBoundingClientRect().right + OVERLAY_GAP + BUBBLE_MAX_W + OVERLAY_GAP <= window.innerWidth;
  if (!beside) return { placement: "bottom", anchorRect: () => button.getBoundingClientRect() };
  return {
    placement: "right",
    anchorRect: () => {
      const { left, top, bottom } = button.getBoundingClientRect();
      return { left, right: row.getBoundingClientRect().right, top: top - OVERLAY_GAP, bottom };
    },
  };
}

export function HelpTip({ name, help }: { readonly name: string; readonly help: HelpText }) {
  const [opened, setOpened] = useState<Opened | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const id = useId();
  const open = opened !== null;
  const close = () => {
    clearTimeout(hoverTimer.current);
    setOpened(null);
  };
  useEffect(() => () => clearTimeout(hoverTimer.current), []);
  useEffect(() => {
    const node = button.current;
    if (!open || !node) return;
    const at = node.getBoundingClientRect();
    const closeWhenMoved = () => {
      const now = node.getBoundingClientRect();
      if (now.top !== at.top || now.left !== at.left) setOpened(null);
    };
    window.addEventListener("scroll", closeWhenMoved, true);
    return () => window.removeEventListener("scroll", closeWhenMoved, true);
  }, [open]);
  const spot = open && button.current ? spotFor(button.current) : null;
  return (
    <>
      <button
        ref={button}
        type="button"
        className="ui-help"
        aria-label={`${name} 설명`}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        onPointerEnter={(event) => {
          if (event.pointerType === "touch") return;
          clearTimeout(hoverTimer.current);
          hoverTimer.current = setTimeout(() => setOpened((now) => now ?? "hover"), HOVER_DELAY_MS);
        }}
        onPointerLeave={() => {
          clearTimeout(hoverTimer.current);
          setOpened((now) => (now === "hover" ? null : now));
        }}
        onFocus={(event) => {
          if (event.currentTarget.matches(":focus-visible")) setOpened((now) => now ?? "focus");
        }}
        onBlur={close}
        onClick={() => {
          clearTimeout(hoverTimer.current);
          setOpened((now) => (now === "pinned" ? null : "pinned"));
        }}
      >
        <InfoIcon />
      </button>
      {spot && (
        <Popover
          id={id}
          role="tooltip"
          className="tip-drop ui-help-bubble"
          anchor={button}
          anchorRect={spot.anchorRect}
          placement={spot.placement}
          focus={false}
          restoreFocus={false}
          blockChartKeys={false}
          consumeOutside={false}
          onClose={close}
        >
          <div className="tip-body" data-lines="many">
          <p>{help.lead}</p>
          {help.terms && (
            <dl>
              {help.terms.map(([term, meaning]) => (
                <div key={term}>
                  <dt>{term}</dt>
                  <dd>{meaning}</dd>
                </div>
              ))}
            </dl>
          )}
          {help.note && <TipNote>{help.note}</TipNote>}
          </div>
        </Popover>
      )}
    </>
  );
}
