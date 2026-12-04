import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { readCoachState } from "../../persist/uiState";
import { usePublicMode } from "../../public-mode/serverMode";
import { useAccountStore } from "../../stores/account";
import { useLayoutStore } from "../../stores/layout";
import { usePersistStore } from "../../stores/persist";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { useLayoutMenuPresentation } from "../layouts/presentation";
import type { PageId } from "../page-rail/pages";
import { useWizardStore, wizardVisible } from "../setup-wizard/wizardOpen";
import { measureCoachAnchor, placeCoachCard, type AnchorBox, type CardPlacement, type ViewportSize } from "./anchor";
import { useCoachStore } from "./coachStore";
import { COACH_STEPS, currentCoachStep } from "./tour";

const FALLBACK_CARD_SIZE = { w: 340, h: 196 };

function viewportSize(): ViewportSize {
  return { w: window.innerWidth, h: window.innerHeight };
}

export function CoachTourHost({ page }: { readonly page: PageId }) {
  const publicMode = usePublicMode();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const persistReady = usePersistStore((s) => s.phase.kind === "ready");
  const coachStatus = useUiStore((s) => readCoachState(s.extra));
  const dialogOpen = useSelectionStore((s) => s.dialog !== null);
  const account = useAccountStore((s) => s.status);
  const wizardOpen = useWizardStore((s) => s.open);
  const state = useCoachStore((s) => s.state);
  const replayPending = useCoachStore((s) => s.replayPending);

  const blocked = dialogOpen || wizardVisible(account, wizardOpen);

  useEffect(() => {
    if (!replayPending) return;
    if (!desktop) {
      useCoachStore.getState().cancelPendingReplay();
      return;
    }
    if (page !== "workspace" || blocked) return;
    useCoachStore.getState().startReplay();
  }, [replayPending, desktop, page, blocked]);

  useEffect(() => {
    if (state.kind !== "idle" || replayPending) return;
    if (!publicMode || !desktop || page !== "workspace" || !persistReady || blocked) return;
    if (coachStatus !== "pending") return;
    useCoachStore.getState().startAuto();
  }, [state.kind, replayPending, publicMode, desktop, page, persistReady, blocked, coachStatus]);

  useEffect(() => {
    if (state.kind === "active" && (!desktop || page !== "workspace")) {
      useCoachStore.getState().dispatch({ type: "dismiss_silent" });
    }
  }, [state.kind, desktop, page]);

  if (state.kind !== "active" || !desktop || page !== "workspace") return null;
  return <CoachTour />;
}

export function CoachTour() {
  const state = useCoachStore((s) => s.state);
  const dispatch = useCoachStore((s) => s.dispatch);
  const layoutId = useLayoutStore((s) => s.layout.id);
  const layoutRevision = useLayoutStore((s) => s.revision);
  const layoutMenuOpen = useLayoutMenuPresentation((s) => s.surface.kind === "menu");

  const cardRef = useRef<HTMLDivElement>(null);
  const nextButtonRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const observedElementsRef = useRef<readonly HTMLElement[]>([]);
  const frameRef = useRef<number | null>(null);
  const ids = useId();

  const step = currentCoachStep(state);
  const activeIndex = state.kind === "active" ? state.index : 0;
  const menuOpen = state.kind === "active" && state.menuOpen;

  const [hole, setHole] = useState<AnchorBox | null>(null);
  const [placement, setPlacement] = useState<CardPlacement>(() =>
    placeCoachCard(null, FALLBACK_CARD_SIZE, viewportSize()),
  );

  const measure = useCallback(() => {
    if (!step) return;
    const viewport = viewportSize();
    const { box, elements } = measureCoachAnchor(step.id, menuOpen, viewport);
    observedElementsRef.current = elements;
    setHole(box);
    const rect = cardRef.current?.getBoundingClientRect();
    const cardSize = rect && rect.width > 0 && rect.height > 0
      ? { w: rect.width, h: rect.height }
      : FALLBACK_CARD_SIZE;
    setPlacement(placeCoachCard(box, cardSize, viewport));
  }, [step, menuOpen]);

  const scheduleMeasure = useCallback(() => {
    if (frameRef.current !== null) return;
    frameRef.current = window.requestAnimationFrame(() => {
      frameRef.current = null;
      measure();
    });
  }, [measure]);

  useEffect(() => {
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    nextButtonRef.current?.focus({ preventScroll: true });
    return () => {
      const prior = previousFocusRef.current;
      if (useSelectionStore.getState().dialog === null && prior?.isConnected) {
        prior.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    if (!step || step.action !== "layout-menu") return;
    dispatch({ type: "set_menu_open", open: layoutMenuOpen });
  }, [step, layoutMenuOpen, dispatch]);

  useLayoutEffect(() => {
    measure();
    const raf = window.requestAnimationFrame(measure);
    return () => window.cancelAnimationFrame(raf);
  }, [measure, layoutId, layoutRevision]);

  useEffect(() => {
    window.addEventListener("resize", scheduleMeasure);
    window.addEventListener("scroll", scheduleMeasure, true);
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(scheduleMeasure) : null;
    for (const element of observedElementsRef.current) observer?.observe(element);
    if (cardRef.current) observer?.observe(cardRef.current);
    return () => {
      window.removeEventListener("resize", scheduleMeasure);
      window.removeEventListener("scroll", scheduleMeasure, true);
      observer?.disconnect();
      if (frameRef.current !== null) {
        window.cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
      }
    };
  }, [scheduleMeasure, hole, step?.id, menuOpen]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      const insideCard = target !== null && (cardRef.current?.contains(target) ?? false);
      const insidePopover = menuOpen && target !== null && (document.querySelector(".ws-pop")?.contains(target) ?? false);

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        dispatch({ type: "skip" });
        return;
      }
      if (insidePopover) return;
      if (event.key === "ArrowRight") {
        event.preventDefault();
        event.stopPropagation();
        dispatch({ type: "next" });
        return;
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        event.stopPropagation();
        dispatch({ type: "prev" });
        return;
      }
      const onCardButton = insideCard && event.target instanceof HTMLButtonElement;
      if (event.key === "Enter") {
        if (onCardButton) return;
        event.preventDefault();
        event.stopPropagation();
        dispatch({ type: "next" });
        return;
      }
      if ((event.key === " " || event.code === "Space") && onCardButton) return;
      if (event.key === "Tab" && insideCard) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [dispatch, menuOpen]);

  if (!step) return null;

  const isFirst = activeIndex === 0;
  const isLast = activeIndex === COACH_STEPS.length - 1;
  const description = menuOpen && step.openBody ? step.openBody : step.body;
  const needsShield = hole !== null && step.action !== "layout-menu";

  return (
    <div data-testid="coach-tour" data-coach-step={step.id} className="pointer-events-none fixed inset-0 z-[70]">
      {hole !== null ? (
        <>
          <div data-coach-shade="top" className="pointer-events-auto fixed left-0 top-0 w-full bg-black/60" style={{ height: hole.y }} />
          <div data-coach-shade="bottom" className="pointer-events-auto fixed bottom-0 left-0 w-full bg-black/60" style={{ top: hole.y + hole.h }} />
          <div data-coach-shade="left" className="pointer-events-auto fixed left-0 bg-black/60" style={{ top: hole.y, width: hole.x, height: hole.h }} />
          <div data-coach-shade="right" className="pointer-events-auto fixed right-0 bg-black/60" style={{ top: hole.y, left: hole.x + hole.w, height: hole.h }} />
          <div
            data-coach-ring=""
            aria-hidden="true"
            className="pointer-events-none fixed z-[71] rounded-m border-2 border-accent shadow-[0_0_0_2px_color-mix(in_srgb,var(--accent)_28%,transparent)]"
            style={{ left: hole.x, top: hole.y, width: hole.w, height: hole.h }}
          />
          {needsShield && (
            <button
              type="button"
              data-coach-shield=""
              aria-label={step.action === "open-kiwoom" ? "시스템 설정 증권사 키 탭 열기" : `${step.title} 다음 단계`}
              className="pointer-events-auto fixed z-[71] cursor-pointer bg-transparent"
              style={{ left: hole.x, top: hole.y, width: hole.w, height: hole.h }}
              onClick={() => dispatch({ type: "target_clicked" })}
            />
          )}
        </>
      ) : (
        <div data-coach-shade="full" className="pointer-events-auto fixed inset-0 bg-black/60" />
      )}
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="false"
        aria-labelledby={`${ids}-title`}
        aria-describedby={`${ids}-body`}
        data-coach-card=""
        data-coach-placement={placement.side}
        className="pointer-events-auto fixed z-[72] flex w-[min(340px,calc(100vw-24px))] flex-col gap-3 rounded-l border border-line bg-surface p-4 shadow-dialog"
        style={{ left: placement.left, top: placement.top }}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <span data-coach-progress="" className="text-xs font-semibold tabular-nums text-accent">
            {activeIndex + 1} / {COACH_STEPS.length}
          </span>
          <button
            type="button"
            className="text-xs text-text-2 transition-colors hover:text-text"
            onClick={() => dispatch({ type: "skip" })}
          >
            건너뛰기 (Esc)
          </button>
        </div>
        <div className="flex flex-col gap-1">
          <h2 id={`${ids}-title`} className="text-m font-semibold text-text">
            {step.title}
          </h2>
          <p id={`${ids}-body`} className="text-s leading-relaxed text-text-2">
            {description}
          </p>
        </div>
        <div className="flex items-center justify-end gap-2 pt-1">
          {!isFirst && (
            <button
              type="button"
              className="btn"
              onClick={() => dispatch({ type: "prev" })}
            >
              이전
            </button>
          )}
          <button
            ref={nextButtonRef}
            type="button"
            className="btn-primary"
            onClick={() => dispatch({ type: "next" })}
          >
            {isLast ? "완료" : "다음"}
          </button>
        </div>
      </div>
    </div>
  );
}
