export interface ChartMoment {
  readonly bars: "live" | "saved" | "replay";
  readonly past: boolean;
  readonly cutoffHeld: boolean;
  readonly jumped: boolean;
}

export const showsNow = ({ bars, past }: ChartMoment): boolean => bars === "live" && !past;

export const drawsRealtime = ({ bars, cutoffHeld }: ChartMoment): boolean => bars === "live" && !cutoffHeld;

export const followsMarket = ({ bars, jumped }: ChartMoment): boolean => bars !== "replay" && !jumped;

export const hidesToday = ({ bars, past }: ChartMoment): boolean => bars === "replay" || past;
