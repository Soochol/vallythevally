import { useEffect, useRef } from "react";
import { bookReplayAvailable, useBookReplayAccess } from "../../api/bookReplay";
import { useSymbolInfo } from "../../api/queries";
import { clearActiveWindow } from "../../stores/activeWindow";
import { exitActiveReplay, useTickReplayStore } from "../../stores/tickReplay";
import { useBookReplayPref, useUiStore } from "../../stores/ui";
import { ClockIcon } from "../../ui/icons";
import { hasBlockingLayer } from "../../ui/topLayer";
import { useExploreReplayTarget } from "../tick-replay/useExploreReplayTarget";
import type { ReplayBarState } from "./replayControls";
import { ReplayDesktopBar } from "./TickReplayToolbar";

export type ReplayToolbarMode = "idle" | "explore" | "tick";

export interface ReplayMorphProps {
  readonly mode?: ReplayToolbarMode | null;
}

export function useReplayToolbarMode(): ReplayToolbarMode | null {
  const access = useBookReplayAccess();
  const bookEnabled = useBookReplayPref();
  const tickActive = useTickReplayStore((state) => state.state.kind === "active");
  if (!bookReplayAvailable(access)) return null;
  return tickActive ? "tick" : bookEnabled ? "explore" : "idle";
}

export function ReplayMorph({ mode: modeProp }: ReplayMorphProps) {
  const storeMode = useReplayToolbarMode();
  const mode = modeProp !== undefined ? modeProp : storeMode;
  const setBookReplay = useUiStore((state) => state.setBookReplay);
  const tickState = useTickReplayStore((state) => state.state);
  const activeTick = tickState.kind === "active" ? tickState : null;
  const tickSymbolInfo = useSymbolInfo(activeTick ? activeTick.target.symbol : "").data;
  const tickSymbolName = activeTick ? (tickSymbolInfo?.name ?? activeTick.target.symbol) : "";
  const expanded = mode === "explore" || mode === "tick";
  const target = useExploreReplayTarget(mode === "explore");
  const idleBtnRef = useRef<HTMLButtonElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const prevModeRef = useRef<ReplayToolbarMode | null>(mode);

  useEffect(() => {
    const prevMode = prevModeRef.current;
    prevModeRef.current = mode;
    if (prevMode === null || mode === null || prevMode === mode) return;
    if (mode === "explore" || mode === "tick") {
      const activeEl = document.activeElement;
      const insideOpenOverlay =
        hasBlockingLayer()
        || (activeEl instanceof Element
          && activeEl.closest('[role="dialog"], [role="alertdialog"], [popover]') !== null);
      if (!insideOpenOverlay && toolbarRef.current && toolbarRef.current.getClientRects().length > 0) {
        toolbarRef.current.focus({ preventScroll: true });
      }
    } else if (prevMode === "explore" || prevMode === "tick") {
      if (idleBtnRef.current && idleBtnRef.current.getClientRects().length > 0) {
        idleBtnRef.current.focus({ preventScroll: true });
      }
    }
  }, [mode]);

  if (mode === null) return null;

  const toggle = () => {
    if (mode === "idle") {
      setBookReplay(true);
    } else {
      exitActiveReplay();
    }
  };

  const barState: ReplayBarState =
    mode === "tick" && activeTick !== null
      ? { mode: "tick", active: activeTick, symbolName: tickSymbolName }
      : { mode: "explore", target };

  return (
    <div className="replay-morph" data-mode={mode} onPointerDown={clearActiveWindow}>
      <button
        ref={idleBtnRef}
        type="button"
        className="replay-morph-idle"
        aria-label="호가 복기"
        aria-pressed={false}
        aria-hidden={expanded || undefined}
        tabIndex={expanded ? -1 : 0}
        data-replay-mode={mode}
        title="호가 복기"
        onClick={toggle}
      >
        <ClockIcon size={16} />
        <span className="topbar-label-xl">호가 복기</span>
      </button>
      <div
        ref={toolbarRef}
        className="replay-morph-bar"
        role="toolbar"
        aria-label="호가 복기 툴바"
        data-mode={mode}
        aria-hidden={!expanded || undefined}
        inert={!expanded}
        tabIndex={-1}
      >
        <div className="replay-layer">
          <ReplayDesktopBar
            state={barState}
            open={expanded}
            onSwitchToExplore={() => useTickReplayStore.getState().returnToExplore()}
            onExit={exitActiveReplay}
          />
        </div>
      </div>
    </div>
  );
}
