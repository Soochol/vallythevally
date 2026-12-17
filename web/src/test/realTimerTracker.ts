const TRACKER_KEY = Symbol.for("vally.vitestRealTimers");

export type SetTimeoutFn = typeof globalThis.setTimeout;
export type ClearTimeoutFn = typeof globalThis.clearTimeout;
export type SetIntervalFn = typeof globalThis.setInterval;
export type ClearIntervalFn = typeof globalThis.clearInterval;
type TimeoutId = ReturnType<SetTimeoutFn>;
type IntervalId = ReturnType<SetIntervalFn>;

export interface TimerHost {
  setTimeout: SetTimeoutFn;
  clearTimeout: ClearTimeoutFn;
  setInterval: SetIntervalFn;
  clearInterval: ClearIntervalFn;
}

export interface RealTimerTracker {
  install(): void;
  clear(): void;
}

interface GlobalWithRealTimerTracker {
  [TRACKER_KEY]?: RealTimerTracker;
}

export function createRealTimerTracker(host: TimerHost = globalThis): RealTimerTracker {
  const nativeSetTimeout: SetTimeoutFn = host.setTimeout.bind(host);
  const nativeClearTimeout: ClearTimeoutFn = host.clearTimeout.bind(host);
  const nativeSetInterval: SetIntervalFn = host.setInterval.bind(host);
  const nativeClearInterval: ClearIntervalFn = host.clearInterval.bind(host);
  const timeouts = new Set<TimeoutId>();
  const intervals = new Set<IntervalId>();

  const trackedSetTimeout: SetTimeoutFn = (handler, timeout, ...args) => {
    if (typeof handler !== "function") {
      const id = nativeSetTimeout(handler, timeout, ...args);
      timeouts.add(id);
      return id;
    }
    let id: TimeoutId | undefined;
    id = nativeSetTimeout(
      (...callbackArgs: unknown[]) => {
        if (id !== undefined) timeouts.delete(id);
        handler(...callbackArgs);
      },
      timeout,
      ...args,
    );
    timeouts.add(id);
    return id;
  };

  const trackedClearTimeout: ClearTimeoutFn = (id) => {
    if (id !== undefined) timeouts.delete(id);
    nativeClearTimeout(id);
  };

  const trackedSetInterval: SetIntervalFn = (handler, timeout, ...args) => {
    const id = nativeSetInterval(handler, timeout, ...args);
    intervals.add(id);
    return id;
  };

  const trackedClearInterval: ClearIntervalFn = (id) => {
    if (id !== undefined) intervals.delete(id);
    nativeClearInterval(id);
  };

  return {
    install() {
      host.setTimeout = trackedSetTimeout;
      host.clearTimeout = trackedClearTimeout;
      host.setInterval = trackedSetInterval;
      host.clearInterval = trackedClearInterval;
    },
    clear() {
      for (const id of timeouts) nativeClearTimeout(id);
      timeouts.clear();
      for (const id of intervals) nativeClearInterval(id);
      intervals.clear();
    },
  };
}

export function getGlobalRealTimerTracker(host: TimerHost & GlobalWithRealTimerTracker = globalThis as TimerHost & GlobalWithRealTimerTracker): RealTimerTracker {
  const existing = host[TRACKER_KEY];
  if (existing !== undefined) return existing;
  const created = createRealTimerTracker(host);
  host[TRACKER_KEY] = created;
  return created;
}
