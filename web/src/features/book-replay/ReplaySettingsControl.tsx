import { type KeyboardEvent as ReactKeyboardEvent, useLayoutEffect, useRef, useState } from "react";
import { type ActiveTickReplayState, useTickReplayStore } from "../../stores/tickReplay";
import { ChevronIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import {
  type PlaybackMode,
  TICK_REPLAY_RATES,
  WORKSPACE_TIME_SPEEDS,
} from "../../replay/replayEngine";
import { Chip } from "../ui/Chip";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import {
  hasActiveReplayOption,
  speedChipLabel,
  TICK_FILTER_OPTIONS,
  usePlaybackControls,
} from "./replayControls";
import { useWheelStep } from "./useWheelStep";

const PLAYBACK_KIND_OPTIONS: readonly SegmentedOption<PlaybackMode["kind"]>[] = [
  { value: "time", label: "시간 기준" },
  { value: "tick", label: "틱 기준" },
];

export interface ReplaySettingsControlProps {
  readonly active: ActiveTickReplayState | null;
  readonly open: boolean;
}

export function ReplaySettingsControl({ active, open }: ReplaySettingsControlProps) {
  const { prefs, mode } = usePlaybackControls(active);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [prevOpen, setPrevOpen] = useState(open);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const modeSwitchRef = useRef<HTMLDivElement>(null);
  const prevKindRef = useRef(prefs.kind);

  if (prevOpen !== open) {
    setPrevOpen(open);
    if (!open && settingsOpen) {
      setSettingsOpen(false);
    }
  }

  useWheelStep(triggerRef, (delta) => {
    useTickReplayStore.getState().stepPlaybackSpeed(delta);
  });

  const popoverOpen = open && settingsOpen;

  useLayoutEffect(() => {
    const prevKind = prevKindRef.current;
    prevKindRef.current = prefs.kind;
    if (!popoverOpen || prevKind === prefs.kind) return;
    const panel = popoverRef.current;
    if (!panel || panel.contains(document.activeElement)) return;
    const target =
      modeSwitchRef.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')
      ?? panel;
    target.focus({ preventScroll: true });
  }, [popoverOpen, prefs.kind]);
  const label = speedChipLabel(mode);
  const engine = active?.engine ?? null;
  const hasActiveOption = hasActiveReplayOption(prefs);

  const onPopoverKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (
      event.defaultPrevented
      || event.nativeEvent.isComposing
      || event.ctrlKey
      || event.metaKey
      || event.altKey
      || event.shiftKey
    ) {
      return;
    }
    if (event.code === "KeyM" || event.key === "m" || event.key === "M") {
      event.preventDefault();
      useTickReplayStore.getState().togglePlaybackKind();
    }
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="replay-speed-trigger"
        data-testid="tick-replay-speed-trigger"
        aria-haspopup="dialog"
        aria-expanded={popoverOpen}
        aria-label={`재생 설정 (${label})`}
        title="클릭: 재생 설정 · 휠: 배속 조절"
        onClick={() => setSettingsOpen((prev) => !prev)}
      >
        <output data-testid="tick-replay-speed-value">{label}</output>
        {hasActiveOption && (
          <span className="replay-opt-dot" data-testid="tick-replay-option-dot" aria-hidden="true" />
        )}
        <ChevronIcon size={11} />
      </button>
      {popoverOpen && (
        <Popover
          panelRef={popoverRef}
          anchor={triggerRef}
          follow
          placement="bottom"
          role="dialog"
          aria-label="재생 설정"
          data-testid="tick-replay-settings-popover"
          className="topbar-popover replay-settings-popover"
          onKeyDown={onPopoverKeyDown}
          onClose={() => setSettingsOpen(false)}
        >
          <div className="replay-pop-sec">
            <div className="replay-pop-head">
              <span>재생 방식</span>
              <kbd>M</kbd>
            </div>
            <div ref={modeSwitchRef} data-testid="tick-replay-mode-switch">
              <Segmented
                label="재생 방식"
                options={PLAYBACK_KIND_OPTIONS}
                value={prefs.kind}
                onChange={(kind) => useTickReplayStore.getState().setPlaybackKind(kind)}
                size="sm"
                variant="boxed"
                className="replay-pop-seg"
              />
            </div>
          </div>

          <div className="replay-pop-sec">
            <div className="replay-pop-head">
              <span>{prefs.kind === "time" ? "시간 배속" : "초당 틱 속도"}</span>
              <span>칩 위 휠</span>
            </div>
            <div className="replay-pop-grid">
              {prefs.kind === "time"
                ? WORKSPACE_TIME_SPEEDS.map((speed) => (
                  <Chip
                    key={speed}
                    size="xs"
                    pressed={prefs.timeSpeed === speed}
                    className="replay-pop-speed-chip"
                    onPressedChange={() => useTickReplayStore.getState().setTimeSpeed(speed)}
                  >
                    {`${speed}x`}
                  </Chip>
                ))
                : TICK_REPLAY_RATES.map((rate) => (
                  <Chip
                    key={rate}
                    size="xs"
                    pressed={prefs.tickRateHz === rate}
                    className="replay-pop-speed-chip"
                    onPressedChange={() => useTickReplayStore.getState().setTickRate(rate)}
                  >
                    {`${rate}틱/s`}
                  </Chip>
                ))}
            </div>
          </div>

          {prefs.kind === "time" ? (
            <div className="replay-pop-sec">
              <div className="replay-pop-head">
                <span>시간 옵션</span>
              </div>
              <Chip
                pressed={prefs.skipIdleMs !== null}
                data-testid="tick-replay-skip-idle"
                className="replay-pop-toggle"
                onPressedChange={() => useTickReplayStore.getState().toggleSkipIdle()}
              >
                <span>빈 구간 건너뛰기 (2초+)</span>
                <span>{prefs.skipIdleMs !== null ? "켬" : "끔"}</span>
              </Chip>
            </div>
          ) : (
            <div className="replay-pop-sec">
              <div className="replay-pop-head">
                <span>틱 이벤트 필터</span>
              </div>
              <div data-testid="tick-replay-filter">
                <Segmented
                  label="틱 필터"
                  options={TICK_FILTER_OPTIONS}
                  value={prefs.tickFilter}
                  onChange={(filter) => useTickReplayStore.getState().setTickFilter(filter)}
                  size="sm"
                  variant="boxed"
                  className="replay-pop-seg"
                />
              </div>
            </div>
          )}

          <div className="replay-pop-sec">
            <div className="replay-pop-head">
              <span>틱 한 칸 이동</span>
            </div>
            <div className="replay-pop-steps">
              <button
                type="button"
                className="ui-chip replay-pop-step-btn"
                data-size="xs"
                data-testid="tick-replay-pop-step-prev"
                disabled={engine === null}
                onClick={() => engine?.stepTick(-1)}
              >
                ‹ 이전 틱
              </button>
              <button
                type="button"
                className="ui-chip replay-pop-step-btn"
                data-size="xs"
                data-testid="tick-replay-pop-step-next"
                disabled={engine === null}
                onClick={() => engine?.stepTick(1)}
              >
                다음 틱 ›
              </button>
            </div>
          </div>

          <div className="replay-pop-keys">
            <span><kbd>Esc</kbd> 팝오버 닫기</span>
            <span className="replay-pop-keys-note">닫은 뒤 Space 재생 · ↑↓ 배속 · ←→ 틱</span>
          </div>
        </Popover>
      )}
    </>
  );
}
