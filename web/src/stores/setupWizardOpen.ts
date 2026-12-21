import { useEffect, useRef } from "react";
import { create } from "zustand";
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

export type LoginReturn = "open" | "home" | "none";

export function loginReturn(status: AccountStatus, marked: boolean, publicMode = false, desktop = true): LoginReturn {
  if (!marked || status.state !== "signed_in") return "none";
  if (publicMode) return desktop ? "home" : "none";
  return "open";
}

export const wizardVisible = (status: AccountStatus | null, open: boolean): boolean =>
  open && (status?.state === "local_only" || status?.state === "signed_in");

interface WizardStore {
  open: boolean;
  show(): void;
  hide(): void;
}

export const useWizardStore = create<WizardStore>()((set) => ({
  open: false,
  show: () => set({ open: true }),
  hide: () => set({ open: false }),
}));

export function openKeyWizard(): void {
  useWizardStore.getState().show();
}

export interface WizardOpeningOptions {
  readonly desktop?: boolean | (() => boolean);
  readonly onHome?: () => void;
}

export function useWizardOpening(status: AccountStatus | null, options?: WizardOpeningOptions): void {
  const show = useWizardStore((s) => s.show);
  const publicMode = usePublicMode();
  const state = status?.state;
  const desktopRef = useRef(options?.desktop);
  desktopRef.current = options?.desktop;
  const onHomeRef = useRef(options?.onHome);
  onHomeRef.current = options?.onHome;
  useEffect(() => {
    if (!status || startedInThisDocument) return;
    const marked = takeLoginMarker();
    const rawDesktop = desktopRef.current;
    const isDesktop = typeof rawDesktop === "function" ? rawDesktop() : (rawDesktop ?? true);
    const action = loginReturn(status, marked, publicMode, isDesktop);
    if (action === "open") show();
    else if (action === "home") onHomeRef.current?.();
  }, [state, publicMode, show]);
}
