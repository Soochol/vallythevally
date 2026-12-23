import { useEffect, useRef } from "react";
import type { AccountStatus } from "../api/accountTypes";
import { usePublicMode } from "../api/serverMode";

const LOGIN_MARKER = "vv.login-started";

let startedInThisDocument = false;

export function markLoginStarted(): void {
  startedInThisDocument = true;
  try {
    sessionStorage.setItem(LOGIN_MARKER, "1");
  } catch {
    return;
  }
}

function takeLoginMarker(): boolean {
  try {
    const marked = sessionStorage.getItem(LOGIN_MARKER) !== null;
    if (marked) sessionStorage.removeItem(LOGIN_MARKER);
    return marked;
  } catch {
    return false;
  }
}

interface LoginReturnScene {
  readonly marked: boolean;
  readonly publicMode: boolean;
  readonly desktop: boolean;
}

export const returnsHome = (status: AccountStatus, { marked, publicMode, desktop }: LoginReturnScene): boolean =>
  marked && status.state === "signed_in" && publicMode && desktop;

export interface LoginReturnOptions {
  readonly desktop: () => boolean;
  readonly onHome: () => void;
}

export function useLoginReturn(status: AccountStatus | null, options: LoginReturnOptions): void {
  const publicMode = usePublicMode();
  const state = status?.state;
  const latest = useRef(options);
  latest.current = options;
  useEffect(() => {
    if (!status || startedInThisDocument) return;
    if (returnsHome(status, { marked: takeLoginMarker(), publicMode, desktop: latest.current.desktop() })) latest.current.onHome();
  }, [state, publicMode]);
}
