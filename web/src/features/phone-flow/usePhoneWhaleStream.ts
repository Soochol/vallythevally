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
    setFreeze((prev) => {
      if (!prev.pressing && (prev.manualPaused || prev.snapshot === null)) return prev;
      return {
        ...prev,
        pressing: false,
        snapshot: prev.manualPaused ? prev.snapshot : null,
      };
    });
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
      if (next.initialized) setFetchedAt(Date.now());
    };

    sync();
    return whaleBook.subscribe(sync);
  }, [live, releasePress]);

  const toggleManualPause = useCallback(() => {
    setFreeze((prev) => {
      const manualPaused = !prev.manualPaused;
      const nextFrozen = isStreamFrozen({ manualPaused, pressing: prev.pressing });
      return {
        ...prev,
        manualPaused,
        snapshot: nextFrozen ? (prev.snapshot ?? whaleBook.getSnapshot()) : null,
      };
    });
  }, []);

  const onPressStart = useCallback(() => {
    if (!live) return;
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
    setFreeze((prev) => ({
      ...prev,
      pressing: true,
      snapshot: prev.snapshot ?? whaleBook.getSnapshot(),
    }));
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
