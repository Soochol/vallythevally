import { type RefObject, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ApiErrorReason } from "../../api/generated/ApiErrorReason";
import type { Period } from "../../api/generated/Period";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Venue } from "../../api/generated/Venue";
import { useFinancials } from "../../api/financials";
import type { ApiRequestError } from "../../api/http";
import type { CellStatus, ChartController } from "../../chart/ChartController";
import { financialRequest } from "../../chart/indicators/shown";
import type { ChartSettings } from "../../chart/settings";
import { readThemeTokens } from "../../chart/theme";
import { isIntraday } from "../../lib/time";
import { attachChartPageZoomGuard } from "../../chart/wheelZoomGuard";
import type { WindowId } from "../../layout/kinds";
import { isIndexCode, isMinutePeriod } from "../../lib/symbol";
import { appliedThemeKey, DEFAULT_THEME_KEY, subscribeTheme } from "../../persist/theme";
import { serverNow, useServerClock } from "../../api/serverClock";
import { useCustomIndicators } from "../../stores/customIndicators";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { useExpectedQuote } from "../../stores/liveExpected";
import { useQuotePreviousClose } from "../../stores/quotePreviousClose";
import { useSymbolVi } from "../../stores/symbolVi";
import { createReplayPointScheduler } from "../../replay/pointScheduler";
import { PHONE_SCOPE_KEY, useReplayStore } from "../../stores/replay";
import { useReplayFutureBars } from "../../stores/ui";
import { NOT_CONNECTED_FALLBACK, useBeforeConnect } from "../status/beforeConnect";
import { openSystemSettings } from "../system-settings/open";
import { useExploreReplayKey, useTickReplayMatch } from "../tick-replay/scope";
import { autoReloadDelayMs, type CellAction, cellErrorView, keptBarsView, olderErrorView, retryWaitMs } from "./cellError";

export const MAX_AUTO_RELOADS = 1;

const PERMANENT_CODES: readonly ApiRequestError["code"][] = ["unknown_symbol", "bad_request"];
const PERMANENT_REASONS: readonly (ApiErrorReason | null)[] = ["auth_blocked", "symbol_mismatch", "invalid_request", "unsupported", "unsupported_by_source"];

const reloadsOnConnect = (error: ApiRequestError): boolean =>
  !error.manualActionRequired && !PERMANENT_CODES.includes(error.code) && !PERMANENT_REASONS.includes(error.reason);

export function useSymbolViTimes(symbol: SymbolCode, venue: Venue | null): readonly UnixSeconds[] {
  const krxVi = useSymbolVi(symbol, "krx");
  const nxtVi = useSymbolVi(symbol, "nxt");
  return useMemo(() => {
    const times: UnixSeconds[] = [];
    if ((venue === null || venue === "combined" || venue === "krx") && krxVi?.triggeredAt != null) {
      times.push(krxVi.triggeredAt);
    }
    if ((venue === null || venue === "combined" || venue === "nxt") && nxtVi?.triggeredAt != null) {
      if (!times.includes(nxtVi.triggeredAt)) times.push(nxtVi.triggeredAt);
    }
    times.sort((a, b) => a - b);
    return times;
  }, [venue, krxVi?.triggeredAt, nxtVi?.triggeredAt]);
}

export interface ChartCellRuntimeOptions {
  readonly cellId: WindowId;
  readonly ctl: RefObject<ChartController | null>;
  readonly sectionEl: RefObject<HTMLElement | null>;
  readonly symbol: SymbolCode;
  readonly venue: Venue | null;
  readonly period: Period;
  readonly chartSettings: ChartSettings;
  readonly status: CellStatus;
  readonly visible: boolean;
  readonly onOpenSearch: () => void;
}

export function useChartCellRuntime({
  cellId,
  ctl,
  sectionEl,
  symbol,
  venue,
  period,
  chartSettings,
  status,
  visible,
  onOpenSearch,
}: ChartCellRuntimeOptions) {
  const customIndicators = useCustomIndicators((state) => state.entries);
  const request = financialRequest(period, chartSettings, customIndicators);
  const financial = useFinancials(symbol, request.period, request.enabled);
  const viTimes = useSymbolViTimes(symbol, venue);
  const theme = useSyncExternalStore(subscribeTheme, () => appliedThemeKey(), () => DEFAULT_THEME_KEY);
  const tickReplay = useTickReplayMatch(cellId, symbol);
  const replayFutureBars = useReplayFutureBars();
  const exploreKey = useExploreReplayKey(cellId, symbol);
  const expected = useExpectedQuote(symbol, venue ?? "combined", visible && tickReplay === null);
  const previousClose = useQuotePreviousClose(symbol, venue ?? "combined", visible && tickReplay === null);

  useEffect(() => {
    const section = sectionEl.current;
    if (!section) return;
    return attachChartPageZoomGuard(section);
  }, [sectionEl]);

  useEffect(() => {
    if (exploreKey === null || isIndexCode(symbol)) return;
    if (!isIntraday(period) && exploreKey !== PHONE_SCOPE_KEY) return;
    const controller = ctl.current;
    if (!controller) return;
    const scheduler = createReplayPointScheduler(
      (pointedSymbol, bar, close) => useReplayStore.getState().point(exploreKey, { symbol: pointedSymbol, bar, close }),
      () => {
        const phase = useReplayStore.getState().replays.get(exploreKey)?.phase;
        return phase !== undefined && phase.kind === "explore" ? phase.pointed : null;
      },
    );
    const unsub = controller.subscribePointedBar((bar, close, afterLastBar) => {
      if (bar === null) {
        if (afterLastBar) {
          scheduler.cancel();
          useReplayStore.getState().point(exploreKey, null);
        }
        return;
      }
      if (isIntraday(bar.period)) scheduler.push(symbol, bar, close);
      else if (exploreKey === PHONE_SCOPE_KEY) useReplayStore.getState().point(exploreKey, null);
    });
    return () => {
      unsub();
      scheduler.cancel();
    };
  }, [exploreKey, symbol, period, ctl]);

  useEffect(() => {
    const controller = ctl.current;
    if (!controller) return;
    if (tickReplay !== null && isMinutePeriod(period) && tickReplay.session !== null && tickReplay.engine !== null) {
      controller.setTickReplay({
        session: tickReplay.session,
        engine: tickReplay.engine,
        isArchive: tickReplay.isArchive,
        futureBars: replayFutureBars,
      });
    } else {
      controller.setTickReplay(null);
    }
  }, [tickReplay?.session, tickReplay?.engine, tickReplay?.isArchive, replayFutureBars, period, ctl]);

  useEffect(() => {
    ctl.current?.setFinancials(financial.data ?? null, financial.error ? "재무자료 조회 실패" : undefined);
  }, [symbol, period, financial.data, financial.error, ctl]);

  useEffect(() => {
    ctl.current?.setViTimes(viTimes);
  }, [viTimes, ctl]);

  useEffect(() => {
    ctl.current?.setExpectedQuote(expected);
  }, [expected, ctl]);

  useEffect(() => {
    ctl.current?.setPreviousClose(previousClose === null ? null : { symbol, price: previousClose });
  }, [symbol, previousClose, ctl]);

  useEffect(() => {
    ctl.current?.setTheme(readThemeTokens(sectionEl.current ?? undefined));
  }, [theme, ctl, sectionEl]);

  const link = useKiwoomLinkStore((s) => s.status);
  const guide = useBeforeConnect();
  const failure = status.kind === "error" ? status.error : status.kind === "ready" ? (status.refreshError ?? null) : null;
  const refusedBeforeConnect = status.kind === "error" && status.error.reason === "not_connected";
  const notice = guide ?? (refusedBeforeConnect && link === null ? NOT_CONNECTED_FALLBACK : null);
  const connected = link?.state === "connected";
  const failed = failure !== null;
  const retryableFailure = failure !== null && reloadsOnConnect(failure);
  const target = JSON.stringify([symbol, venue, period]);
  const beforeConnectRef = useRef<{ target: string; pending: "none" | "failed" | "loading" }>({ target, pending: "none" });

  useEffect(() => {
    if (!connected) {
      const pending = retryableFailure ? "failed" : status.kind === "loading" ? "loading" : "none";
      beforeConnectRef.current = { target, pending };
      return;
    }
    const before = beforeConnectRef.current;
    const pending = before.target === target ? before.pending : "none";
    const settled = failed || status.kind === "ready" || pending === "failed";
    beforeConnectRef.current = { target, pending: settled ? "none" : pending };
    if (pending !== "none" && retryableFailure) ctl.current?.reload();
  }, [connected, failed, retryableFailure, status.kind, target, ctl]);

  const autoReload = useRef({ target, used: 0 });
  const [, setClockTick] = useState(0);

  useEffect(() => {
    if (autoReload.current.target !== target) autoReload.current = { target, used: 0 };
    else if (status.kind === "ready" && !status.refreshError) autoReload.current.used = 0;
  }, [target, status]);

  useEffect(() => {
    if (failure === null || notice !== null) return;
    const nowMs = serverNow(useServerClock.getState().serverTimeOrigin);
    const reloadAfter = autoReloadDelayMs(failure, nowMs);
    const tickAfter = retryWaitMs(failure, nowMs);
    const after = reloadAfter ?? tickAfter;
    if (after === null) return;
    const timer = setTimeout(() => {
      const state = autoReload.current;
      if (reloadAfter !== null && state.used < MAX_AUTO_RELOADS) {
        state.used += 1;
        ctl.current?.reload();
      } else {
        setClockTick((n) => n + 1);
      }
    }, after);
    return () => clearTimeout(timer);
  }, [failure, notice, ctl]);

  const retrying = autoReload.current.target !== target || autoReload.current.used < MAX_AUTO_RELOADS;
  const tickReplayAttached =
    tickReplay !== null && isMinutePeriod(period) && tickReplay.session !== null && tickReplay.engine !== null;
  const showLoading = status.kind === "loading" && !tickReplayAttached;
  const error = status.kind === "error" && notice === null && !tickReplayAttached ? cellErrorView(status.error, symbol, undefined, retrying) : null;
  const olderError = status.kind === "ready" && status.olderError ? olderErrorView(status.olderError, symbol) : null;
  const keptBars = status.kind === "ready" && status.refreshError && notice === null ? keptBarsView(status.refreshError, symbol, undefined, retrying) : null;

  const runCellAction = (action: CellAction) => {
    if (action === "retry") {
      autoReload.current = { target, used: 0 };
      ctl.current?.reload();
    }
    else if (action === "search") onOpenSearch();
    else openSystemSettings("kiwoom");
  };

  return {
    showLoading,
    error,
    olderError,
    keptBars,
    notice,
    runCellAction,
  };
}
