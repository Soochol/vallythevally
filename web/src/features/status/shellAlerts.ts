import { useMemo } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useOutageStore } from "../../api/outage/outageStore";
import { outageBannerDetail, outageBannerText } from "../../api/outage/upstreamOutage";
import { usePublicMode } from "../../api/serverMode";
import { readDirectEnabled } from "../../feed/direct/config";
import { type AppUpdateReason, useAppUpdateStore } from "../../stores/appUpdate";
import { useAccountSwitchStore } from "../../stores/accountSwitch";
import { countsAsSeatKey, useDirectUsable, useIpRegistrationNeeded, useKeyPresenceStore } from "../../stores/keyPresence";
import { useKiwoomStore } from "../../stores/kiwoom";
import { type ConfirmedStops, expectsDirectFeed, hasStops, useRealtimeStopsStore } from "../../stores/realtimeStops";
import { CONNECT_ACCOUNT_ACTION, seatOverflowText, seatUsageText } from "../../vault-client/directFeedCopy";
import { conditionOfKey } from "../../vault-client/keyStates";
import type { NewDevice } from "../../vault-client/newDevices";
import { useNewDevice } from "../../vault-client/useNewDevices";
import { useBrowserOffline } from "../session-moments/useConnectionMoments";
import { openSystemSettings } from "../system-settings/open";
import { useIsVisitor } from "../../stores/persist";
import { shortConnectionText, useConnectionView } from "./ConnectionIndicator";
import { retryAll, saveFailureText, useSaveView } from "./SaveStatus";
import { useConnectKiwoom } from "./useConnectKiwoom";
import { useRealtimeFlowing } from "./useRealtimeFlowing";
import { useServerTime } from "./useServerTime";

export type ShellAlertId = "orders" | "device" | "account" | "ip" | "key" | "stopped" | "connection" | "offline" | "update" | "realtime" | "outage" | "slow" | "save" | "overflow";

export type ShellAlertTone = "warning" | "danger";

export interface ShellAlertAction {
  readonly label: string;
  readonly run: () => void;
  readonly closeOnRun?: boolean;
}

export interface ShellAlertSymbols {
  readonly label: string;
  readonly codes: readonly SymbolCode[];
  readonly showTime: boolean;
}

export interface ShellAlert {
  readonly id: ShellAlertId;
  readonly tone: ShellAlertTone;
  readonly label: string;
  readonly title: string;
  readonly text: string;
  readonly meta: string | null;
  readonly symbols: ShellAlertSymbols | null;
  readonly reconnecting: boolean;
  readonly action: ShellAlertAction | null;
}

export const REALTIME_STOPPED_LABEL = "실시간 멈춤";
export const ORDERS_BLOCKED_LABEL = "새 주문 막힘";
export const IP_NEEDED_LABEL = "IP 등록 필요";
export const KEY_CHECK_LABEL = "키 확인 필요";
export const NEW_DEVICE_LABEL = "새 기기 확인";
export const ACCOUNT_SWITCHED_LABEL = "계정 바뀜";
export const SLOW_NOTICE_LABEL = "시세 응답 지연";
export const SAVE_FAILED_LABEL = "저장 실패";
export const RELOAD_NEEDED_LABEL = "새로 고침 필요";

const QUIET = { meta: null, symbols: null, reconnecting: false, action: null } as const;

const stoppedSymbols = (codes: readonly SymbolCode[]): ShellAlertSymbols | null =>
  codes.length > 0 ? { label: `멈춘 종목 ${codes.length}개`, codes, showTime: true } : null;

interface RealtimeSituation {
  readonly browserOffline: boolean;
  readonly canOrder: boolean;
}

function realtimeStopText(stops: ConfirmedStops, { browserOffline, canOrder }: RealtimeSituation): string {
  if (browserOffline) return "인터넷에 연결되어 있지 않습니다. 화면에는 마지막 값이 보입니다.";
  if (stops.connectionLimited) return "동시 연결 상한을 넘었습니다. 2분 안에 다시 연결을 시도합니다. 열어 둔 다른 탭이 많으면 닫아 주세요.";
  return canOrder ? "주문은 할 수 있습니다. 호가주문창의 호가는 1초마다 새로 받습니다." : "화면에는 마지막 값이 보입니다.";
}

export function realtimeAlert(stops: ConfirmedStops, situation: RealtimeSituation): ShellAlert {
  return {
    id: "realtime",
    tone: "warning",
    label: REALTIME_STOPPED_LABEL,
    title: "실시간 시세가 멈췄습니다",
    text: realtimeStopText(stops, situation),
    meta: null,
    symbols: stoppedSymbols(stops.symbols),
    reconnecting: true,
    action: null,
  };
}

export const ordersAlert = (stopped: readonly SymbolCode[]): ShellAlert => ({
  id: "orders",
  tone: "danger",
  label: ORDERS_BLOCKED_LABEL,
  title: "호가가 멈춰 새 주문을 막았습니다",
  text: "호가를 다시 받으면 바로 풀립니다. 주문 취소는 막지 않습니다.",
  meta: null,
  symbols: stoppedSymbols(stopped),
  reconnecting: true,
  action: null,
});

export const ipAlert = (stopped: readonly SymbolCode[], realtimeRunning = false): ShellAlert => ({
  ...QUIET,
  id: "ip",
  tone: "danger",
  label: IP_NEEDED_LABEL,
  title: "이 PC의 IP가 등록되지 않았습니다",
  text: realtimeRunning
    ? "허용 IP가 등록되지 않은 증권사 계좌는 연결할 수 없습니다."
    : "실시간 시세가 멈췄고 주문도 할 수 없습니다.",
  symbols: stoppedSymbols(stopped),
});

export function keyAlert(rejectedKeyIds: readonly string[], stopped: readonly SymbolCode[]): ShellAlert {
  const [onlyKey, ...others] = rejectedKeyIds;
  return {
    ...QUIET,
    id: "key",
    tone: "danger",
    label: KEY_CHECK_LABEL,
    title: "증권사 키를 확인해야 합니다",
    text: `증권사가 받지 않는 키가 ${rejectedKeyIds.length}개 있습니다. 이 키로는 실시간 시세와 주문을 쓸 수 없습니다.`,
    symbols: stoppedSymbols(stopped),
    action: {
      label: "키 설정 열기",
      run: () => openSystemSettings(onlyKey !== undefined && others.length === 0 ? { kind: "account", keyId: onlyKey } : "kiwoom"),
      closeOnRun: true,
    },
  };
}

export const deviceAlert = (item: NewDevice): ShellAlert => ({
  ...QUIET,
  id: "device",
  tone: "danger",
  label: NEW_DEVICE_LABEL,
  title: item.refusal === null ? "새 기기에서 키를 내려받았습니다" : "지금 할 일",
  text: "",
});

export const accountSwitchedAlert = (dismiss: () => void): ShellAlert => ({
  ...QUIET,
  id: "account",
  tone: "warning",
  label: ACCOUNT_SWITCHED_LABEL,
  title: "다른 계정으로 로그인했습니다",
  text: "이 탭은 앞 계정의 화면이어서 지금 계정의 화면으로 다시 열었습니다. 앞 계정의 화면에서 바꾼 것은 지금 계정에 저장하지 않습니다.",
  action: { label: "확인", run: dismiss, closeOnRun: true },
});

export const slowAlert = (notice: string): ShellAlert => ({
  ...QUIET,
  id: "slow",
  tone: "warning",
  label: SLOW_NOTICE_LABEL,
  title: "시세 응답이 늦습니다",
  text: notice,
});

const UPDATE_COPY: Record<AppUpdateReason, { readonly title: string; readonly text: string }> = {
  feed: { title: "새 버전이 나왔습니다", text: "지금 화면으로는 일부 시세를 받지 못합니다. 새로 고침하면 다시 받습니다." },
  screen: { title: "화면 일부를 받지 못했습니다", text: "새 버전이 나왔거나 연결이 끊겼습니다. 새로 고침하면 다시 받습니다." },
};

export const updateAlert = (reason: AppUpdateReason): ShellAlert => ({
  ...QUIET,
  id: "update",
  tone: "warning",
  label: RELOAD_NEEDED_LABEL,
  ...UPDATE_COPY[reason],
  action: { label: "새로 고침", run: () => location.reload() },
});

export interface OverflowAlertInput {
  readonly used: number;
  readonly keyCount: number;
  readonly overflowCodes: readonly SymbolCode[];
}

export function overflowAlert({ used, keyCount, overflowCodes }: OverflowAlertInput): ShellAlert {
  return {
    id: "overflow",
    tone: "warning",
    label: `실시간으로 못 보는 종목 ${overflowCodes.length}`,
    title: `실시간으로 못 보는 종목 ${overflowCodes.length}개`,
    text: seatOverflowText(keyCount),
    meta: seatUsageText(used, keyCount),
    symbols: { label: `실시간으로 못 보는 종목 ${overflowCodes.length}개`, codes: overflowCodes, showTime: false },
    reconnecting: false,
    action: { label: CONNECT_ACCOUNT_ACTION, run: () => openSystemSettings("kiwoom"), closeOnRun: true },
  };
}

function useRejectedKeyIds(): readonly string[] {
  const keys = useKeyPresenceStore((state) => state.keys);
  return useMemo(() => keys.filter((key) => ["rejected", "lost"].includes(conditionOfKey(key))).map((key) => key.id), [keys]);
}

function useFeedAlert(connectionAlerted: boolean): ShellAlert | null {
  const stops = useRealtimeStopsStore((s) => s.confirmed);
  const blockedBooks = useRealtimeStopsStore((s) => s.blockedBooks);
  const publicMode = usePublicMode();
  const visitor = useIsVisitor();
  const keyUser = useKeyPresenceStore(expectsDirectFeed);
  const directUsable = useDirectUsable();
  const ipNeeded = useIpRegistrationNeeded();
  const rejectedKeyIds = useRejectedKeyIds();
  const browserOffline = useBrowserOffline();
  return useMemo(() => {
    const stopped = [...new Set([...blockedBooks.values(), ...stops.symbols])].sort();
    if (visitor) return !hasStops(stops) || connectionAlerted || stops.connectionLimited ? null : realtimeAlert(stops, { browserOffline, canOrder: false });
    if (ipNeeded && !directUsable) return ipAlert(stopped);
    if (blockedBooks.size > 0) return ordersAlert(stopped);
    if (ipNeeded) return ipAlert(stopped, true);
    if (rejectedKeyIds.length > 0) return keyAlert(rejectedKeyIds, stopped);
    if (!hasStops(stops) || connectionAlerted) return null;
    return realtimeAlert(stops, { browserOffline, canOrder: !publicMode || keyUser });
  }, [stops, blockedBooks, ipNeeded, directUsable, rejectedKeyIds, connectionAlerted, browserOffline, publicMode, keyUser, visitor]);
}

function useConnectionAlert(): ShellAlert | null {
  const stopped = useKiwoomStore((s) => s.stopped);
  const publicMode = usePublicMode();
  const view = useConnectionView();
  const { restart } = useConnectKiwoom();
  if (stopped) {
    return {
      ...QUIET,
      id: "stopped",
      tone: "danger",
      label: "시세 조회 멈춤",
      title: "시세 조회가 멈췄습니다",
      text: stopped,
      action: { label: "시스템 설정 열기", run: () => openSystemSettings("kiwoom"), closeOnRun: true },
    };
  }
  if (publicMode || view.tone !== "red") return null;
  const headline = shortConnectionText(view);
  return {
    ...QUIET,
    id: "connection",
    tone: "danger",
    label: headline,
    title: headline,
    text: view.text.startsWith(`${headline}: `) ? view.text.slice(headline.length + 2) : view.text,
    action: view.action?.kind === "restart" ? { label: view.action.label, run: restart } : null,
  };
}

function useOutageAlert(): ShellAlert | null {
  const outage = useOutageStore((s) => s.outage);
  const flowing = useRealtimeFlowing();
  const now = useServerTime("minute");
  if (!outage) return null;
  const headline = flowing ? "일부 조회 지연" : "시세 조회 지연";
  return { ...QUIET, id: "outage", tone: "warning", label: headline, title: headline, text: `${outageBannerText(outage, flowing)} ${outageBannerDetail(outage, now, flowing)}` };
}

function useSlowAlert(): ShellAlert | null {
  const stopped = useKiwoomStore((s) => s.stopped);
  const notice = useKiwoomStore((s) => s.notice);
  if (stopped || notice === null) return null;
  return slowAlert(notice);
}

function useSaveAlert(): ShellAlert | null {
  const { indicator, offline } = useSaveView();
  if (offline) {
    return {
      ...QUIET,
      id: "offline",
      tone: "warning",
      label: "저장 안 됨",
      title: "기본 화면으로 열었습니다",
      text: `서버에 닿지 못했습니다. 바꾼 것은 저장되지 않습니다. ${offline}`,
      action: { label: "다시 불러오기", run: () => location.reload() },
    };
  }
  const failure = saveFailureText(indicator);
  if (failure === null) return null;
  return {
    ...QUIET,
    id: "save",
    tone: "warning",
    label: SAVE_FAILED_LABEL,
    title: "바꾼 내용을 저장하지 못했습니다",
    text: failure,
    action: indicator.kind === "failed" ? { label: "다시 저장", run: retryAll } : null,
  };
}

function useOverflowAlert(): ShellAlert | null {
  const enabled = readDirectEnabled();
  const usable = useDirectUsable();
  const keyCount = useKeyPresenceStore((state) => state.keys.filter(countsAsSeatKey).length);
  const used = useKeyPresenceStore((state) => state.seats.size);
  const overflow = useKeyPresenceStore((state) => state.overflow);
  const overflowCodes = useMemo(() => [...overflow].sort(), [overflow]);
  return useMemo(() => {
    if (!enabled || !usable || keyCount === 0 || overflowCodes.length === 0) return null;
    return overflowAlert({ used, keyCount, overflowCodes });
  }, [enabled, usable, keyCount, used, overflowCodes]);
}

const URGENCY: readonly ShellAlertId[] = ["orders", "device", "account", "ip", "key", "stopped", "connection", "offline", "update", "realtime", "outage", "slow", "save", "overflow"];

export const byUrgency = (alerts: readonly (ShellAlert | null)[]): readonly ShellAlert[] =>
  alerts.filter((alert) => alert !== null).sort((a, b) => URGENCY.indexOf(a.id) - URGENCY.indexOf(b.id));

export function useShellAlerts(): readonly ShellAlert[] {
  const connection = useConnectionAlert();
  const feed = useFeedAlert(connection !== null);
  const outage = useOutageAlert();
  const slow = useSlowAlert();
  const save = useSaveAlert();
  const overflow = useOverflowAlert();
  const newDevice = useNewDevice();
  const updateReason = useAppUpdateStore((s) => s.reason);
  const { noticed, dismiss } = useAccountSwitchStore();
  return byUrgency([noticed ? accountSwitchedAlert(dismiss) : null, updateReason === null ? null : updateAlert(updateReason), newDevice === null ? null : deviceAlert(newDevice), connection, feed, outage, slow, save, overflow]);
}
