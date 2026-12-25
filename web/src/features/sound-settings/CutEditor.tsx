import { type PointerEvent as ReactPointerEvent, useMemo } from "react";
import { BIG_TRADE_CLIP_SEC, clipSeconds, MAX_CLIP_SEC, wavePath, waveWidth } from "../../lib/sound/clip";
import { cutMySound, MIN_CUT_SEC, type MySound, saveMySoundCut } from "../../stores/mySounds";
import { forgetClip } from "../../stores/soundClips";
import { secondsText } from "./soundCatalog";

const BARS = 120;
const KEY_STEP_SEC = 0.05;
type Edge = "start" | "end";

const clamp = (value: number, low: number, high: number): number => Math.max(low, Math.min(high, value));

export function CutEditor({ sound, bigTrade, onCut }: { readonly sound: MySound; readonly bigTrade: boolean; readonly onCut: () => void }) {
  const { clip } = sound;
  const whole = clip.buffer.duration;
  const path = useMemo(() => wavePath(clip, 0, whole, BARS), [clip.buffer, whole]);
  const share = (seconds: number) => (seconds / whole) * 100;

  const place = (edge: Edge, seconds: number) => {
    if (edge === "start") cutMySound(sound.id, clamp(seconds, Math.max(0, clip.endSec - MAX_CLIP_SEC), clip.endSec - MIN_CUT_SEC), clip.endSec);
    else cutMySound(sound.id, clip.startSec, clamp(seconds, clip.startSec + MIN_CUT_SEC, Math.min(whole, clip.startSec + MAX_CLIP_SEC)));
  };
  const settle = () => {
    forgetClip(`my:${sound.id}`);
    void saveMySoundCut(sound.id);
    onCut();
  };
  const drag = (edge: Edge, event: ReactPointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const box = event.currentTarget.parentElement!.getBoundingClientRect();
    place(edge, ((event.clientX - box.left) / box.width) * whole);
  };
  const handle = (edge: Edge, label: string, seconds: number) => (
    <div
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={Number(whole.toFixed(2))}
      aria-valuenow={Number(seconds.toFixed(2))}
      aria-valuetext={secondsText(seconds)}
      className="snd-cut-edge"
      style={{ left: `${share(seconds)}%` }}
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => drag(edge, event)}
      onPointerUp={settle}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        place(edge, seconds + (event.key === "ArrowLeft" ? -KEY_STEP_SEC : KEY_STEP_SEC));
      }}
      onKeyUp={(event) => { if (event.key === "ArrowLeft" || event.key === "ArrowRight") settle(); }}
    />
  );
  const drawing = <svg viewBox={`0 0 ${waveWidth(BARS)} 32`} preserveAspectRatio="none" aria-hidden="true"><path d={path} /></svg>;
  return (
    <div className="snd-cut">
      <div className="snd-cut-wave">
        <span className="snd-cut-rest">{drawing}</span>
        <span className="snd-cut-kept" style={{ clipPath: `inset(0 ${100 - share(clip.endSec)}% 0 ${share(clip.startSec)}%)` }}>{drawing}</span>
        {handle("start", "시작 지점", clip.startSec)}
        {handle("end", "끝 지점", clip.endSec)}
      </div>
      <p><span>쓰는 구간 <b className="num">{secondsText(clipSeconds(clip))}</b></span><span>{bigTrade ? `큰 체결은 잇따라 울리므로 앞 ${BIG_TRADE_CLIP_SEC}초만 납니다` : "양 끝을 끌어 필요한 부분만 남깁니다"}</span></p>
    </div>
  );
}
