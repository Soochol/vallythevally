import type { ReplayEngine, ReplayEngineControlState } from "./replayEngine";

const onlySecondMoved = (a: ReplayEngineControlState, b: ReplayEngineControlState): boolean =>
  a.playing
  && b.playing
  && a.buffering === b.buffering
  && a.mode === b.mode
  && a.loadedSpanCount === b.loadedSpanCount
  && (a.seekSeq ?? 0) === (b.seekSeq ?? 0);

export function relayControl(
  engine: Pick<ReplayEngine, "subscribeControl">,
  commit: (control: ReplayEngineControlState) => void,
): () => void {
  const afterFrame = new MessageChannel();
  let latest: ReplayEngineControlState | null = null;
  let waiting = false;
  afterFrame.port1.onmessage = () => {
    if (!waiting || latest === null) return;
    waiting = false;
    commit(latest);
  };
  const unsubscribe = engine.subscribeControl((control) => {
    const deferrable = latest !== null && onlySecondMoved(latest, control);
    latest = control;
    if (!deferrable) {
      waiting = false;
      commit(control);
      return;
    }
    if (waiting) return;
    waiting = true;
    afterFrame.port2.postMessage(null);
  });
  return () => {
    waiting = false;
    afterFrame.port1.close();
    unsubscribe();
  };
}
