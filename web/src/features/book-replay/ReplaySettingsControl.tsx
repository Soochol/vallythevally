import { type KeyboardEvent as ReactKeyboardEvent, useLayoutEffect, useRef, useState } from "react";
import { type ReplayScopeKey, useReplayStore } from "../../stores/replay";
import { useReplayFutureBars, useUiStore } from "../../stores/ui";
import type { ReplayFutureBarsMode } from "../../persist/uiState";
import { ChevronIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import {
  type PlaybackMode,
  TICK_REPLAY_RATES,
  WORKSPACE_TIME_SPEEDS,
} from "../../replay/replayEngine";
import { PopGroup, PopRow, PopSwitchRow, PopoverFrame } from "../overlay/PopoverFrame";
import { Chip } from "../ui/Chip";
import { Kbd } from "../ui/Kbd";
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

const FUTURE_BARS_OPTIONS: readonly SegmentedOption<ReplayFutureBarsMode>[] = [
  { value: "dim", label: "흐리게" },
  { value: "hide", label: "숨김" },
];

export interface ReplaySettingsControlProps {
  readonly replayKey: ReplayScopeKey;
  readonly open?: boolean;
}

export function ReplaySettingsControl({ replayKey, open = true }: ReplaySettingsControlProps) {
  const { prefs, mode } = usePlaybackControls(replayKey);
  const futureBars = useReplayFutureBars();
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
    useReplayStore.getState().stepPlaybackSpeed(replayKey, delta);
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
      useReplayStore.getState().togglePlaybackKind(replayKey);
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
          solid
          role="dialog"
          aria-label="재생 설정"
          data-testid="tick-replay-settings-popover"
          className="replay-settings-popover"
          onKeyDown={onPopoverKeyDown}
          onClose={() => setSettingsOpen(false)}
        >
          <PopoverFrame
            head={{ title: "재생 설정" }}
            footer={(
              <div className="replay-pop-keys">
                <span><Kbd>Esc</Kbd> 팝오버 닫기</span>
                <span className="replay-pop-keys-note">닫은 뒤 Space 재생 · ↑↓ 배속 · ←→ 틱</span>
              </div>
            )}
          >
            <PopGroup label={<span className="replay-pop-label"><span>재생 방식</span><Kbd>M</Kbd></span>}>
              <div ref={modeSwitchRef} data-testid="tick-replay-mode-switch">
                <Segmented
                  label="재생 방식"
                  options={PLAYBACK_KIND_OPTIONS}
                  value={prefs.kind}
                  onChange={(kind) => useReplayStore.getState().setPlaybackKind(replayKey, kind)}
                  size="sm"
                  variant="plain"
                  className="replay-pop-seg"
                />
              </div>
            </PopGroup>

            <PopGroup label={<span className="replay-pop-label"><span>{prefs.kind === "time" ? "시간 배속" : "초당 틱 속도"}</span><span>칩 위 휠</span></span>}>
              <div className="replay-pop-grid">
                {prefs.kind === "time"
                  ? WORKSPACE_TIME_SPEEDS.map((speed) => (
                    <Chip
                      key={speed}
                      size="xs"
                      pressed={prefs.timeSpeed === speed}
                      className="replay-pop-speed-chip"
                      onPressedChange={() => useReplayStore.getState().setTimeSpeed(replayKey, speed)}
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
                      onPressedChange={() => useReplayStore.getState().setTickRate(replayKey, rate)}
                    >
                      {`${rate}틱/s`}
                    </Chip>
                  ))}
              </div>
            </PopGroup>

            {prefs.kind === "time" ? (
              <PopGroup label="시간 옵션">
                <PopSwitchRow
                  label="빈 구간 건너뛰기 (2초+)"
                  checked={prefs.skipIdleMs !== null}
                  testId="tick-replay-skip-idle"
                  onChange={() => useReplayStore.getState().toggleSkipIdle(replayKey)}
                />
              </PopGroup>
            ) : (
              <PopGroup label="틱 이벤트 필터">
                <div data-testid="tick-replay-filter">
                  <Segmented
                    label="틱 필터"
                    options={TICK_FILTER_OPTIONS}
                    value={prefs.tickFilter}
                    onChange={(filter) => useReplayStore.getState().setTickFilter(replayKey, filter)}
                    size="sm"
                    variant="plain"
                    className="replay-pop-seg"
                  />
                </div>
              </PopGroup>
            )}

            <PopGroup label="차트">
              <PopRow label="재생 시각 뒤 봉">
                <div data-testid="tick-replay-future-bars">
                  <Segmented
                    label="재생 시각 뒤 봉"
                    options={FUTURE_BARS_OPTIONS}
                    value={futureBars}
                    onChange={(next) => useUiStore.getState().setReplayFutureBars(next)}
                    size="sm"
                    variant="plain"
                  />
                </div>
              </PopRow>
            </PopGroup>
          </PopoverFrame>
        </Popover>
      )}
    </>
  );
}
