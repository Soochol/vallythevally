import { useEffect } from "react";
import { create } from "zustand";
import type { AccountStatus } from "../../api/generated/AccountStatus";
import { usePublicMode } from "../../public-mode/serverMode";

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

function takeLoginMarker(keep: boolean): boolean {
  try {
    const marked = sessionStorage.getItem(LOGIN_MARKER) !== null;
    if (marked && !keep) sessionStorage.removeItem(LOGIN_MARKER);
    return marked;
  } catch {
    return false;
  }
}

export type LoginReturn = "open" | "wait" | "none";

export function loginReturn(status: AccountStatus, marked: boolean, publicMode = false): LoginReturn {
  if (!marked || publicMode) return "none";
  if (status.state === "signed_in") return "open";
  return status.state === "owner_mismatch" ? "wait" : "none";
}

export const needsChoice = (status: AccountStatus | null): boolean => status?.state === "signed_in" && status.sync.state === "needs_choice";

export const wizardVisible = (status: AccountStatus | null, open: boolean): boolean => status?.state === "signed_in" && (open || needsChoice(status));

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
  const choosing = needsChoice(status);
  useEffect(() => {
    if (!status || startedInThisDocument) return;
    const marked = takeLoginMarker(!publicMode && status.state === "owner_mismatch");
    if (loginReturn(status, marked, publicMode) === "open") show();
  }, [state, publicMode, show]);
  useEffect(() => {
    if (choosing) show();
  }, [choosing, show]);
}
