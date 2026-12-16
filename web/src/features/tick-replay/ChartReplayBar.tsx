import {
  type KeyboardEvent as ReactKeyboardEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useSymbolInfo } from "../../api/queries";
import { formatReplayClock } from "../../replay/replayModel";
import { type ReplayScopeKey, useReplayStore } from "../../stores/replay";
import { CloseIcon, PauseIcon, PlayIcon, StepNextIcon, StepPrevIcon, TargetIcon } from "../../ui/icons";
import { closeReplay } from "../book-replay/useWindowReplayActions";
import { parseJumpClockSec } from "../book-replay/replayControls";
import { ReplaySettingsControl } from "../book-replay/ReplaySettingsControl";
import { REPLAY_ARCHIVE_TITLE } from "../book-replay/ReplayStrip";
import { ReplayTimeline } from "./ReplayTimeline";
import { type ChartReplayModel, useChartReplayModel } from "./useChartReplayModel";

const shortDate = (date: string): string => `${date.slice(4, 6)}/${date.slice(6, 8)}`;

function setText(el: HTMLElement | null, text: string): void {
  if (el !== null && el.textContent !== text) el.textContent = text;
}

function ReplayClock({ model }: { readonly model: ChartReplayModel }) {
  const { engine, day, currentSec, hint, mode } = model;
  const textRef = useRef<HTMLSpanElement>(null);
  const jumpRef = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState(false);
  const [jumpInput, setJumpInput] = useState("");
  const date = day.date;
  const datePrefix = date === null ? "" : `${shortDate(date)} `;

  useLayoutEffect(() => {
    const el = textRef.current;
    if (el === null) return;
    const paint = (sec: number) => {
      const whole = Math.floor(sec);
      setText(el, `${datePrefix}${formatReplayClock(whole, false)}`);
      el.dataset.second = String(whole);
    };
    if (engine !== null) return engine.subscribeFrame((frame) => paint(frame.cursorMs / 1_000));
    if (currentSec === null) {
      delete el.dataset.second;
      return;
    }
    paint(currentSec);
  }, [engine, currentSec, datePrefix, hint]);

  useEffect(() => {
    if (engine === null) setEditing(false);
  }, [engine]);

  useEffect(() => {
    if (!editing) return;
    jumpRef.current?.focus();
    jumpRef.current?.select();
  }, [editing]);

  const openJump = () => {
    if (mode !== "tick" || engine === null || editing || currentSec === null) return;
    setJumpInput(formatReplayClock(currentSec, false));
    setEditing(true);
  };

  const commitJump = () => {
    const sec = parseJumpClockSec(jumpInput);
    if (engine !== null && sec !== null) engine.seekSec(sec);
    setEditing(false);
  };

  const onJumpKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.key === "Enter") {
      event.preventDefault();
      commitJump();
    } else if (event.key === "Escape") {
      event.preventDefault();
      setEditing(false);
    }
  };

  return (
    <div
      className="chart-replay-time"
      data-editable={mode === "tick" && engine !== null ? "true" : undefined}
      data-gap={model.gap !== null ? "true" : undefined}
      title={model.gap !== null ? "수집이 끊긴 시각입니다" : "가리킨 봉이 끝난 순간의 호가"}
      onClick={openJump}
    >
      {hint !== null ? (
        <span className="chart-replay-hint" data-testid="chart-replay-hint">{hint}</span>
      ) : (
        <span ref={textRef} data-testid="tick-replay-clock" />
      )}
      {editing && (
        <input
          ref={jumpRef}
          type="text"
          className="chart-replay-jump"
          aria-label="시각 점프 (HH:MM:SS)"
          value={jumpInput}
          onChange={(event) => setJumpInput(event.target.value)}
          onKeyDown={onJumpKeyDown}
          onBlur={() => setEditing(false)}
          onClick={(event) => event.stopPropagation()}
        />
      )}
    </div>
  );
}

function playTitle(model: ChartReplayModel): string {
  if (model.mode === "tick") {
    if (model.playing) return "멈춤 (Space)";
    return model.gap !== null ? "수집이 끊긴 시각입니다" : "재생 (Space)";
  }
  if (model.currentSec === null) return "차트의 봉이나 시간 막대를 먼저 고르세요";
  if (model.gap !== null) return "수집이 끊긴 시각입니다";
  return model.canPlay ? "여기서 틱 재생 (Space)" : "수집 데이터 없음";
}

export function ChartReplayBar({ replayKey }: { readonly replayKey: ReplayScopeKey }) {
  const model = useChartReplayModel(replayKey);
  const symbol = model?.replay.symbol ?? null;
  const symbolName = useSymbolInfo(symbol).data?.name ?? symbol ?? "";
  if (model === null) return null;
  const { mode, engine, playing } = model;
  const isTick = mode === "tick";
  const isArchive = model.replay.phase.kind === "tick" && model.replay.phase.isArchive;

  return (
    <div
      className="chart-replay-bar"
      role="toolbar"
      aria-label="호가 복기"
      data-testid="chart-replay-bar"
      data-scope={replayKey}
      data-mode={mode}
      data-symbol={symbolName}
      onPointerDownCapture={() => useReplayStore.getState().touch(replayKey)}
    >
      <span className="chart-replay-transport">
        <button
          type="button"
          className="chart-replay-btn"
          data-testid="tick-replay-step-prev"
          aria-label="이전 틱"
          title="이전 틱 (←)"
          disabled={engine === null}
          onClick={() => engine?.stepTick(-1)}
        >
          <StepPrevIcon size={10} />
        </button>
        <button
          type="button"
          className="chart-replay-btn chart-replay-play"
          data-testid="tick-replay-play"
          data-playing={playing ? "true" : "false"}
          aria-label={isTick ? (playing ? "멈춤" : "재생") : "여기서 틱 재생"}
          title={playTitle(model)}
          disabled={!model.canPlay}
          onClick={model.play}
        >
          {playing ? <PauseIcon size={11} /> : <PlayIcon size={10} />}
        </button>
        <button
          type="button"
          className="chart-replay-btn"
          data-testid="tick-replay-step-next"
          aria-label="다음 틱"
          title="다음 틱 (→)"
          disabled={engine === null}
          onClick={() => engine?.stepTick(1)}
        >
          <StepNextIcon size={10} />
        </button>
      </span>
      <ReplayClock model={model} />
      {isArchive && (
        <span className="chart-replay-archive" data-testid="tick-replay-archive-badge" title={REPLAY_ARCHIVE_TITLE}>
          KRX 단독
        </span>
      )}
      <ReplayTimeline model={model} />
      <ReplaySettingsControl replayKey={replayKey} />
      <button
        type="button"
        className="chart-replay-btn"
        data-testid="replay-mode-explore"
        aria-label="포인터 탐색"
        aria-pressed={!isTick}
        title={isTick ? "틱 재생을 멈추고 포인터 탐색으로 전환" : "포인터 탐색"}
        onClick={() => {
          if (isTick) useReplayStore.getState().returnToExplore(replayKey);
        }}
      >
        <TargetIcon size={13} />
      </button>
      <button
        type="button"
        className="chart-replay-btn chart-replay-exit"
        data-testid={isTick ? "tick-replay-exit" : "explore-replay-exit"}
        aria-label="실시간 복귀"
        title="실시간 복귀 (Esc)"
        onClick={() => closeReplay(replayKey)}
      >
        <CloseIcon size={13} />
      </button>
    </div>
  );
}
