import { useCallback, useEffect, useRef, useState } from "react";
import { whaleBook } from "../../stores/realtime";
import type { WhaleBookSnapshot } from "../../stores/whaleBook";
import { isStreamFrozen } from "./flowModel";

export interface PhoneWhaleStreamState {
  readonly snapshot: WhaleBookSnapshot;
  readonly manualPaused: boolean;
  readonly pressing: boolean;
  readonly frozen: boolean;
  readonly heldCount: number;
  readonly fetchedAt: number | null;
  readonly toggleManualPause: () => void;
  readonly onPressStart: () => void;
}

function countNewerEvents(live: WhaleBookSnapshot, frozen: WhaleBookSnapshot): number {
  if (live === frozen || live.events.length === 0) return 0;
  const topFrozen = frozen.events[0];
  if (!topFrozen) return live.events.length;
  let count = 0;
  for (const ev of live.events) {
    if (ev.id === topFrozen.id) break;
    count += 1;
  }
  return count;
}

interface FreezeState {
  readonly manualPaused: boolean;
  readonly pressing: boolean;
  readonly snapshot: WhaleBookSnapshot | null;
}

const INITIAL_FREEZE: FreezeState = {
  manualPaused: false,
  pressing: false,
  snapshot: null,
};

type FreezeAction =
  | { readonly kind: "press-start"; readonly snapshot: WhaleBookSnapshot }
  | { readonly kind: "press-end" }
  | { readonly kind: "toggle-manual"; readonly snapshot: WhaleBookSnapshot }
  | { readonly kind: "sync"; readonly snapshot: WhaleBookSnapshot };

function transitionFreeze(prev: FreezeState, action: FreezeAction): FreezeState {
  switch (action.kind) {
    case "press-start":
      return {
        manualPaused: prev.manualPaused,
        pressing: true,
        snapshot: prev.snapshot ?? action.snapshot,
      };
    case "press-end": {
      if (!prev.pressing && (prev.manualPaused || prev.snapshot === null)) return prev;
      return {
        manualPaused: prev.manualPaused,
        pressing: false,
        snapshot: prev.manualPaused ? prev.snapshot : null,
      };
    }
    case "toggle-manual": {
      const manualPaused = !prev.manualPaused;
      const nextFrozen = isStreamFrozen({ manualPaused, pressing: prev.pressing });
      return {
        manualPaused,
        pressing: prev.pressing,
        snapshot: nextFrozen ? (prev.snapshot ?? action.snapshot) : null,
      };
    }
    case "sync": {
      if (prev.snapshot === null) return prev;
      if (prev.snapshot.epoch !== action.snapshot.epoch || action.snapshot.availability !== "ready") {
        return INITIAL_FREEZE;
      }
      return prev;
    }
  }
}

export function usePhoneWhaleStream(live: boolean): PhoneWhaleStreamState {
  const [liveSnapshot, setLiveSnapshot] = useState<WhaleBookSnapshot>(() => whaleBook.getSnapshot());
  const [freeze, setFreeze] = useState<FreezeState>(INITIAL_FREEZE);
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  const releaseCleanupRef = useRef<(() => void) | null>(null);

  const frozen = isStreamFrozen({ manualPaused: freeze.manualPaused, pressing: freeze.pressing });

  const clearPressListeners = useCallback(() => {
    releaseCleanupRef.current?.();
    releaseCleanupRef.current = null;
  }, []);

  const releasePress = useCallback(() => {
    clearPressListeners();
    setFreeze((prev) => transitionFreeze(prev, { kind: "press-end" }));
  }, [clearPressListeners]);

  useEffect(() => clearPressListeners, [clearPressListeners]);

  useEffect(() => {
    if (!live) {
      releasePress();
      return;
    }

    const sync = () => {
      const next = whaleBook.getSnapshot();
      setLiveSnapshot(next);
      setFreeze((prev) => {
        const updated = transitionFreeze(prev, { kind: "sync", snapshot: next });
        if (updated !== prev && updated === INITIAL_FREEZE) clearPressListeners();
        return updated;
      });
      if (next.initialized) setFetchedAt(Date.now());
    };

    sync();
    return whaleBook.subscribe(sync);
  }, [live, releasePress, clearPressListeners]);

  const toggleManualPause = useCallback(() => {
    if (!live) return;
    const captured = whaleBook.getSnapshot();
    setFreeze((prev) => transitionFreeze(prev, { kind: "toggle-manual", snapshot: captured }));
  }, [live]);

  const onPressStart = useCallback(() => {
    if (!live) return;
    const captured = whaleBook.getSnapshot();
    clearPressListeners();
    const onEnd = () => {
      releasePress();
    };
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
    releaseCleanupRef.current = () => {
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
    };
    setFreeze((prev) => transitionFreeze(prev, { kind: "press-start", snapshot: captured }));
  }, [live, clearPressListeners, releasePress]);

  const displayedSnapshot = frozen && freeze.snapshot !== null ? freeze.snapshot : liveSnapshot;
  const heldCount = frozen && freeze.snapshot !== null ? countNewerEvents(liveSnapshot, freeze.snapshot) : 0;

  return {
    snapshot: displayedSnapshot,
    manualPaused: freeze.manualPaused,
    pressing: freeze.pressing,
    frozen,
    heldCount,
    fetchedAt,
    toggleManualPause,
    onPressStart,
  };
}
