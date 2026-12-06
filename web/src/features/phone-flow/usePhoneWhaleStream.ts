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

export function usePhoneWhaleStream(live: boolean): PhoneWhaleStreamState {
  const [liveSnapshot, setLiveSnapshot] = useState<WhaleBookSnapshot>(() => whaleBook.getSnapshot());
  const [frozenSnapshot, setFrozenSnapshot] = useState<WhaleBookSnapshot | null>(null);
  const [manualPaused, setManualPaused] = useState(false);
  const [pressing, setPressing] = useState(false);
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  const releaseCleanupRef = useRef<(() => void) | null>(null);

  const frozen = isStreamFrozen({ manualPaused, pressing });

  const clearPressListeners = useCallback(() => {
    releaseCleanupRef.current?.();
    releaseCleanupRef.current = null;
  }, []);

  const releasePress = useCallback(() => {
    clearPressListeners();
    setPressing(false);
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

  useEffect(() => {
    if (!frozen) {
      setFrozenSnapshot(null);
    }
  }, [frozen]);

  const toggleManualPause = useCallback(() => {
    setManualPaused((wasPaused) => {
      const nextPaused = !wasPaused;
      if (nextPaused) {
        setFrozenSnapshot((prev) => prev ?? whaleBook.getSnapshot());
      } else if (!pressing) {
        setFrozenSnapshot(null);
      }
      return nextPaused;
    });
  }, [pressing]);

  const onPressStart = useCallback(() => {
    if (!live) return;
    setFrozenSnapshot((prev) => prev ?? whaleBook.getSnapshot());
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
    setPressing(true);
  }, [live, clearPressListeners, releasePress]);

  const displayedSnapshot = frozen && frozenSnapshot !== null ? frozenSnapshot : liveSnapshot;
  const heldCount = frozen && frozenSnapshot !== null ? countNewerEvents(liveSnapshot, frozenSnapshot) : 0;

  return {
    snapshot: displayedSnapshot,
    manualPaused,
    pressing,
    frozen,
    heldCount,
    fetchedAt,
    toggleManualPause,
    onPressStart,
  };
}
