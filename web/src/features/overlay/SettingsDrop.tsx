import { type HTMLAttributes, type KeyboardEvent, type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { endSettingPeek } from "../../stores/settingsPeek";
import { Popover, useLayerEscape } from "../../ui/Popover";
import { belowTopbar, OVERLAY_GAP, type Placement, type Rect } from "../../ui/position";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { PopoverFrame } from "./PopoverFrame";

const DROP_WIDTH_PX = 444;
const WINDOW_SELECTOR = ".window-frame, .dock-group";

export function hasRoomBeside(rect: Pick<Rect, "left" | "right">, width = DROP_WIDTH_PX): boolean {
  const needed = width + OVERLAY_GAP * 2;
  return innerWidth - rect.right >= needed || rect.left >= needed;
}

function besideWindow(opener: HTMLElement | null): { readonly placement: Placement; readonly anchorRect: () => Rect | undefined } {
  const host = opener?.closest(WINDOW_SELECTOR) ?? null;
  const openerRect = () => opener?.getBoundingClientRect();
  if (host === null || !hasRoomBeside(host.getBoundingClientRect())) return { placement: "bottom-end", anchorRect: openerRect };
  return {
    placement: "right",
    anchorRect: () => {
      const beside = openerRect();
      const { left, right } = host.getBoundingClientRect();
      return beside && { left, right, top: beside.top, bottom: beside.bottom };
    },
  };
}

export function EndPeekOnClose() {
  useEffect(() => endSettingPeek, []);
  return null;
}

export function besideWindowPoint(opener: Element, box: { readonly width: number; readonly height: number }): { readonly left: number; readonly top: number } {
  const host = opener.closest(WINDOW_SELECTOR) ?? opener;
  const { left, right, top } = host.getBoundingClientRect();
  const needed = box.width + OVERLAY_GAP * 2;
  const x = innerWidth - right >= needed ? right + OVERLAY_GAP : left >= needed ? left - box.width - OVERLAY_GAP : right - box.width - OVERLAY_GAP;
  const y = hasRoomBeside({ left, right }, box.width) ? top : opener.getBoundingClientRect().bottom;
  return {
    left: Math.max(OVERLAY_GAP, x),
    top: Math.max(belowTopbar(), Math.min(y + OVERLAY_GAP, innerHeight - box.height - OVERLAY_GAP)),
  };
}

interface SettingsDropProps {
  readonly anchor: RefObject<HTMLElement | null>;
  readonly label: string;
  readonly testId?: string;
  readonly size?: "narrow" | "small" | "wide";
  readonly focus?: boolean;
  readonly footer?: ReactNode;
  readonly releasesClick?: (target: Node) => boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

export function SettingsDrop({ anchor, label, testId, size, focus, footer, releasesClick, onClose, children }: SettingsDropProps) {
  const [{ placement, anchorRect }] = useState(() => besideWindow(anchor.current));
  return (
    <Popover
      solid
      data-drop=""
      data-size={size}
      anchor={anchor}
      anchorRect={anchorRect}
      placement={placement}
      minTop={belowTopbar}
      focus={focus}
      releasesClick={releasesClick ?? ((target) => anchor.current?.contains(target) === true)}
      onClose={onClose}
      role="dialog"
      aria-label={label}
      data-testid={testId}
    >
      <EndPeekOnClose />
      <PopoverFrame footer={footer}>{children}</PopoverFrame>
    </Popover>
  );
}

export function DropDivider() {
  return <hr className="drop-divider" />;
}

interface DropRowProps extends Omit<HTMLAttributes<HTMLDivElement>, "children" | "role" | "aria-label"> {
  readonly label: string;
  readonly name?: string;
  readonly note?: ReactNode;
  readonly ref?: RefObject<HTMLDivElement | null>;
  readonly children: ReactNode;
}

export function DropRow({ label, name, note, children, ...rest }: DropRowProps) {
  return (
    <div {...rest} role={name === undefined ? undefined : "group"} aria-label={name} className="drop-row">
      <span className="drop-row-label" aria-hidden="true">{label}</span>
      <div className="drop-row-body">
        {children}
        {note}
      </div>
    </div>
  );
}

export function DropPills({ children }: { readonly children: ReactNode }) {
  return <div className="drop-pills">{children}</div>;
}

export interface DropCustomValue {
  readonly label: string;
  readonly shown: string | null;
  readonly initial: string;
  readonly invalidHint: string;
  readonly editing?: boolean;
  readonly onCommit: (text: string) => boolean;
  readonly onStep?: (text: string, direction: 1 | -1) => string;
}

interface DropChoiceProps<T extends string> {
  readonly label: string;
  readonly options: readonly SegmentedOption<T>[];
  readonly value: T | null;
  readonly custom?: DropCustomValue;
  readonly onPeek?: (value: T | null) => void;
  readonly onChange: (value: T) => void;
}

const SEGMENT_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "Enter"]);

function keepSegmentKeys(event: KeyboardEvent) {
  if (SEGMENT_KEYS.has(event.key)) event.stopPropagation();
}

function CustomValue({ custom }: { readonly custom: DropCustomValue }) {
  const [draft, setDraft] = useState<string | null>(custom.editing ? custom.initial : null);
  const [invalid, setInvalid] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const selects = useRef(false);
  const returnsFocus = useRef(false);
  const editing = draft !== null;

  useLayoutEffect(() => {
    if (!editing) {
      if (returnsFocus.current) opener.current?.focus();
      returnsFocus.current = false;
      return;
    }
    input.current?.focus();
    input.current?.select();
  }, [editing]);
  useLayoutEffect(() => {
    if (selects.current) input.current?.select();
    selects.current = false;
  });

  const close = (withFocus: boolean) => {
    returnsFocus.current = withFocus;
    setInvalid(false);
    setDraft(null);
  };
  useLayerEscape(editing, () => close(true));

  if (draft === null) {
    return (
      <button ref={opener} type="button" className="ui-seg-item" aria-label={custom.shown === null ? undefined : `직접 ${custom.shown}`} aria-pressed={custom.shown !== null} onKeyDown={keepSegmentKeys} onClick={() => setDraft(custom.initial)}>
        {custom.shown ?? "직접"}
      </button>
    );
  }
  return (
    <>
      <input
        ref={input}
        type="text"
        className="drop-choice-input"
        aria-label={custom.label}
        aria-invalid={invalid ? "true" : undefined}
        value={draft}
        onChange={(event) => {
          setInvalid(false);
          setDraft(event.currentTarget.value);
        }}
        onKeyDown={(event) => {
          keepSegmentKeys(event);
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") {
            event.preventDefault();
            if (custom.onCommit(draft)) close(true);
            else setInvalid(true);
          } else if (custom.onStep && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
            event.preventDefault();
            selects.current = true;
            setInvalid(false);
            setDraft(custom.onStep(draft, event.key === "ArrowUp" ? 1 : -1));
          }
        }}
        onBlur={() => {
          if (draft !== custom.initial) custom.onCommit(draft);
          close(false);
        }}
      />
      {invalid && <p role="alert" className="drop-note drop-choice-hint">{custom.invalidHint}</p>}
    </>
  );
}

function useSlidingPlate() {
  const choice = useRef<HTMLDivElement>(null);
  const plate = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const box = choice.current;
    const slide = plate.current;
    if (!box || !slide) return;
    const place = () => {
      const chosen = box.querySelector<HTMLElement>(".drop-choice-input") ?? box.querySelector<HTMLElement>(".ui-seg-item[aria-pressed=true]");
      slide.hidden = chosen === null;
      if (chosen === null) return;
      const left = chosen.offsetLeft;
      const right = box.clientWidth - left - chosen.offsetWidth;
      const previousLeft = Number.parseFloat(slide.style.left);
      if (Number.isFinite(previousLeft) && previousLeft !== left) slide.dataset.toward = left > previousLeft ? "right" : "left";
      slide.style.left = `${left}px`;
      slide.style.right = `${right}px`;
    };
    place();
    const resized = new ResizeObserver(place);
    resized.observe(box);
    const changed = new MutationObserver(place);
    changed.observe(box, { childList: true, subtree: true, characterData: true, attributeFilter: ["aria-pressed"] });
    return () => {
      resized.disconnect();
      changed.disconnect();
    };
  }, []);
  return { choice, plate };
}

export function DropChoice<T extends string>({ label, options, value, custom, onPeek, onChange }: DropChoiceProps<T>) {
  const { choice, plate } = useSlidingPlate();
  return (
    <div ref={choice} className="drop-choice">
      <span ref={plate} className="drop-plate" aria-hidden="true" />
      <Segmented mode="pressed" variant="plain" label={label} options={options} value={value} onPeek={onPeek} onChange={onChange} trailing={custom && <CustomValue custom={custom} />} />
    </div>
  );
}

export function DropBud({ name, trigger, children }: { readonly name: string; readonly trigger: ReactNode; readonly children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const parentOf = () => opener.current?.closest<HTMLElement>(".ui-popover") ?? null;
  const anchorRect = (): Rect | undefined => {
    const row = opener.current?.getBoundingClientRect();
    const parent = (parentOf() ?? opener.current)?.getBoundingClientRect();
    return row && parent && { left: parent.left, right: parent.right, top: row.top, bottom: row.bottom };
  };
  return (
    <>
      <button ref={opener} type="button" className="drop-bud-open" aria-label={name} aria-haspopup="dialog" aria-expanded={open} title={name} onClick={() => setOpen((shown) => !shown)}>
        {trigger}
      </button>
      {open && (
        <Popover
          solid
          data-drop=""
          data-bud=""
          anchor={opener}
          anchorRect={anchorRect}
          placement="right"
          minTop={belowTopbar}
          releasesClick={(target) => parentOf()?.contains(target) === true}
          role="dialog"
          aria-label={name}
          onClose={() => setOpen(false)}
        >
          <EndPeekOnClose />
          <PopoverFrame>{children}</PopoverFrame>
        </Popover>
      )}
    </>
  );
}
