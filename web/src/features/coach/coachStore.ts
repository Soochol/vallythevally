import { create } from "zustand";
import { withCoachState } from "../../persist/uiState";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { layoutMenu, useLayoutMenuPresentation } from "../layouts/presentation";
import {
  IDLE_COACH_STATE,
  reduceCoachTour,
  startCoachTour,
  type CoachEffect,
  type CoachEvent,
  type CoachTourState,
} from "./tour";

export function markCoachDone(): void {
  useUiStore.setState((state) => {
    const nextExtra = withCoachState(state.extra, "done");
    if (nextExtra === state.extra) return state;
    return { extra: nextExtra, revision: state.revision + 1 };
  });
}

function runCoachEffects(effects: readonly CoachEffect[]): void {
  for (const effect of effects) {
    if (effect.kind === "persist_done") {
      markCoachDone();
    } else if (effect.kind === "open_kiwoom") {
      useSelectionStore.getState().openSystemSettings("kiwoom");
    }
  }
}

interface CoachStore {
  readonly state: CoachTourState;
  readonly replayPending: boolean;
  startAuto(): void;
  startReplay(): void;
  requestReplay(): void;
  cancelPendingReplay(): void;
  dispatch(event: CoachEvent): void;
  reset(): void;
}

export const useCoachStore = create<CoachStore>()((set, get) => ({
  state: IDLE_COACH_STATE,
  replayPending: false,
  startAuto: () => {
    if (get().state.kind !== "idle" || get().replayPending) return;
    set({ state: startCoachTour("auto") });
  },
  startReplay: () => {
    if (useSelectionStore.getState().dialog !== null) {
      useSelectionStore.getState().closeDialog();
    }
    set({ state: startCoachTour("replay"), replayPending: false });
  },
  requestReplay: () => {
    if (useSelectionStore.getState().dialog !== null) {
      useSelectionStore.getState().closeDialog();
    }
    set({ replayPending: true });
  },
  cancelPendingReplay: () => {
    if (!get().replayPending) return;
    set({ replayPending: false });
  },
  dispatch: (event) => {
    const prev = get().state;
    const { state, effects } = reduceCoachTour(prev, event);
    if (state !== prev) set({ state });
    if (prev.kind === "active" && prev.menuOpen && (state.kind !== "active" || state.index !== prev.index)) {
      if (useLayoutMenuPresentation.getState().surface.kind === "menu") {
        layoutMenu.dismissMenu();
      }
    }
    runCoachEffects(effects);
  },
  reset: () => set({ state: IDLE_COACH_STATE, replayPending: false }),
}));
