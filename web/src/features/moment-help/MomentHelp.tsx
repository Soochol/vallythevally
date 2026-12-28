import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { isTypingTarget } from "../../lib/typingTarget";
import { isReplayPlaying, useReplayStore } from "../../stores/replay";
import { useSelectionStore } from "../../stores/selection";
import { currentActionKeys } from "../../stores/ui";
import { CloseIcon } from "../../ui/icons";
import { hasBlockingLayer } from "../../ui/topLayer";
import { type Box, placeTip, type TipSpot } from "./placeTip";
import { isWorthTelling, maySpeak, readProgress, withLearned, withShown, writeProgress } from "./progress";
import { TipLine } from "./TipLine";
import { type SpokenWord, spokenTip, type TipId, tipOf } from "./tips";
import { watchMoments } from "./watchMoments";

const TRY_MS = 300;
const GIVE_UP_MS = 8_000;
const STAY_MS = 12_000;
const NEVER_COVER = "[data-kind=order], [data-kind=normal_order], [data-kind=book], [data-kind=tape_matrix]";

interface ShownTip {
  readonly id: TipId;
  readonly near: Box;
  readonly words: readonly SpokenWord[];
}

const boxOf = (near: Element | Box): Box | null => {
  if (!(near instanceof Element)) return near;
  const box = near.getBoundingClientRect();
  return near.isConnected && box.width > 0 && box.height > 0 ? box : null;
};

function isBusy(tip: TipId): boolean {
  const { dialog, chartPop, indicatorWindow } = useSelectionStore.getState();
  const editingConditions = tip === "screener-or" && dialog?.kind === "screen";
  return (!editingConditions && (dialog !== null || hasBlockingLayer()))
    || chartPop !== null
    || indicatorWindow !== null
    || isTypingTarget(document.activeElement)
    || document.visibilityState === "hidden"
    || [...useReplayStore.getState().replays.values()].some(isReplayPlaying);
}

export function MomentHelp() {
  const [tip, setTip] = useState<ShownTip | null>(null);
  const [spot, setSpot] = useState<TipSpot | null>(null);
  const line = useRef<HTMLDivElement>(null);
  const shown = useRef<TipId | null>(null);
  shown.current = tip?.id ?? null;
  const dismiss = useCallback(() => {
    setTip(null);
    setSpot(null);
  }, []);

  useEffect(() => {
    let waiting: { readonly id: TipId; readonly near: Element | Box; readonly until: number } | null = null;
    let held = false;
    const press = () => { held = true; };
    const release = () => { held = false; };
    const attempt = () => {
      if (!waiting) return;
      const { id, near, until } = waiting;
      const now = Date.now();
      if (now > until) waiting = null;
      else if (!held && !isBusy(id)) {
        waiting = null;
        const words = spokenTip(tipOf(id), currentActionKeys());
        const box = boxOf(near);
        if (words && box && maySpeak(readProgress(), id, now)) setTip({ id, near: box, words });
      }
    };
    const timer = window.setInterval(attempt, TRY_MS);
    window.addEventListener("pointerdown", press, true);
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", release, true);
    const stop = watchMoments({
      noticed: (id, near) => {
        if (shown.current === null && isWorthTelling(readProgress(), id)) waiting = { id, near, until: Date.now() + GIVE_UP_MS };
      },
      learned: (id) => {
        if (waiting?.id === id) waiting = null;
        if (shown.current === id) dismiss();
        const progress = readProgress();
        const next = withLearned(progress, id);
        if (next !== progress) writeProgress(next);
      },
    });
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("pointerdown", press, true);
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", release, true);
      stop();
    };
  }, [dismiss]);

  useLayoutEffect(() => {
    const node = line.current;
    if (!tip || !node) return;
    const keepClear = [...document.querySelectorAll(NEVER_COVER)].map((element) => element.getBoundingClientRect());
    const placed = placeTip(tip.near, { w: node.offsetWidth, h: node.offsetHeight }, { w: window.innerWidth, h: window.innerHeight }, keepClear);
    if (!placed) return dismiss();
    writeProgress(withShown(readProgress(), tip.id, Date.now()));
    setSpot(placed);
  }, [tip, dismiss]);

  useEffect(() => {
    if (!tip) return;
    const away = (event: Event) => {
      if (!(event.target instanceof Node && line.current?.contains(event.target))) dismiss();
    };
    const timer = window.setTimeout(dismiss, STAY_MS);
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", away, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("keydown", away, true);
    };
  }, [tip, dismiss]);

  return createPortal(
    <div aria-live="polite">
      {tip && (
        <div ref={line} className="moment-help" data-tip={tip.id} data-from={spot?.from} data-placed={spot ? "" : undefined} style={spot ? { left: spot.left, top: spot.top } : undefined}>
          <TipLine words={tip.words} />
          <button type="button" className="icon-btn" aria-label="도움말 닫기" onClick={dismiss}><CloseIcon size={14} /></button>
        </div>
      )}
    </div>,
    document.body,
  );
}
