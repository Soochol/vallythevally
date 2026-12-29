import { type SyntheticEvent, useLayoutEffect, useRef, useState } from "react";
import { type WindowState, useWindowName } from "../../stores/layout";
import { CloseIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { closeWindow } from "./manage";
import { useCloseAvailability } from "./windowHead";
import "./closeTab.css";

type ClosePhase = "idle" | "asking" | "leaving";

const SPLASH_DROPS = [0, 1, 2, 3, 4, 5, 6] as const;

const keepInside = (event: SyntheticEvent) => event.stopPropagation();

const settled = (nodes: readonly (Element | null)[]) =>
  Promise.allSettled(nodes.flatMap((node) => node?.getAnimations?.({ subtree: true }) ?? []).map((animation) => animation.finished));

export function CloseTab({ window, selected, onClosed }: { window: WindowState; selected: boolean; onClosed(): void }) {
  const name = useWindowName(window);
  const closing = useCloseAvailability(window);
  const [phase, setPhase] = useState<ClosePhase>("idle");
  const trigger = useRef<HTMLButtonElement>(null);
  const drop = useRef<HTMLDivElement>(null);
  const finish = useRef(() => {});
  finish.current = () => {
    if (closeWindow(window.id, name)) onClosed();
    else setPhase("idle");
  };

  useLayoutEffect(() => {
    if (phase !== "leaving") return;
    const tab = trigger.current?.closest<HTMLElement>(".dock-tab-group") ?? null;
    tab?.style.setProperty("--leaving-w", `${tab.offsetWidth}px`);
    tab?.setAttribute("data-leaving", "");
    let current = true;
    void settled([tab, drop.current]).then(() => { if (current) finish.current(); });
    return () => {
      current = false;
      tab?.removeAttribute("data-leaving");
      tab?.style.removeProperty("--leaving-w");
    };
  }, [phase]);

  return (
    <>
      <button ref={trigger} type="button" className="dock-tab-close" data-icon-tooltips="" aria-label={`${name} 닫기`} title={closing.reason ?? "닫기"} disabled={!closing.canClose} tabIndex={selected ? 0 : -1}
        aria-haspopup="dialog" aria-expanded={phase !== "idle"} onDoubleClick={keepInside}
        onMouseDown={(event) => { if (phase !== "idle") event.preventDefault(); }}
        onClick={(event) => {
          if (event.detail > 1) return;
          setPhase((now) => (now === "idle" ? "asking" : now === "asking" ? "idle" : now));
        }}>
        <CloseIcon size={12} />
      </button>
      {phase !== "idle" && (
        <Popover panelRef={drop} anchor={trigger} placement="bottom-center" role="dialog" aria-label={`${name} 닫기 확인`} data-drop="" data-leaving={phase === "leaving" ? "" : undefined} className="tab-close-drop"
          onClose={() => setPhase((now) => (now === "asking" ? "idle" : now))}
          onPointerDown={keepInside} onClick={keepInside} onDoubleClick={keepInside} onContextMenu={keepInside}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.repeat) event.preventDefault();
          }}>
          <PopoverFrame>
            <button type="button" className="tab-close-go" disabled={!closing.canClose} onClick={() => setPhase("leaving")}>{name} 닫기</button>
            {phase === "leaving" && <span className="tab-close-splash" aria-hidden="true">{SPLASH_DROPS.map((drop) => <i key={drop} />)}</span>}
          </PopoverFrame>
        </Popover>
      )}
    </>
  );
}
