import type { ReplayEngineFrame } from "../../../replay/replayEngine";
import { formatKstClockSeconds } from "../../../lib/time";
import { useTickReplayFrame } from "../../tick-replay/scope";
import { dayShortLabel, formatWon } from "../journalEngine";
import type { JournalFill } from "../journalTypes";
import { dayOfMoment, momentOf, neighbourFill } from "./moments";
import type { MomentRange, StudioReplay } from "./useStudioReplay";

export const sameSecond = (a: ReplayEngineFrame, b: ReplayEngineFrame): boolean =>
  Math.floor(a.cursorMs / 1000) === Math.floor(b.cursorMs / 1000);

export function useReplayAt(replay: StudioReplay): number | null {
  const frame = useTickReplayFrame(replay.engine, sameSecond);
  const session = replay.run?.active.session ?? null;
  if (replay.engine === null) return replay.barAt;
  return frame === null || session === null ? null : session.dayStartUnix + Math.floor(frame.cursorMs / 1000);
}

function FillMark({ fill, range, onPick }: { readonly fill: JournalFill; readonly range: MomentRange; readonly onPick: (fill: JournalFill) => void }) {
  const at = momentOf(fill);
  if (at < range.from || at > range.to) return null;
  const label = `${fill.side === "buy" ? "매수" : "매도"} ${formatWon(fill.price, false)} · ${fill.timeLabel}`;
  const share = (at - range.from) / Math.max(1, range.to - range.from);
  return <button type="button" className="jrn-run-mark" data-side={fill.side} style={{ left: `calc(8px + (100% - 16px) * ${share})` }} aria-label={`${label}로 이동`} title={label} data-hover-tooltip="" onClick={() => onPick(fill)} />;
}

export function ReplayTransport({ replay }: { readonly replay: StudioReplay }) {
  const at = useReplayAt(replay);
  const { range, source, fills } = replay;
  if (!replay.open) {
    return (
      <div className="jrn-run" data-testid="journal-replay">
        <button type="button" className="btn" data-testid="journal-replay-open" onClick={replay.show}>▶ 호가 복기</button>
      </div>
    );
  }
  const shownAt = at ?? range?.from ?? null;
  const ready = source !== "waiting" && range !== null;
  const byBars = source === "bars" || source === "failed";
  const inBook = source === "book" && range !== null;
  const manyDays = fills[0]?.day !== fills[fills.length - 1]?.day;
  const clock = shownAt === null ? "" : byBars ? formatKstClockSeconds(shownAt).slice(0, 5) : formatKstClockSeconds(shownAt);
  const hasFill = (step: -1 | 1) => shownAt !== null && neighbourFill(fills, shownAt, step) !== null;
  return (
    <div className="jrn-run" role="group" aria-label={byBars ? "다시 보기" : "호가 복기"} data-testid="journal-replay" data-source={source}>
      <button type="button" className="btn jrn-run-play" data-testid="journal-replay-play" disabled={!ready} onClick={replay.toggle}>
        {replay.playing ? "❚❚ 멈춤" : byBars ? "▶ 다시 보기" : "▶ 재생"}
      </button>
      <button type="button" className="jrn-icon-btn" aria-label="이전 체결" disabled={!ready || !hasFill(-1)} onClick={() => replay.stepFill(-1)}>‹</button>
      <div className="jrn-run-track">
        <input
          type="range"
          className="jrn-replay-range"
          aria-label="복기 시각"
          aria-valuetext={clock}
          disabled={!ready}
          min={range?.from ?? 0}
          max={range?.to ?? 1}
          step={1}
          value={shownAt ?? 0}
          onChange={(event) => replay.scrub(Number(event.target.value))}
          onPointerUp={replay.land}
          onKeyUp={replay.land}
        />
        {ready && (inBook || !manyDays) && fills.map((fill, index) => <FillMark key={index} fill={fill} range={range} onPick={replay.seekFill} />)}
      </div>
      <button type="button" className="jrn-icon-btn" aria-label="다음 체결" disabled={!ready || !hasFill(1)} onClick={() => replay.stepFill(1)}>›</button>
      <span className="jrn-run-clock" data-testid="journal-replay-clock">{shownAt !== null && manyDays ? `${dayShortLabel(dayOfMoment(shownAt))} ${clock}` : clock}</span>
      <button type="button" className="jrn-txt-btn" aria-label={`배속 ${replay.speed}배`} data-testid="journal-replay-speed" onClick={replay.cycleSpeed}>{`${replay.speed}x`}</button>
      {byBars
        ? <>
            <span className="jrn-mute" data-testid="journal-replay-note">{range === null ? "분봉에서 다시 볼 수 있습니다" : source === "failed" ? "호가를 불러오지 못했습니다" : "이날 호가 자료 없음"}</span>
            {source === "failed" && <button type="button" className="jrn-txt-btn" onClick={() => replay.run?.retry()}>다시 시도</button>}
            {replay.barAt !== null && <button type="button" className="jrn-txt-btn" onClick={replay.rewind}>닫기</button>}
          </>
        : <button type="button" className="jrn-txt-btn" data-testid="journal-replay-close" onClick={replay.close}>닫기</button>}
    </div>
  );
}
