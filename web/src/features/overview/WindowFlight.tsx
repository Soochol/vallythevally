import { useEffectEvent, useLayoutEffect, useRef } from "react";
import type { WindowId, WindowKind } from "../../layout/kinds";
import type { Rect } from "../../layout/placement";
import { reducesMotion } from "../../lib/motion";
import type { ScaledBox } from "./geometry";
import { ScaledWindowPicture } from "./WindowPicture";

const FLIGHT_MS = 420;
const EASING = "cubic-bezier(0.2, 0, 0, 1)";

export interface Flight {
  readonly id: WindowId;
  readonly kind: WindowKind;
  readonly from: Rect;
}

export function WindowFlight({ flight, box, rect, frame, onLanded }: { readonly flight: Flight; readonly box: ScaledBox; readonly rect: Rect; readonly frame: HTMLElement | null; readonly onLanded: () => void }) {
  const ghost = useRef<HTMLDivElement>(null);
  const land = useEffectEvent(onLanded);
  useLayoutEffect(() => {
    const element = ghost.current;
    if (!element || reducesMotion() || typeof element.animate !== "function") {
      land();
      return;
    }
    const { from } = flight;
    const start = `translate(${from.x - box.x}px, ${from.y - box.y}px) scale(${from.w / box.w})`;
    const moving = element.animate([{ transform: start }, { transform: "none" }], { duration: FLIGHT_MS, easing: EASING });
    const revealing = frame?.animate([{ opacity: 0 }, { opacity: 0, offset: 0.85 }, { opacity: 1 }], { duration: FLIGHT_MS });
    moving.finished.then(() => land(), () => {});
    revealing?.finished.catch(() => {});
    return () => {
      moving.cancel();
      revealing?.cancel();
    };
  }, []);
  return (
    <div ref={ghost} className="ov-flight" style={{ left: box.x, top: box.y }}>
      <ScaledWindowPicture kind={flight.kind} w={rect.w} h={rect.h} k={box.k} sample />
    </div>
  );
}
