import { useEffect } from "react";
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

export type LoginReturn = "open" | "none";

export function loginReturn(status: AccountStatus, marked: boolean, publicMode = false): LoginReturn {
  if (!marked || publicMode) return "none";
  return status.state === "signed_in" ? "open" : "none";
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

export function useWizardOpening(status: AccountStatus | null): void {
  const show = useWizardStore((s) => s.show);
  const publicMode = usePublicMode();
  const state = status?.state;
  useEffect(() => {
    if (!status || startedInThisDocument) return;
    const marked = takeLoginMarker();
    if (loginReturn(status, marked, publicMode) === "open") show();
  }, [state, publicMode, show]);
}
