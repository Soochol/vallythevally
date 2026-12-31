import { useMemo } from "react";
import type { ReplayEngineFrame } from "../../../replay/replayEngine";
import { useTickReplayFrame } from "../../tick-replay/scope";
import { type ChartMoment, type ChartStudio, JournalCandleChart } from "../JournalCandleChart";
import type { JournalBar, JournalFill, JournalTf, JournalTrade } from "../journalTypes";
import { awaitsFirstTrade, cutIndexAt, growingBar } from "./moments";
import type { StudioReplay } from "./useStudioReplay";

const sameChartFrame = (a: ReplayEngineFrame, b: ReplayEngineFrame): boolean =>
  Math.floor(a.cursorMs / 60_000) === Math.floor(b.cursorMs / 60_000) && a.price === b.price && a.buffering === b.buffering;

interface Props {
  readonly replay: StudioReplay;
  readonly trades: readonly JournalTrade[];
  readonly bars: readonly JournalBar[];
  readonly tf: JournalTf;
  readonly today: string;
  readonly afterCost: boolean;
  readonly highlightFill: JournalFill | null;
  readonly resetTick: number;
  readonly onBars: (bars: readonly JournalBar[]) => void;
  readonly view: Pick<ChartStudio, "focus" | "days" | "picked" | "pickedFill">;
  readonly onFill: (fill: JournalFill) => void;
  readonly onBlank: () => void;
}

export function StudioChart({ replay, bars, tf, view, onFill, onBlank, ...chart }: Props) {
  const frame = useTickReplayFrame(replay.engine, sameChartFrame);
  const session = replay.run?.active.session ?? null;
  const moment = useMemo<ChartMoment | null>(() => {
    if (replay.engine === null) return replay.barAt === null ? null : { at: replay.barAt, growing: null, unborn: false };
    if (frame === null || session === null) return null;
    const at = session.dayStartUnix + frame.cursorMs / 1000;
    const bar = bars[cutIndexAt(bars, at, tf)];
    const running = { open: frame.dayOpen, high: frame.dayHigh, low: frame.dayLow, price: frame.price, volume: frame.cumVol };
    const growing = bar === undefined || frame.buffering ? null : growingBar(bar, tf, at, session.minutes, frame.formingBar, running);
    return { at, growing, unborn: bar !== undefined && awaitsFirstTrade(bar, tf, at, growing) };
  }, [replay.engine, replay.barAt, frame, session, bars, tf]);
  return <JournalCandleChart {...chart} tf={tf} studio={{ ...view, moment, replayDay: replay.open ? replay.day : null, onSeek: replay.open ? replay.seek : onBlank, onSeekFill: onFill }} />;
}
