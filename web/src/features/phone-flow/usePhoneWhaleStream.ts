import { useCallback, useEffect, useState } from "react";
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

  const frozen = isStreamFrozen({ manualPaused, pressing });

  useEffect(() => {
    if (!live) {
      setPressing(false);
      return;
    }

    const sync = () => {
      const next = whaleBook.getSnapshot();
      setLiveSnapshot(next);
      if (next.initialized) setFetchedAt(Date.now());
    };

    sync();
    return whaleBook.subscribe(sync);
  }, [live]);

  useEffect(() => {
    if (!frozen) {
      setFrozenSnapshot(null);
    }
  }, [frozen]);

  useEffect(() => {
    if (!pressing) return;
    const release = () => {
      setPressing(false);
    };
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
  }, [pressing]);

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
    setFrozenSnapshot((prev) => prev ?? whaleBook.getSnapshot());
    setPressing(true);
  }, []);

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
