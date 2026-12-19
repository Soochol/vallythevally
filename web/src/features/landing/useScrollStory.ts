import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { progressOf, slideOpacity, STEP_COUNT, stepOf, VISIBLE_OPACITY_THRESHOLD } from "./scrollProgress";

export interface ScrollStoryState {
  readonly step: number;
  readonly progressRef: RefObject<number>;
}

export function useScrollStory(
  container: RefObject<HTMLElement | null>,
  story: RefObject<HTMLElement | null>,
  enabled: boolean,
): ScrollStoryState {
  const [step, setStep] = useState(1);
  const progressRef = useRef(0);

  useLayoutEffect(() => {
    const scroller = container.current;
    const section = story.current;
    const pin = section?.parentElement;
    if (!enabled || !scroller || !section || !pin) return;
    const slides = Array.from(section.querySelectorAll<HTMLElement>(".landing-slide"));
    const annotationGroups = Array.from(section.querySelectorAll<HTMLElement>(".landing-annotations-group"));
    const stepCount = slides.length || STEP_COUNT;
    let frame = 0;
    const apply = () => {
      frame = 0;
      const progress = progressOf(scroller.scrollTop, pin.offsetTop, pin.offsetHeight, scroller.clientHeight);
      progressRef.current = progress;
      const nextStep = stepOf(progress, stepCount);
      scroller.style.setProperty("--p", progress.toFixed(4));
      section.dataset.step = String(nextStep);
      setStep((prev) => (prev === nextStep ? prev : nextStep));
      slides.forEach((slide, index) => {
        const opacity = slideOpacity(progress, index, stepCount);
        slide.style.setProperty("--slide-opacity", opacity.toFixed(3));
        slide.toggleAttribute("data-on", opacity > VISIBLE_OPACITY_THRESHOLD);
        const group = annotationGroups[index];
        if (group) group.style.setProperty("--notes-opacity", (opacity * opacity).toFixed(3));
      });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(apply); };
    scroller.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    apply();
    return () => {
      scroller.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      if (frame) cancelAnimationFrame(frame);
      progressRef.current = 0;
      scroller.style.removeProperty("--p");
      slides.forEach((slide) => {
        slide.style.removeProperty("--slide-opacity");
        slide.removeAttribute("data-on");
      });
      annotationGroups.forEach((group) => {
        group.style.removeProperty("--notes-opacity");
      });
    };
  }, [container, story, enabled]);

  return { step, progressRef };
}
