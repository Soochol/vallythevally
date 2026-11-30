import { useEffect, useRef } from "react";
import { bookReplayAvailable, useBookReplayAccess } from "../../api/bookReplay";
import { useSymbolInfo } from "../../api/queries";
import { exitActiveReplay, useTickReplayStore } from "../../stores/tickReplay";
import { useBookReplayPref, useUiStore } from "../../stores/ui";
import { ClockIcon, CloseIcon, PlayIcon } from "../icons";
import { type ExploreReplayTarget, useExploreReplayTarget } from "../tick-replay/useExploreReplayTarget";
import { TickReplayDesktopLayer } from "./TickReplayToolbar";

export type ReplayToolbarMode = "idle" | "explore" | "tick";

export interface ExploreReplayLayerProps {
  readonly target: ExploreReplayTarget;
  readonly onExit: () => void;
  readonly variant: "desktop" | "phone";
}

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

export function ExploreReplayLayer({ target, onExit, variant }: ExploreReplayLayerProps) {
  if (variant === "phone") {
    return (
      <>
        <span className="replay-dot" aria-hidden="true" />
        {target.symbolName !== null ? (
          <>
            <span className="replay-sym" data-testid="explore-replay-symbol">{target.symbolName}</span>
            {target.barTimeText !== null && (
              <span className="replay-time" data-testid="explore-replay-time">{target.barTimeText}</span>
            )}
            {!target.canStartTick && target.statusNote && (
              <span className="replay-status" data-testid="explore-replay-status">{target.statusNote}</span>
            )}
          </>
        ) : (
          <span className="replay-guide" data-testid="explore-replay-guide">차트를 눌러 가리키기</span>
        )}
        <span className="replay-fill" aria-hidden="true" />
        <button
          type="button"
          className="replay-cta"
          data-testid="explore-replay-start-tick"
          disabled={!target.canStartTick}
          title={target.canStartTick ? "가리킨 봉 시각부터 틱 재생" : target.startDisabledReason}
          onClick={target.startTick}
        >
          <PlayIcon size={9} />
          <span>여기서 재생</span>
        </button>
        <button
          type="button"
          className="replay-btn replay-btn-icon replay-exit"
          data-testid="explore-replay-exit"
          aria-label="실시간 복귀"
          title="실시간 복귀"
          onClick={onExit}
        >
          <CloseIcon size={13} />
        </button>
      </>
    );
  }

  return (
    <>
      <span className="replay-dot" aria-hidden="true" />
      <span className="replay-label replay-w-xl">복기 탐색</span>
      <span className="replay-sep replay-w-xl" aria-hidden="true" />
      {target.symbolName !== null ? (
        <>
          <span className="replay-sym" data-testid="explore-replay-symbol">{target.symbolName}</span>
          {target.barTimeText !== null && (
            <span className="replay-time replay-w-lg" data-testid="explore-replay-time">{target.barTimeText}</span>
          )}
          {!target.canStartTick && target.statusNote && (
            <span className="replay-status" data-testid="explore-replay-status">{target.statusNote}</span>
          )}
        </>
      ) : (
        <span className="replay-guide" data-testid="explore-replay-guide">차트 가리키기</span>
      )}
      <span className="replay-fill" aria-hidden="true" />
      <button
        type="button"
        className="replay-cta"
        data-testid="explore-replay-start-tick"
        disabled={!target.canStartTick}
        title={target.canStartTick ? "가리킨 봉 시각부터 틱 재생 (Space)" : target.startDisabledReason}
        onClick={target.startTick}
      >
        <PlayIcon size={9} />
        <kbd className="replay-kbd">Space</kbd>{" "}
        <span className="replay-w-lg">여기서 틱 재생</span>
      </button>
      <span className="replay-sep" aria-hidden="true" />
      <kbd className="replay-kbd replay-w-xl" aria-hidden="true">Esc</kbd>
      <button
        type="button"
        className="replay-btn replay-btn-icon replay-exit"
        data-testid="explore-replay-exit"
        aria-label="실시간 복귀"
        title="실시간 복귀 (Esc)"
        onClick={onExit}
      >
        <CloseIcon size={13} />
      </button>
    </>
  );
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
      if (toolbarRef.current && toolbarRef.current.getClientRects().length > 0) {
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

  return (
    <div className="replay-morph" data-mode={mode}>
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
        <div
          className="replay-layer replay-layer-explore"
          aria-hidden={mode !== "explore" || undefined}
          inert={mode !== "explore"}
        >
          <ExploreReplayLayer target={target} onExit={exitActiveReplay} variant="desktop" />
        </div>
        <div
          className="replay-layer replay-layer-tick"
          aria-hidden={mode !== "tick" || undefined}
          inert={mode !== "tick"}
        >
          {activeTick !== null && (
            <TickReplayDesktopLayer
              active={activeTick}
              symbolName={tickSymbolName}
              onSwitchToExplore={() => useTickReplayStore.getState().returnToExplore()}
              onExit={exitActiveReplay}
            />
          )}
        </div>
      </div>
    </div>
  );
}
