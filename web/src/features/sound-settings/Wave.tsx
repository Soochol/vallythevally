import { type CSSProperties, useEffect, useMemo, useState } from "react";
import { type SoundClip, wavePath, waveWidth } from "../../lib/sound/clip";
import { useStoreValue } from "../../lib/valueStore";
import type { SoundChoice, SoundEvent } from "../../persist/soundPrefs";
import { clipFor, playingClip, waveKeyOf } from "./preview";

interface WaveProps {
  readonly clip: SoundClip | null;
  readonly waveKey: string;
  readonly bars: number;
  readonly tone?: "up" | "down" | "plain";
}

type SweepStyle = CSSProperties & { readonly "--snd-sweep": string };

export function Wave({ clip, waveKey, bars, tone = "plain" }: WaveProps) {
  const playing = useStoreValue(playingClip, (now) => (now?.key === waveKey ? now : null));
  const path = useMemo(() => (clip === null ? "" : wavePath(clip, clip.startSec, clip.endSec, bars)), [clip, bars]);
  const drawing = (
    <svg viewBox={`0 0 ${waveWidth(bars)} 32`} preserveAspectRatio="none"><path d={path} /></svg>
  );
  const style: SweepStyle | undefined = playing === null ? undefined : { "--snd-sweep": `${playing.seconds}s` };
  return (
    <span className="snd-wave" data-tone={tone} data-playing={playing === null ? undefined : ""} aria-hidden="true">
      <span className="snd-wave-base">{drawing}</span>
      {playing !== null && <span key={playing.turn} className="snd-wave-played" style={style}>{drawing}</span>}
    </span>
  );
}

export function EventWave({ event, choice, bars, tone }: { readonly event: SoundEvent; readonly choice: SoundChoice; readonly bars: number; readonly tone: WaveProps["tone"] }) {
  const waveKey = waveKeyOf(event, choice);
  const [loaded, setLoaded] = useState<{ readonly key: string; readonly clip: SoundClip | null } | null>(null);
  useEffect(() => {
    let current = true;
    void clipFor(event, choice).then((clip) => { if (current) setLoaded({ key: waveKey, clip }); });
    return () => { current = false; };
  }, [event, choice, waveKey]);
  return <Wave clip={loaded?.key === waveKey ? loaded.clip : null} waveKey={waveKey} bars={bars} tone={tone} />;
}
