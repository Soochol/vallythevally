import { useEffect, useRef } from "react";
import type { AccountStatus } from "../api/accountTypes";
import { usePublicMode } from "../api/serverMode";
import { safeReturnTo } from "../lib/loginLink";
import { chartWindows, useLayoutStore } from "./layout";
import { isVisitor } from "./persist";
import { useSelectionStore } from "./selection";

const LOGIN_MARKER = "vv.login-started";
const LOGIN_AIM = "vv.login-aim";

let startedInThisDocument = false;
let aimedPath: string | null = null;

export function aimLoginAt(path: string | null): void {
  aimedPath = path;
}

export function rememberLoginAim(): void {
  try {
    if (aimedPath === null) sessionStorage.removeItem(LOGIN_AIM);
    else sessionStorage.setItem(LOGIN_AIM, aimedPath);
  } catch {
    return;
  }
}

export function recallLoginAim(): string | null {
  try {
    const stored = sessionStorage.getItem(LOGIN_AIM);
    return stored === null ? null : safeReturnTo(stored);
  } catch {
    return null;
  }
}

export function loginReturnTarget(): string {
  if (aimedPath !== null) return safeReturnTo(aimedPath);
  if (!isVisitor()) return safeReturnTo(window.location.pathname + window.location.search);
  const charts = chartWindows(useLayoutStore.getState().layout);
  const viewed = charts.find((chart) => chart.id === useSelectionStore.getState().activeCell) ?? charts[0]!;
  return `/chart?symbol=${encodeURIComponent(viewed.symbol)}`;
}

export function markLoginStarted(): void {
  startedInThisDocument = true;
  rememberLoginAim();
  try {
    sessionStorage.setItem(LOGIN_MARKER, isVisitor() || aimedPath !== null ? loginReturnTarget() : "/");
  } catch {
    return;
  }
}

function takeLoginMarker(): string | null {
  try {
    const marker = sessionStorage.getItem(LOGIN_MARKER);
    if (marker !== null) sessionStorage.removeItem(LOGIN_MARKER);
    return marker;
  } catch {
    return null;
  }
}

interface LoginReturnScene {
  readonly marker: string | null;
  readonly publicMode: boolean;
  readonly desktop: boolean;
}

export const loginReturnPath = (status: AccountStatus, { marker, publicMode, desktop }: LoginReturnScene): string | null =>
  marker !== null && status.state === "signed_in" && publicMode && desktop ? safeReturnTo(marker) : null;

export interface LoginReturnOptions {
  readonly desktop: () => boolean;
  readonly onReturn: (path: string) => void;
}

export function useLoginReturn(status: AccountStatus | null, options: LoginReturnOptions): void {
  const publicMode = usePublicMode();
  const state = status?.state;
  const latest = useRef(options);
  latest.current = options;
  useEffect(() => {
    if (!status || startedInThisDocument) return;
    const path = loginReturnPath(status, { marker: takeLoginMarker(), publicMode, desktop: latest.current.desktop() });
    if (path !== null) latest.current.onReturn(path);
  }, [state, publicMode]);
}
