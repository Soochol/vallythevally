import type { Bar } from "../../api/generated/Bar";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { ChartBarsView } from "../../chart/chartTypes";
import { EMPTY_BAND_SCENE, resolveBandScene, sceneEquals, type BandDates, type SimilarBandScene } from "./similarBands";

export interface WantedBandScene {
  readonly symbol: SymbolCode;
  readonly caseDates: BandDates | null;
  readonly refDates: BandDates | null;
  readonly suggestsRecent: boolean;
  readonly afterFlowDays: number;
}

interface BarsStamp {
  readonly bars: readonly Bar[] | null;
  readonly length: number;
  readonly firstT: number | null;
  readonly hasOlderBars: boolean;
  readonly symbol: SymbolCode | null;
  readonly period: ChartBarsView["period"];
}

const NO_STAMP: BarsStamp = { bars: null, length: -1, firstT: null, hasOlderBars: false, symbol: null, period: null };

function stampOf(view: ChartBarsView): BarsStamp {
  return {
    bars: view.bars,
    length: view.bars.length,
    firstT: view.bars.length > 0 ? view.bars[0]!.t : null,
    hasOlderBars: view.hasOlderBars,
    symbol: view.symbol,
    period: view.period,
  };
}

function stampEquals(a: BarsStamp, b: BarsStamp): boolean {
  return (
    a.bars === b.bars &&
    a.length === b.length &&
    a.firstT === b.firstT &&
    a.hasOlderBars === b.hasOlderBars &&
    a.symbol === b.symbol &&
    a.period === b.period
  );
}

export function createBandSceneResolver(
  wanted: WantedBandScene,
  initial: SimilarBandScene,
): (view: ChartBarsView) => SimilarBandScene {
  let stamp = NO_STAMP;
  let scene = initial;
  return (view) => {
    const next = stampOf(view);
    if (stampEquals(stamp, next)) return scene;
    stamp = next;
    const period = view.period;
    const resolved =
      period !== null && view.symbol === wanted.symbol
        ? resolveBandScene({
            bars: view.bars,
            hasOlderBars: view.hasOlderBars,
            caseDates: wanted.caseDates,
            refDates: wanted.refDates,
            suggestsRecent: wanted.suggestsRecent,
            afterFlowDays: wanted.afterFlowDays,
            period,
          })
        : EMPTY_BAND_SCENE;
    if (!sceneEquals(scene, resolved)) scene = resolved;
    return scene;
  };
}
