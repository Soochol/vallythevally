import { Segmented } from "../../ui/Segmented";
import { formatPct, formatWon, toneClass } from "../journalEngine";
import type { Replay } from "./useReplay";

export function ReplayBar({ replay }: { replay: Replay }) {
  const { status } = replay;
  const tone = status?.percent == null ? "" : toneClass(status.percent);
  return (
    <div className="jrn-replay" role="group" aria-label="다시 보기" data-testid="journal-replay">
      <button type="button" className="btn" data-testid="journal-replay-play" disabled={!replay.available} onClick={replay.toggle}>
        {replay.playing ? "❚❚ 멈춤" : replay.active ? "▶ 이어 보기" : "▶ 산 순간부터 다시 보기"}
      </button>
      <button type="button" className="jrn-icon-btn" aria-label="한 봉 뒤로" disabled={!replay.available} onClick={() => replay.step(-1)}>‹</button>
      <input
        type="range"
        className="jrn-replay-range"
        aria-label="다시 보기 위치"
        disabled={!replay.available}
        min={replay.from}
        max={replay.to}
        value={replay.position}
        onChange={(event) => replay.seek(Number(event.target.value))}
      />
      <button type="button" className="jrn-icon-btn" aria-label="한 봉 앞으로" disabled={!replay.available} onClick={() => replay.step(1)}>›</button>
      {replay.active && (
        <Segmented
          label="다시 보기 속도"
          mode="pressed"
          size="sm"
          value={replay.speed}
          options={[{ value: "1", label: "1배" }, { value: "2", label: "2배" }, { value: "4", label: "4배" }]}
          onChange={replay.setSpeed}
        />
      )}
      {status !== null && (
        <span className="jrn-replay-status" aria-live={replay.playing ? "off" : "polite"} data-testid="journal-replay-status">
          {status.lead}
          {status.percent !== null && <b className={tone ? `jrn-${tone}` : ""}> {formatPct(status.percent)}</b>}
          {status.won !== null && <span className="jrn-mute"> {formatWon(status.won)}원</span>}
        </span>
      )}
      {replay.active && <button type="button" className="jrn-txt-btn" onClick={replay.close}>닫기</button>}
      {!replay.available && <span className="jrn-mute">분봉에서 다시 볼 수 있습니다</span>}
    </div>
  );
}
