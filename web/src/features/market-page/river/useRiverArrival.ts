import { type RefObject, useLayoutEffect } from "react";
import { reducesMotion, scrollBehavior } from "../../../lib/motion";
import { findScrollRoot } from "../useInView";
import { leadRestAfter, riverArrivalAt } from "./riverArrival";

const REST_MS = 140;
const TOUCHABLE_DETAIL = 0.4;

export type LeadRef = RefObject<HTMLElement | null>;

export function useRiverArrival(flowRef: RefObject<HTMLElement | null>, leadRef: LeadRef | undefined): void {
  useLayoutEffect(() => {
    const flow = flowRef.current;
    const slot = flow?.parentElement;
    const lead = leadRef?.current;
    const page = lead?.parentElement;
    if (!flow || !slot || !lead || !page) return;
    const root = findScrollRoot(lead);
    if (root === null) return;

    const settle = () => {
      flow.style.transform = "";
      page.removeAttribute("data-arriving");
      page.style.removeProperty("--home-veil");
      page.style.removeProperty("--home-detail");
    };
    const place = () => {
      const stageBox = root.getBoundingClientRect();
      const slotBox = slot.getBoundingClientRect();
      const arrival = riverArrivalAt(
        {
          scrolled: root.scrollTop,
          distance: lead.offsetHeight,
          stage: { width: root.clientWidth, height: root.clientHeight },
          slot: { x: slotBox.left - stageBox.left, y: slotBox.top - stageBox.top, width: slotBox.width, height: slotBox.height },
        },
        reducesMotion(),
      );
      if (arrival === null) {
        settle();
        return;
      }
      flow.style.transform = `translate(${arrival.x}px, ${arrival.y}px) scale(${arrival.scaleX}, ${arrival.scaleY})`;
      page.setAttribute("data-arriving", arrival.detail >= TOUCHABLE_DETAIL ? "near" : "far");
      page.style.setProperty("--home-veil", String(arrival.veil));
      page.style.setProperty("--home-detail", String(arrival.detail));
    };

    let restedAt = root.scrollTop;
    let handScrolled = false;
    let restTimer: ReturnType<typeof setTimeout> | undefined;
    const rest = () => {
      const from = restedAt;
      restedAt = root.scrollTop;
      const distance = lead.offsetHeight;
      const slotY = slot.getBoundingClientRect().top - root.getBoundingClientRect().top;
      const target = leadRestAfter({ from, to: restedAt, distance, headroom: slotY + restedAt - distance });
      if (handScrolled && target !== null) root.scrollTo({ top: target, behavior: scrollBehavior() });
    };

    const keepMoving = () => clearTimeout(restTimer);
    const onHandScroll = () => {
      handScrolled = true;
      keepMoving();
    };
    const onPress = () => {
      handScrolled = false;
      keepMoving();
    };
    const onScroll = () => {
      keepMoving();
      place();
    };
    const onScrollEnd = () => {
      keepMoving();
      restTimer = setTimeout(rest, REST_MS);
    };

    place();
    root.addEventListener("scroll", onScroll, { passive: true });
    root.addEventListener("wheel", onHandScroll, { passive: true });
    root.addEventListener("touchmove", onHandScroll, { passive: true });
    root.addEventListener("pointerdown", onPress);
    root.addEventListener("keydown", onPress);
    root.addEventListener("scrollend", onScrollEnd);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    for (const element of [root, lead, slot]) observer?.observe(element);
    return () => {
      keepMoving();
      root.removeEventListener("scroll", onScroll);
      root.removeEventListener("wheel", onHandScroll);
      root.removeEventListener("touchmove", onHandScroll);
      root.removeEventListener("pointerdown", onPress);
      root.removeEventListener("keydown", onPress);
      root.removeEventListener("scrollend", onScrollEnd);
      observer?.disconnect();
      settle();
    };
  }, [flowRef, leadRef]);
}
