import type { ISeriesApi, PriceScaleMode, SeriesType } from "lightweight-charts";

type Series = Pick<ISeriesApi<SeriesType>, "data" | "seriesType" | "update" | "priceToCoordinate" | "priceScale" | "options">;
type Update = Parameters<Series["update"]>[0];

declare global {
  interface Window {
    frameProbe: {
      snapshot(): {
        type: SeriesType;
        visible: boolean;
        data: ReturnType<Series["data"]>;
        updates: Update[];
        scaleMode: PriceScaleMode;
        style: { color: string | null; width: number | null; opacity: number | null; bullColor?: string; bearColor?: string };
      }[];
      candleY(price: number): number | null;
      hold(): void;
      release(): void;
    };
  }
}

export function installFrameProbe(): void {
  const series = new Map<Series, Update[]>();
  const set = Map.prototype.set;
  const remove = Map.prototype.delete;
  const raf = window.requestAnimationFrame.bind(window);
  const cancel = window.cancelAnimationFrame.bind(window);
  const pending = new Map<number, FrameRequestCallback>();
  let id = 900_000;
  function isSeries(value: unknown): value is Series {
    return typeof value === "object" && value !== null
      && "seriesType" in value && typeof value.seriesType === "function"
      && "data" in value && typeof value.data === "function"
      && "update" in value && typeof value.update === "function";
  }
  Map.prototype.set = function (key: unknown, value: unknown) {
    if (isSeries(key) && !series.has(key)) {
      const updates: Update[] = [];
      set.call(series, key, updates);
      const update = key.update;
      key.update = function (...args: Parameters<Series["update"]>) {
        updates.push(args[0]);
        return update.apply(this, args);
      };
    }
    return set.call(this, key, value);
  };
  Map.prototype.delete = function (key: unknown) {
    if (isSeries(key)) remove.call(series, key);
    return remove.call(this, key);
  };
  window.frameProbe = {
    snapshot: () => [...series].map(([api, updates]) => {
      const options = api.options();
      return {
        type: api.seriesType(),
        visible: options.visible,
        data: api.data(),
        updates,
        scaleMode: api.priceScale().options().mode,
        style: {
          color: "color" in options && typeof options.color === "string" ? options.color : null,
          width: "lineWidth" in options && typeof options.lineWidth === "number" ? options.lineWidth : null,
          opacity: "opacity" in options && typeof options.opacity === "number" ? options.opacity : null,
          ...("bullColor" in options && typeof options.bullColor === "string" ? { bullColor: options.bullColor } : {}),
          ...("bearColor" in options && typeof options.bearColor === "string" ? { bearColor: options.bearColor } : {}),
        },
      };
    }),
    candleY: (price) => [...series.keys()].find((api) => api.seriesType() === "Candlestick")?.priceToCoordinate(price) ?? null,
    hold() {
      window.requestAnimationFrame = (callback) => { pending.set(++id, callback); return id; };
      window.cancelAnimationFrame = (key) => { if (!pending.delete(key)) cancel(key); };
    },
    release() {
      window.requestAnimationFrame = raf;
      window.cancelAnimationFrame = cancel;
      for (const callback of pending.values()) raf(callback);
      pending.clear();
    },
  };
}
